import { SEARCH_COLOR } from './config.js';
import { state } from './state.js';
import { map, renderLandmarks } from './mapView.js';
import {
  boundaryFromHit,
  dedupe,
  extentLabel,
  findContainingAreas,
  hasShape,
  osmRef,
  preciseBoundary,
  searchPlaces,
} from './geo.js';
import { refreshCandidates } from './candidates.js';
import { el } from './util.js';

export function wireSearch() {
  const input = el('search-input');
  const results = el('search-results');
  const markRow = el('mark-row');

  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    // A synthetic Enter comes from the checklist handing off a candidate; a
    // real keypress means the user is searching for something of their own,
    // so the candidate no longer applies.
    if (event.isTrusted) state.pendingCandidate = null;
    runSearch(input.value);
  });

  el('mark-btn').onclick = async () => {
    if (!state.currentHit || !state.game) return;
    const candidate = state.pendingCandidate;
    // Normally already resolved by selecting the result, so this saves
    // exactly the shape that was on screen.
    const boundary =
      state.currentHit.resolvedBoundary || (await preciseBoundary(state.currentHit));

    state.game.landmarks = state.game.landmarks || [];
    state.game.landmarks.push({
      // The landmark is named for the real place — that's what the site is
      // telling people about. What the game calls it rides along as
      // annotation, shown in the popup.
      name: state.currentName,
      gameName: candidate?.name || undefined,
      // Sites are drawn as a point instead of an outline; the checklist row
      // already knows which a place is, so carry that through rather than
      // making it something to set by hand afterwards.
      kind: candidate?.kind === 'site' ? 'site' : undefined,
      wikiUrl: candidate?.wikiUrl || '',
      // Searches pin accept-language, so this is an English name regardless
      // of who marked it. The OSM reference is kept so the shape can be
      // refreshed, or the name re-resolved into another language, without
      // searching again.
      osm: osmRef(state.currentHit),
      boundary,
      description: '',
    });
    state.pendingCandidate = null;
    renderLandmarks();
    refreshCandidates();
    markRow.hidden = true;
  };

  async function runSearch(query) {
    if (!query.trim()) return;
    results.innerHTML = '<div class="search-status">Searching…</div>';
    markRow.hidden = true;
    state.currentHit = null;
    state.currentName = '';

    let viewbox = null;
    if (el('search-in-view').checked) {
      const bounds = map.getBounds();
      viewbox = [bounds.getWest(), bounds.getNorth(), bounds.getEast(), bounds.getSouth()];
    }

    try {
      const hits = await searchPlaces(query, viewbox);
      if (!hits.length) {
        results.innerHTML = '<div class="search-status">No results</div>';
        return;
      }
      const kept = dedupe(hits);
      // Several results can share a display_name and still be different
      // places; the size is what distinguishes them.
      const nameCounts = new Map();
      for (const hit of kept) {
        nameCounts.set(hit.display_name, (nameCounts.get(hit.display_name) || 0) + 1);
      }

      results.innerHTML = '';
      for (const hit of kept) {
        results.appendChild(buildResultItem(hit, 0, hit, nameCounts.get(hit.display_name) > 1));
      }
    } catch (err) {
      results.innerHTML = '<div class="search-status">Search failed</div>';
      console.error('Nominatim search failed:', err);
    }
  }
}

// One row in the results list. Point-only hits also get an "areas" button,
// which offers the areas containing the point as alternatives.
//
// `origin` is the top-level hit the row descends from. Picking an enclosing
// area borrows its *shape* but keeps the name you searched for: a landmark
// standing in for Nassau should still be called Nassau even when its outline
// comes from New Providence, otherwise it's indistinguishable from having
// just searched for the larger place.
function buildResultItem(hit, depth = 0, origin = hit, showExtent = false) {
  const wrapper = document.createElement('div');

  const item = document.createElement('div');
  item.className = 'search-result' + (depth ? ' is-nested' : '');

  const name = document.createElement('span');
  name.textContent = hit.display_name;
  // Enclosing areas often include two entries with the same name — an
  // administrative district and the island inside it — so the kind has to be
  // visible to tell them apart. Same for two same-named results at different
  // scales, where the size is the only thing that separates them.
  const hint = [depth > 0 ? hit.type : '', showExtent ? extentLabel(hit) : '']
    .filter(Boolean)
    .join(' · ');
  if (hint) {
    const kind = document.createElement('em');
    kind.className = 'result-kind';
    kind.textContent = hint;
    name.appendChild(kind);
  }
  item.appendChild(name);

  // Says up front whether marking this gives a real outline or just a
  // rectangle, so a place with no boundary in OSM is obvious before you
  // commit it.
  const shaped = hasShape(hit);
  const badge = document.createElement('span');
  badge.className = 'result-badge ' + (shaped ? 'is-shape' : 'is-box');
  badge.textContent = shaped ? 'outline' : 'box';
  item.appendChild(badge);

  item.onclick = () => {
    showHighlight(hit);
    // The real-world name always comes from the top-level result this row
    // descends from — picking an enclosing area borrows its shape, not its
    // name (marking Nassau via New Providence still says Nassau).
    state.currentName = origin.display_name.split(',')[0];
    el('search-input').value = hit.display_name;
    el('mark-btn').textContent = `Mark as “${state.currentName}”`;
    el('mark-row').hidden = !state.editable || !state.game;
  };

  // Offered on every top-level result, not just shapeless ones: the lookup
  // lists the areas containing a point smallest-first, which is as useful for
  // finding a *tighter* shape as a coarser one. Searching "Matanzas" returns
  // only the province and the municipality, but the city sits inside both and
  // is reachable this way. The lookup goes through the dev server's Overpass
  // proxy, and its only purpose is picking a shape to mark — both
  // editor-only.
  if (depth === 0 && state.editable) {
    item.appendChild(buildAreasButton(hit, wrapper, depth, origin));
  }

  wrapper.appendChild(item);
  return wrapper;
}

// Sits inline on the result row, so the label stays short; anything longer
// than a word goes in the tooltip.
function buildAreasButton(hit, wrapper, depth, origin) {
  const button = document.createElement('button');
  button.className = 'areas-btn';
  button.textContent = 'areas';
  button.title = 'List the areas containing this place, smallest first';

  button.onclick = async (event) => {
    event.stopPropagation();
    button.disabled = true;
    button.textContent = '…';
    try {
      const areas = await findContainingAreas(hit);
      button.remove();
      if (!areas.length) {
        const none = document.createElement('div');
        none.className = 'search-status';
        none.textContent = 'No enclosing area found.';
        wrapper.appendChild(none);
        return;
      }
      for (const area of areas) wrapper.appendChild(buildResultItem(area, depth + 1, origin));
    } catch (err) {
      console.error('Enclosing-area lookup failed:', err);
      button.disabled = false;
      button.textContent = 'retry';
      button.title =
        err.message === 'rate-limited'
          ? 'Overpass is busy — wait a moment and try again'
          : 'Lookup failed — see console';
    }
  };

  return button;
}

// Guards against an older, slower precise fetch landing after a newer click.
let highlightToken = 0;

// Search results carry pre-simplified geometry, since a result list is 15
// shapes at once. Selecting one upgrades it to the exact shape that would be
// saved — drawn immediately from the preview so the click feels instant, then
// redrawn when the real geometry arrives. Without this the highlight is a
// coarser shape than what marking actually stores.
async function showHighlight(hit) {
  const token = ++highlightToken;
  state.currentHit = hit;
  drawHighlight(boundaryFromHit(hit), hasShape(hit));

  if (!hit.resolvedBoundary) {
    const boundary = await preciseBoundary(hit);
    if (token !== highlightToken) return; // a later result was clicked
    hit.resolvedBoundary = boundary;
  }
  drawHighlight(hit.resolvedBoundary, hasShape(hit), false);
}

function drawHighlight(boundary, shaped, refit = true) {
  if (state.layers.search) map.removeLayer(state.layers.search);
  state.layers.search = L.geoJSON(boundary, {
    style: {
      color: SEARCH_COLOR,
      weight: 3,
      fillOpacity: 0.1,
      // A bbox fallback is just a rectangle standing in for an unknown
      // shape — dash it so it never reads as a real traced outline.
      dashArray: shaped ? null : '8 6',
    },
  }).addTo(map);
  if (refit) map.fitBounds(state.layers.search.getBounds(), { padding: [40, 40] });
}
