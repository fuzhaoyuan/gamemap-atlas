import { GAMES_DIR, LAST_GAME_KEY } from './config.js';
import { EVENTS, emit, state } from './state.js';
import { applyTheme, drawBoundary, map, renderLandmarks } from './mapView.js';
import { el, escapeHtml } from './util.js';

export async function loadIndex() {
  const res = await fetch(`${GAMES_DIR}/index.json`);
  state.index = (await res.json()).games || [];
  return state.index;
}

export function renderGameSelect() {
  const select = el('game-select');
  select.innerHTML = state.index
    .map((game) => `<option value="${game.id}">${escapeHtml(game.name)}</option>`)
    .join('');
  select.onchange = () => loadGame(select.value);
  if (state.game) select.value = state.game.id;
}

export async function loadGame(id) {
  const res = await fetch(`${GAMES_DIR}/${id}.json`);
  const game = await res.json();

  state.game = game;
  state.corners = { sw: L.latLng(game.bounds[0]), ne: L.latLng(game.bounds[1]) };
  localStorage.setItem(LAST_GAME_KEY, id);
  el('game-select').value = id;

  applyTheme(game.theme);
  drawBoundary();
  renderLandmarks();
  emit(EVENTS.gameLoaded, game);

  map.fitBounds([state.corners.sw, state.corners.ne], { padding: [30, 30] });
}

export function startingGameId() {
  const remembered = localStorage.getItem(LAST_GAME_KEY);
  return state.index.some((game) => game.id === remembered) ? remembered : state.index[0]?.id;
}
