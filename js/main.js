import { state } from './state.js';
import { map, setLandmarksChangedHandler } from './mapView.js';
import { loadGame, loadIndex, renderGameSelect, startingGameId } from './games.js';
import { wireSearch } from './search.js';
import { wireEditor } from './editor.js';
import { refreshCandidates, wireCandidates } from './candidates.js';
import { el } from './util.js';

init();

async function init() {
  state.editable = await probeEditor();
  document.body.classList.toggle('editor', state.editable);
  el('viewer-note').hidden = state.editable;

  wireSidebar();
  wireSearch();
  if (state.editable) {
    wireEditor();
    wireCandidates();
    // Editing a landmark's in-game name changes which checklist rows count
    // as done; mapView reports the change rather than importing the checklist.
    setLandmarksChangedHandler(refreshCandidates);
  }

  try {
    await loadIndex();
  } catch (err) {
    console.error('Failed to load game index:', err);
    return;
  }

  renderGameSelect();
  const startId = startingGameId();
  if (startId) await loadGame(startId);
}

// The write API only exists on the local dev server; on static hosting this
// request 404s or fails outright, which is what puts the page in viewer mode.
async function probeEditor() {
  try {
    const res = await fetch('/api/ping');
    return res.ok;
  } catch {
    return false;
  }
}

function wireSidebar() {
  const toggle = el('sidebar-toggle');
  toggle.onclick = () => {
    const collapsed = document.body.classList.toggle('sidebar-collapsed');
    toggle.textContent = collapsed ? '›' : '‹';
    // Width changed without a window resize, so Leaflet has to re-measure.
    setTimeout(() => map.invalidateSize(), 200);
  };
}
