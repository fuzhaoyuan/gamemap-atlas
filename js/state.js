// Shared mutable state. Kept in one object so modules can read the current
// game without importing each other — the alternative was games.js and
// editor.js importing one another, which is a cycle.
export const state = {
  editable: false, // dev server present → editing UI enabled
  index: [], // [{id, name}]
  game: null, // full game object currently loaded
  corners: null, // {sw, ne} of the region rectangle
  layers: { boundary: null, edges: [], landmarks: null, search: null },
  currentHit: null, // last clicked search result — supplies the shape
  currentName: '', // name to save it under, from the result it descends from
  pendingCandidate: null, // checklist row that kicked off the current search
};

// Cross-module notifications go through DOM events for the same reason:
// editor.js reacts to a game being loaded without games.js having to know
// the editor exists.
export const EVENTS = { gameLoaded: 'gamemap:game-loaded' };

export function emit(type, detail) {
  document.dispatchEvent(new CustomEvent(type, { detail }));
}

export function on(type, handler) {
  document.addEventListener(type, handler);
}
