import { DEFAULT_THEME, LAST_THEME_KEY } from './config.js';
import { EVENTS, on, state } from './state.js';
import { el, escapeHtml } from './util.js';

export const map = L.map('map', { worldCopyJump: true, zoomControl: true }).setView([18, -75], 5);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
  maxZoom: 19,
}).addTo(map);

state.layers.landmarks = L.layerGroup().addTo(map);

// Loading a game is several awaits deep (editor probe, index, game file), and
// until it lands the page shows the CSS fallback palette. Replaying the last
// game's colours synchronously means a refresh doesn't visibly change colour.
try {
  const remembered = localStorage.getItem(LAST_THEME_KEY);
  if (remembered) applyTheme(JSON.parse(remembered));
} catch {
  // Unreadable or malformed — the CSS fallback stands.
}

// Leaflet caches the map container's size, so any layout change that isn't a
// window resize (collapsing the sidebar, devtools opening) leaves every layer
// drawing at stale coordinates until it's told to re-measure.
window.addEventListener('resize', () => map.invalidateSize());

export function applyTheme(theme = {}) {
  const primary = theme.primary || DEFAULT_THEME.primary;
  const secondary = theme.secondary || DEFAULT_THEME.secondary;
  document.documentElement.style.setProperty('--accent', primary);
  document.documentElement.style.setProperty('--accent-2', secondary);
  // Remembered so the next load can paint the right palette immediately
  // instead of showing the CSS fallback until the game file arrives.
  try {
    localStorage.setItem(LAST_THEME_KEY, JSON.stringify({ primary, secondary }));
  } catch {
    // Private browsing or a full quota — the fallback palette still works.
  }

  // Leaflet writes stroke/fill as inline SVG attributes, so vector layers
  // can't inherit the CSS variables and have to be restyled directly.
  if (state.layers.boundary) state.layers.boundary.setStyle({ color: primary });
  for (const line of state.layers.edges) line.setStyle({ color: primary });
  state.layers.landmarks.eachLayer((layer) => {
    // Sites are L.marker, which has no setStyle — calling it would throw and
    // abort the loop, leaving every layer after it on the old colour.
    if (layer.setStyle) layer.setStyle({ color: secondary });
  });
}

/* ---------------- region boundary ---------------- */

export function drawBoundary() {
  const { sw, ne } = state.corners;
  const color = state.game.theme?.primary || DEFAULT_THEME.primary;

  if (state.layers.boundary) map.removeLayer(state.layers.boundary);
  for (const line of state.layers.edges) map.removeLayer(line);

  state.layers.boundary = L.rectangle([sw, ne], {
    color,
    weight: 2,
    dashArray: '6 4',
    fillOpacity: 0.06,
  }).addTo(map);

  state.layers.edges = buildEdgeDraggers(color);

  const showBox = el('show-boundary');
  if (showBox && !showBox.checked) map.removeLayer(state.layers.boundary);
  const editBox = el('edit-boundary');
  if (editBox?.checked) for (const line of state.layers.edges) line.addTo(map);
}

// One draggable polyline per edge: grabbing anywhere along it moves only the
// single coordinate that edge owns (north/south = latitude, east/west =
// longitude), so each side resizes independently.
function buildEdgeDraggers(color) {
  const corners = state.corners;
  const axis = { north: 'lat', south: 'lat', east: 'lng', west: 'lng' };
  const cursor = { north: 'edge-ns', south: 'edge-ns', east: 'edge-ew', west: 'edge-ew' };

  function setValue(edge, value) {
    if (edge === 'north') corners.ne = L.latLng(value, corners.ne.lng);
    else if (edge === 'south') corners.sw = L.latLng(value, corners.sw.lng);
    else if (edge === 'east') corners.ne = L.latLng(corners.ne.lat, value);
    else if (edge === 'west') corners.sw = L.latLng(corners.sw.lat, value);
  }

  function latLngs(edge) {
    const { sw, ne } = corners;
    switch (edge) {
      case 'north': return [[ne.lat, sw.lng], [ne.lat, ne.lng]];
      case 'south': return [[sw.lat, sw.lng], [sw.lat, ne.lng]];
      case 'east': return [[sw.lat, ne.lng], [ne.lat, ne.lng]];
      case 'west': return [[sw.lat, sw.lng], [ne.lat, sw.lng]];
    }
  }

  const lines = {};
  for (const edge of ['north', 'south', 'east', 'west']) {
    const line = L.polyline(latLngs(edge), {
      color,
      weight: 10,
      opacity: 0.35,
      className: cursor[edge],
    });

    line.on('mousedown', (event) => {
      L.DomEvent.stop(event);
      map.dragging.disable();

      const onMove = (moveEvent) => {
        setValue(edge, axis[edge] === 'lat' ? moveEvent.latlng.lat : moveEvent.latlng.lng);
        state.layers.boundary.setBounds([corners.sw, corners.ne]);
        for (const key of Object.keys(lines)) lines[key].setLatLngs(latLngs(key));
      };
      const onUp = () => {
        map.off('mousemove', onMove);
        map.dragging.enable();
        document.removeEventListener('mouseup', onUp);
      };

      map.on('mousemove', onMove);
      // On document rather than the map so releasing outside the map still
      // ends the drag — otherwise map dragging stays disabled for good.
      document.addEventListener('mouseup', onUp);
    });

    lines[edge] = line;
  }
  return Object.values(lines);
}

/* ---------------- landmarks ---------------- */

// Which landmark's edit form is open, by index. Kept across re-renders so
// typing in a field doesn't collapse the form under the cursor — but an index
// means nothing once a different game's list is loaded.
let editingIndex = null;
on(EVENTS.gameLoaded, () => {
  editingIndex = null;
});

// What a landmark is called on screen. The game's own name leads, because
// that's the one a player arrives knowing — they're looking for Cumberland
// Bay, not Guantánamo Bay. The real name is the answer the atlas gives, so it
// sits underneath rather than in front. The stored fields don't move: `name`
// is still the real place, `gameName` still the game's, and a landmark with no
// gameName simply shows its real name alone.
function displayName(landmark) {
  return landmark.gameName || landmark.name || '(unnamed)';
}

// Empty whenever there's nothing extra to say — no real name, or the two are
// the same word.
function realName(landmark) {
  return landmark.name && landmark.name !== landmark.gameName ? landmark.name : '';
}

export function renderLandmarks() {
  const landmarks = state.game.landmarks || [];
  // Sorted in place rather than only for display, so the row indices the list
  // hands to splice and the edit form stay valid — and the saved file comes
  // out in the same order you see. Sorted by the name shown, or the list would
  // look unsorted. localeCompare so Île-à-Vache and Príncipe land where you'd
  // look for them.
  landmarks.sort((a, b) => displayName(a).localeCompare(displayName(b)));

  refreshLandmarkLayers();
  el('landmark-count').textContent = landmarks.length || '';
  renderLandmarkList(landmarks);
}

// Map layers only. Editing a field calls this rather than renderLandmarks so
// the popup and tooltip follow along without the list rebuilding mid-keystroke.
function refreshLandmarkLayers() {
  const group = state.layers.landmarks;
  const color = state.game.theme?.secondary || DEFAULT_THEME.secondary;
  group.clearLayers();

  for (const landmark of state.game.landmarks || []) {
    // A building's footprint is sub-pixel at the zoom this map opens at, so
    // sites get a pin at the centre of whatever shape they were saved with.
    // The shape is kept in the data either way.
    const layer =
      landmark.kind === 'site'
        ? L.marker(centreOf(landmark.boundary))
        : L.geoJSON(landmark.boundary, { style: { color, weight: 2, fillOpacity: 0.18 } });

    layer
      .bindTooltip(displayName(landmark))
      .bindPopup(
        `<div class="landmark-popup">
          <h4>${escapeHtml(displayName(landmark))}</h4>
          ${realName(landmark)
            ? `<p class="real-name">Real life: ${escapeHtml(realName(landmark))}</p>`
            : ''}
          <p>${escapeHtml(landmark.description || '')}</p>
          ${landmark.wikiUrl ? `<a href="${escapeHtml(landmark.wikiUrl)}" target="_blank" rel="noopener">Wiki source</a>` : ''}
        </div>`
      )
      .addTo(group);
  }
}

function centreOf(geojson) {
  return L.geoJSON(geojson).getBounds().getCenter();
}

function renderLandmarkList(landmarks) {
  const list = el('landmark-list');
  list.innerHTML = '';
  if (!landmarks.length) {
    list.innerHTML = '<li class="muted">None yet — search a place and mark it.</li>';
    return;
  }

  landmarks.forEach((landmark, index) => {
    const li = document.createElement('li');
    li.appendChild(buildLandmarkRow(landmark, index));
    if (state.editable && editingIndex === index) {
      li.appendChild(buildLandmarkForm(landmark));
    }
    list.appendChild(li);
  });
}

function buildLandmarkRow(landmark, index) {
  const row = document.createElement('div');
  row.className = 'landmark-row';

  const name = document.createElement('span');
  name.className = 'landmark-name';
  name.onclick = () => zoomTo(landmark.boundary);
  paintLandmarkName(name, landmark);
  row.appendChild(name);

  if (state.editable) {
    const edit = document.createElement('button');
    edit.className = 'icon-btn';
    edit.textContent = '✎';
    edit.title = 'Edit';
    edit.onclick = () => {
      editingIndex = editingIndex === index ? null : index;
      renderLandmarkList(state.game.landmarks);
    };
    row.appendChild(edit);

    const remove = document.createElement('button');
    remove.className = 'icon-btn is-danger';
    remove.textContent = '×';
    remove.title = 'Remove';
    remove.onclick = () => {
      state.game.landmarks.splice(index, 1);
      editingIndex = null;
      renderLandmarks();
      onLandmarksChanged();
    };
    row.appendChild(remove);
  }

  return row;
}

// Rebuilds the row header from scratch, so it stays right whether or not the
// landmark had an in-game name a keystroke ago.
function paintLandmarkName(span, landmark) {
  span.textContent = displayName(landmark);
  span.title = 'Zoom to ' + displayName(landmark);
  const real = realName(landmark);
  if (real) {
    const sub = document.createElement('em');
    sub.className = 'landmark-subname';
    sub.textContent = real;
    span.appendChild(sub);
  }
}

// Every stored field is editable here. The description and wiki link have to
// be written by hand anyway — Nominatim doesn't know about game wikis — and
// gameName is what ties a landmark back to its checklist row, so leaving any
// of them to manual JSON editing would defeat the workflow.
function buildLandmarkForm(landmark) {
  const form = document.createElement('div');
  form.className = 'landmark-form';

  // Drawn as a point or as its outline. The checklist sets this when the
  // landmark comes from it, but a place searched directly needs the choice.
  const asPoint = document.createElement('label');
  asPoint.className = 'check';
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.checked = landmark.kind === 'site';
  toggle.onchange = () => {
    if (toggle.checked) landmark.kind = 'site';
    else delete landmark.kind;
    refreshLandmarkLayers();
  };
  asPoint.appendChild(toggle);
  asPoint.appendChild(document.createTextNode(' Show as a point'));
  form.appendChild(asPoint);

  // In-game name first, matching the order the row shows them in.
  const fields = [
    { key: 'gameName', label: 'In-game name' },
    { key: 'name', label: 'Real name' },
    { key: 'wikiUrl', label: 'Wiki URL' },
    { key: 'description', label: 'Description', multiline: true },
  ];

  for (const field of fields) {
    const label = document.createElement('label');
    label.textContent = field.label;

    const input = document.createElement(field.multiline ? 'textarea' : 'input');
    if (!field.multiline) input.type = 'text';
    if (field.multiline) input.rows = 3;
    input.value = landmark[field.key] || '';
    input.oninput = () => {
      const value = input.value.trim();
      if (value) landmark[field.key] = input.value;
      else delete landmark[field.key];

      // Keep the row header and map in step without rebuilding the list,
      // which would drop focus on every keystroke.
      if (field.key === 'name' || field.key === 'gameName') {
        paintLandmarkName(form.parentElement.querySelector('.landmark-name'), landmark);
      }
      refreshLandmarkLayers();
      onLandmarksChanged();
    };

    label.appendChild(input);
    form.appendChild(label);
  }

  return form;
}

// Set by main.js so editing a landmark can retick the checklist without
// mapView having to know the checklist exists.
let onLandmarksChanged = () => {};

export function setLandmarksChangedHandler(handler) {
  onLandmarksChanged = handler;
}

export function zoomTo(geojson, padding = 40) {
  map.fitBounds(L.geoJSON(geojson).getBounds(), { padding: [padding, padding] });
}

export function clearGameLayers() {
  if (state.layers.boundary) map.removeLayer(state.layers.boundary);
  for (const line of state.layers.edges) map.removeLayer(line);
  state.layers.landmarks.clearLayers();
}
