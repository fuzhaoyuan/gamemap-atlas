export const GAMES_DIR = 'data/games';
export const LAST_GAME_KEY = 'gamemap-atlas:last-game';
export const LAST_THEME_KEY = 'gamemap-atlas:last-theme';

// Mirrored by the :root fallback in css/style.css — if the two disagree, the
// page paints one palette and then swaps to the other once the game file
// arrives, which reads as a random colour flip on every refresh.
export const DEFAULT_THEME = { primary: '#2a9d9c', secondary: '#d8a537' };

export const THEME_PRESETS = [
  { name: 'Caribbean', primary: '#2a9d9c', secondary: '#d8a537' },
  { name: 'Revolution', primary: '#c8443c', secondary: '#4a6fa5' },
  { name: 'Norse', primary: '#8fa9c4', secondary: '#a6633c' },
  { name: 'Nile', primary: '#e0b356', secondary: '#5a8f6f' },
  { name: 'Neon', primary: '#e35ca8', secondary: '#38bdf8' },
];

// Search highlights stay a fixed neutral colour on purpose: they're transient
// UI, not game data, so they must never be mistaken for a saved landmark no
// matter which palette the current game uses.
export const SEARCH_COLOR = '#ffffff';

// Search asks Nominatim to pre-simplify, because a result list is 15 shapes
// at once and only one of them is ever kept. ~0.001° is roughly 100 m — plenty
// to see what a result is.
export const PREVIEW_THRESHOLD = '0.001';

// The shape actually saved is fetched again unsimplified and trimmed to a
// point budget instead of a fixed tolerance. A flat tolerance is wrong in both
// directions: it leaves a huge coastline enormous while reducing a small
// place to a triangle. A budget keeps small shapes exact — Cuba's outline is
// 198 points, a Havana fortress 193, Grand Cayman 72, all well under — and
// only bites on things like New Providence at 5065.
export const MAX_BOUNDARY_POINTS = 1500;

// Without this Nominatim localises names via the browser's Accept-Language,
// so whoever marked a landmark froze its name in *their* language for every
// later visitor. Pinning the request language makes saved data independent
// of who authored it.
export const PLACE_LANGUAGE = 'en';

export const NOMINATIM = 'https://nominatim.openstreetmap.org';
