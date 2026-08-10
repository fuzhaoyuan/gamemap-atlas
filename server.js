// Local-only dev server: serves the static site plus a small write API that
// lets the page edit game files on disk. Not part of the deployed site —
// GitHub Pages is static hosting with no backend, so the page detects this
// server's absence (via GET /api/ping) and hides all editing UI there.
//
//   GET  /api/ping         → editor-mode probe
//   POST /api/games        → create a new game (writes <id>.json + index.json)
//   POST /api/save/<id>    → overwrite an existing game file
//   POST /api/delete/<id>  → remove a game file and its index entry
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const GAMES_DIR = path.join(ROOT, 'data', 'games');
const CANDIDATES_DIR = path.join(ROOT, 'data', 'candidates');
const INDEX_PATH = path.join(GAMES_DIR, 'index.json');

// --static serves the files and nothing else, so GET /api/ping 404s and the
// page falls into viewer mode — the same thing that happens on GitHub Pages.
// It's the only honest way to see the deployed experience locally, since the
// editor UI is switched on by that probe succeeding. Different default port so
// both can run at once: :8000 to author, :8001 to look.
const args = process.argv.slice(2);
const STATIC_ONLY = args.includes('--static');
const PORT = Number(args.find((arg) => /^\d+$/.test(arg))) || (STATIC_ONLY ? 8001 : 8000);

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  const filePath = path.join(ROOT, urlPath === '/' ? '/index.html' : urlPath);
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found: ' + urlPath);
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Write to a temp file first, then rename over the real one — rename is an
// atomic swap on the same volume, so a crash or error mid-write never leaves
// the real file half-written or empty. Windows can transiently refuse to
// rename over a file that's momentarily locked (an indexer, antivirus scan,
// an editor holding it open), so retry a few times before giving up and
// falling back to a direct write — at that point the temp-file write already
// proved the content is valid, so a plain write is an acceptable last resort.
async function writeFileAtomic(targetPath, data) {
  const tmpPath = targetPath + '.tmp';
  await fs.promises.writeFile(tmpPath, data);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await fs.promises.rename(tmpPath, targetPath);
      return;
    } catch (err) {
      if (attempt === 3) {
        await fs.promises.writeFile(targetPath, data);
        await fs.promises.unlink(tmpPath).catch(() => {});
        return;
      }
      await sleep(75 * attempt);
    }
  }
}

function writeJson(targetPath, value) {
  return writeFileAtomic(targetPath, JSON.stringify(value, null, 2) + '\n');
}

// Same as writeJson, but landmark geometry stays on one line. Indenting it
// puts every single coordinate number on its own line, which tripled one real
// game file to 2.2 MB — the metadata around it is what benefits from being
// readable in a diff, not thousands of numbers.
function writeGameJson(targetPath, game) {
  const geometries = [];
  const slim = {
    ...game,
    landmarks: (game.landmarks || []).map((landmark) => {
      geometries.push(JSON.stringify(landmark.boundary));
      return { ...landmark, boundary: `__BOUNDARY_${geometries.length - 1}__` };
    }),
  };

  let text = JSON.stringify(slim, null, 2);
  geometries.forEach((geometry, i) => {
    text = text.replace(`"__BOUNDARY_${i}__"`, geometry);
  });
  return writeFileAtomic(targetPath, text + '\n');
}

async function readIndex() {
  return JSON.parse(await fs.promises.readFile(INDEX_PATH, 'utf8'));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(err);
      }
    });
  });
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

function slugify(name) {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  // Route patterns only accept [\w-], and an empty slug would escape the
  // games directory, so fall back to something always valid.
  return slug || 'game-' + Date.now();
}

async function handleCreate(req, res) {
  const body = await readBody(req);
  if (!body.name || !String(body.name).trim()) {
    sendJson(res, 400, { error: 'name is required' });
    return;
  }

  const index = await readIndex();
  let id = slugify(body.name);
  if (index.games.some((g) => g.id === id)) {
    let n = 2;
    while (index.games.some((g) => g.id === `${id}-${n}`)) n++;
    id = `${id}-${n}`;
  }

  const game = {
    id,
    name: String(body.name).trim(),
    theme: body.theme || { primary: '#d8a537', secondary: '#2a9d9c' },
    bounds: body.bounds || [[-10, -20], [10, 20]],
    landmarks: [],
  };

  await writeGameJson(path.join(GAMES_DIR, id + '.json'), game);
  index.games.push({ id, name: game.name });
  await writeJson(INDEX_PATH, index);
  sendJson(res, 200, { ok: true, game });
}

async function handleSave(req, res, gameId) {
  const game = await readBody(req);
  const index = await readIndex();

  // The filename tracks the game's name, so renaming a game renames its file
  // and everything keyed to it. A slug that would collide with a different
  // game keeps the old id rather than overwriting that game's file.
  const wanted = slugify(game.name);
  const taken = index.games.some((g) => g.id === wanted && g.id !== gameId);
  const newId = wanted !== gameId && !taken ? wanted : gameId;

  game.id = newId;
  await writeGameJson(path.join(GAMES_DIR, newId + '.json'), game);

  if (newId !== gameId) {
    await fs.promises.unlink(path.join(GAMES_DIR, gameId + '.json')).catch(() => {});
    // Candidate files are keyed by game id too, so they have to follow or
    // the Candidates panel silently goes empty after a rename.
    await fs.promises
      .rename(
        path.join(CANDIDATES_DIR, gameId + '.json'),
        path.join(CANDIDATES_DIR, newId + '.json')
      )
      .catch(() => {});
  }

  // The index carries a copy of the name so the sidebar can list games
  // without fetching every file.
  const entry = index.games.find((g) => g.id === gameId);
  if (entry) {
    entry.id = newId;
    entry.name = game.name;
    await writeJson(INDEX_PATH, index);
  }

  sendJson(res, 200, { ok: true, id: newId, renamed: newId !== gameId, collision: taken });
}

// The is_in query itself runs in about a second; the delays come from queue
// time on whichever free public instance is busy, which routinely means a
// 504 after 10+ seconds. Trying a second mirror turns that into a retry
// instead of a failure.
//
// kumi.systems goes first because it measured far more consistently
// (~1-5s every time) than the main instance, which alternated between
// sub-second replies and 12-second gateway timeouts.
const OVERPASS_MIRRORS = [
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];
const OVERPASS_ATTEMPT_TIMEOUT = 12000;
const overpassCache = new Map();

function requestOverpass(url, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'POST',
        timeout: OVERPASS_ATTEMPT_TIMEOUT,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
          // Overpass blocks unrecognised User-Agents and its usage policy
          // asks callers to identify themselves. A browser fetch can't set
          // this header at all, which is the main reason this is proxied.
          'User-Agent': 'gamemap-atlas/0.1 (local dev tool)',
          Accept: '*/*',
        },
      },
      (proxied) => {
        let data = '';
        proxied.on('data', (chunk) => (data += chunk));
        proxied.on('end', () => {
          if (proxied.statusCode === 200) {
            resolve(data);
            return;
          }
          // The status travels on the error so the caller can pass a 429 back
          // to the browser — collapsing everything to 502 made the client's
          // "Overpass is busy" message unreachable.
          const error = new Error('status ' + proxied.statusCode);
          error.status = proxied.statusCode;
          reject(error);
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

async function handleOverpass(req, res) {
  const query = await new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => resolve(body));
  });

  // The same point always yields the same enclosing areas, and re-picking a
  // shape for one landmark is a normal part of editing.
  if (overpassCache.has(query)) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(overpassCache.get(query));
    return;
  }

  const body = new URLSearchParams({ data: query }).toString();
  const failures = [];
  let throttled = false;

  for (const url of OVERPASS_MIRRORS) {
    try {
      const data = await requestOverpass(url, body);
      overpassCache.set(query, data);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(data);
      return;
    } catch (err) {
      // 429 is Overpass throttling, 504 is its gateway giving up on a queued
      // query — both mean "busy, try again", unlike a real error.
      if (err.status === 429 || err.status === 504) throttled = true;
      failures.push(`${new URL(url).host}: ${err.message}`);
    }
  }

  const detail = 'All Overpass mirrors failed — ' + failures.join('; ');
  console.warn(detail);
  sendJson(res, throttled ? 429 : 502, { error: detail });
}

async function handleDelete(req, res, gameId) {
  const index = await readIndex();
  index.games = index.games.filter((g) => g.id !== gameId);
  await writeJson(INDEX_PATH, index);
  await fs.promises.unlink(path.join(GAMES_DIR, gameId + '.json')).catch(() => {});
  sendJson(res, 200, { ok: true });
}

const ROUTES = [
  { method: 'GET', pattern: /^\/api\/ping$/, handler: async (req, res) => sendJson(res, 200, { ok: true }) },
  { method: 'POST', pattern: /^\/api\/games$/, handler: handleCreate },
  { method: 'POST', pattern: /^\/api\/save\/([\w-]+)$/, handler: handleSave },
  { method: 'POST', pattern: /^\/api\/delete\/([\w-]+)$/, handler: handleDelete },
  { method: 'POST', pattern: /^\/api\/overpass$/, handler: handleOverpass },
];

http
  .createServer(async (req, res) => {
    const url = req.url.split('?')[0];
    for (const route of STATIC_ONLY ? [] : ROUTES) {
      const match = url.match(route.pattern);
      // Ids come out of the route pattern's [\w-] group, so they can never
      // contain a slash or dots and can only ever name a file directly
      // inside data/games/.
      if (req.method === route.method && match) {
        try {
          await route.handler(req, res, match[1]);
        } catch (err) {
          sendJson(res, 500, { error: err.message });
        }
        return;
      }
    }
    serveStatic(req, res);
  })
  .listen(PORT, () =>
    console.log(
      STATIC_ONLY
        ? `Viewer (read-only, no write API) at http://localhost:${PORT}`
        : `Dev server running at http://localhost:${PORT}`
    )
  );
