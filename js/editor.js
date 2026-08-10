import { DEFAULT_THEME, LAST_GAME_KEY, THEME_PRESETS } from './config.js';
import { EVENTS, on, state } from './state.js';
import { applyTheme, clearGameLayers, map } from './mapView.js';
import { loadGame, renderGameSelect } from './games.js';
import { el, escapeHtml } from './util.js';

export function wireEditor() {
  el('show-boundary').onchange = (event) => {
    if (event.target.checked) state.layers.boundary.addTo(map);
    else map.removeLayer(state.layers.boundary);
  };

  el('edit-boundary').onchange = (event) => {
    for (const line of state.layers.edges) {
      if (event.target.checked) line.addTo(map);
      else map.removeLayer(line);
    }
  };

  el('game-name').oninput = (event) => {
    state.game.name = event.target.value;
  };

  for (const key of ['primary', 'secondary']) {
    el(`theme-${key}`).oninput = (event) => {
      state.game.theme = { ...state.game.theme, [key]: event.target.value };
      applyTheme(state.game.theme);
    };
  }

  buildThemePresets();

  el('add-game').onclick = addGame;
  el('save-game').onclick = saveGame;
  el('delete-game').onclick = deleteGame;

  // games.js announces loads rather than calling in here directly, which
  // keeps the two modules from importing each other.
  on(EVENTS.gameLoaded, syncEditorFields);
}

function buildThemePresets() {
  const presets = el('theme-presets');
  presets.innerHTML = THEME_PRESETS.map(
    (preset, i) =>
      `<button class="preset" data-preset="${i}" title="${escapeHtml(preset.name)}">
        <i style="background:${preset.primary}"></i><i style="background:${preset.secondary}"></i>
      </button>`
  ).join('');

  presets.onclick = (event) => {
    const button = event.target.closest('.preset');
    if (!button) return;
    const preset = THEME_PRESETS[Number(button.dataset.preset)];
    state.game.theme = { primary: preset.primary, secondary: preset.secondary };
    applyTheme(state.game.theme);
    syncEditorFields();
  };
}

function syncEditorFields() {
  if (!state.game) return;
  el('game-name').value = state.game.name;
  el('theme-primary').value = state.game.theme?.primary || DEFAULT_THEME.primary;
  el('theme-secondary').value = state.game.theme?.secondary || DEFAULT_THEME.secondary;
}

async function addGame() {
  const name = prompt('Name of the game?');
  if (!name?.trim()) return;

  const bounds = map.getBounds();
  const res = await fetch('/api/games', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: name.trim(),
      bounds: [
        [bounds.getSouth(), bounds.getWest()],
        [bounds.getNorth(), bounds.getEast()],
      ],
    }),
  });

  if (!res.ok) {
    alert('Could not create the game. See console.');
    console.error(await res.text());
    return;
  }

  const { game } = await res.json();
  state.index.push({ id: game.id, name: game.name });
  renderGameSelect();
  await loadGame(game.id);
}

async function saveGame() {
  state.game.bounds = [
    [state.corners.sw.lat, state.corners.sw.lng],
    [state.corners.ne.lat, state.corners.ne.lng],
  ];

  const previousId = state.game.id;

  try {
    const res = await fetch(`/api/save/${previousId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state.game),
    });
    if (!res.ok) throw new Error(await res.text());
    const result = await res.json();

    // Renaming a game renames its file, so the id the client holds is stale
    // the moment the response comes back.
    const entry = state.index.find((game) => game.id === previousId);
    if (entry) {
      entry.id = result.id;
      entry.name = state.game.name;
    }
    state.game.id = result.id;
    localStorage.setItem(LAST_GAME_KEY, result.id);
    renderGameSelect();

    if (result.collision) {
      alert(`Another game already uses the id "${slugPreview(state.game.name)}", so the file name was left as "${result.id}".`);
    }
    flash(result.renamed ? `Saved as ${result.id}` : 'Saved');
  } catch (err) {
    console.error('Save failed:', err);
    alert('Save failed — see console.');
  }
}

function slugPreview(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

async function deleteGame() {
  if (!confirm(`Delete "${state.game.name}"? This removes its file from disk.`)) return;

  const res = await fetch(`/api/delete/${state.game.id}`, { method: 'POST' });
  if (!res.ok) {
    alert('Delete failed. See console.');
    console.error(await res.text());
    return;
  }

  state.index = state.index.filter((game) => game.id !== state.game.id);
  renderGameSelect();
  if (state.index.length) {
    await loadGame(state.index[0].id);
  } else {
    // Nothing left to show — clear the map rather than leaving the deleted
    // game's shapes behind.
    clearGameLayers();
    state.game = null;
  }
}

function flash(message) {
  const button = el('save-game');
  const original = button.textContent;
  button.textContent = message;
  button.disabled = true;
  setTimeout(() => {
    button.textContent = original;
    button.disabled = false;
  }, 1200);
}
