// Builds a worklist of locations for a game from the Assassin's Creed wiki and
// writes it to data/candidates/<game-id>.json, which the editor shows as a
// checklist.
//
//   node tools/wiki-candidates.js
//
// It deliberately does *no* geocoding. An earlier version matched each place
// against Nominatim and shipped the resulting geometry, but every match still
// had to be eyeballed — a name-similar hit inside the right region (Fort
// Charles matching "Fort Charles Road") looks exactly like a correct one in a
// list — so the shapes were never trusted and never used. Searching each place
// by hand in the editor covers the same ground with the map right there, and
// leaves this file small and fast to regenerate.
//
// What the wiki *can* be trusted for is the mapping this produces: which
// locations are in the game, whether you can actually go there, and what a
// place is called in reality when the game renamed it.
const fs = require('fs');
const path = require('path');

const WIKI = 'https://assassinscreed.fandom.com/api.php';
const UA = 'gamemap-atlas/0.1 (personal hobby project)';

const CONFIG = {
  gameId: 'assassin-s-creed-black-flag-resynced',
  gameTitles: [/Black Flag/i, /Freedom Cry/i],
  // Two sources, because each has a blind spot the other covers.
  //
  // The navbox "Locations" group is hand-curated per game and reaches
  // wherever the game goes: it's what catches Conttoyor and Chinchorro (filed
  // under "Locations in Mexico") and Príncipe (an island off Africa — the
  // game's second map). Any hand-written list of Caribbean categories misses
  // whatever lies outside the region you thought to list.
  //
  // But the navbox only names top-level places, so on its own it drops the
  // buildings inside them — Havana's Castillo de la Real Fuerza and
  // cathedral, Nassau's Queen's Staircase. The category tree has those.
  navboxes: ['ACIV', 'FC'],
  categories: [
    'Caribbean',
    'The Bahamas',
    'Cayman Islands',
    'Cuba',
    'Haiti',
    'Islands of Belize',
    'Jamaica',
    'Islands of the Bahamas',
    'Islands of Cuba',
    'Islands of Haiti',
    'Landmarks in Nassau',
    'Landmarks in Kingston',
    'Landmarks in Havana',
    'Havana',
    'Port-au-Prince',
    'Landmarks in Port-au-Prince',
  ],
  // Concept pages that sit in the Locations group without being anywhere you
  // can go. Grouping headings don't need listing here — they're detected from
  // the navbox's own structure, see collectFromNavboxes.
  skip: new Set(['Florida', 'Shipwreck', 'Observatory (Isu)']),
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.json();
}

// Returns title → kind. A page filed under "Landmarks in <city>" is a
// building or site inside a city rather than a region of the map: at the zoom
// this atlas is used at, a 60 m footprint is sub-pixel, so those are marked
// for the editor to render as points and to list separately.
async function collectTitles() {
  const kinds = new Map();
  const parents = new Set();
  const fromNavbox = new Set();
  await collectFromNavboxes(kinds, parents, fromNavbox, CONFIG.navboxes);
  await collectFromCategories(kinds, CONFIG.categories);

  // Dropped last, not during collection, because the category tree pulls the
  // same names in independently — Cuba and Jamaica are Caribbean categories
  // as well as navbox headings.
  for (const parent of parents) {
    kinds.delete(parent);
    fromNavbox.delete(parent);
  }
  return { kinds, fromNavbox };
}

// Pulls the "Locations" group out of a game's navbox template. The group is
// one flat blob of wikitext links with sub-groupings for readability, so the
// structure is ignored and every link is taken.
async function collectFromNavboxes(kinds, parents, fromNavbox, navboxes) {
  for (const navbox of navboxes) {
    const url =
      `${WIKI}?action=query&prop=revisions&rvprop=content&rvslots=main&format=json` +
      `&titles=Template%3A${encodeURIComponent(navbox)}`;
    const data = await getJson(url);
    const page = Object.values(data.query?.pages || {})[0];
    const text = page?.revisions?.[0]?.slots?.main?.['*'];
    if (!text) {
      console.warn(`  ! Template:${navbox} has no content`);
      continue;
    }

    const group = text.match(/\|group(\d+)\s*=\s*Locations/i);
    if (!group) {
      console.warn(`  ! Template:${navbox} has no Locations group`);
      continue;
    }

    // Navbox subgroups restart their numbering, so a template can hold
    // several `|listN=` for the same N. Freedom Cry has a nested
    // `group4 = French Navy` whose list sits *before* the top-level
    // `group4 = Locations` — taking the first match harvested two French
    // naval officers as though they were places. The right one is the first
    // list with that number that appears after the group label.
    const marker = `|list${group[1]}=`;
    const from = text.indexOf(marker, group.index);
    if (from === -1) {
      console.warn(`  ! Template:${navbox} has a Locations group with no list`);
      continue;
    }

    const rest = text.slice(from + marker.length);
    const stop = rest.search(/\n\s*\|(group|list)\d/);
    const list = stop === -1 ? rest : rest.slice(0, stop);

    // A link immediately followed by {{c|…}} is a heading for the places
    // inside it, not a place: "Cayman Islands" only groups Cayman Sound and
    // Grand Cayman. Two wrinkles: the template's case varies between navboxes
    // (ACIV writes {{c|, Freedom Cry writes {{C|), and a heading can be
    // pluralised outside the link — `[[Fort]]s {{C|…}}`.
    for (const parent of list.matchAll(/\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]\w*\s*\{\{c\|/gi)) {
      parents.add(parent[1].trim());
    }

    for (const link of list.matchAll(/\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]/g)) {
      const title = link[1].trim();
      if (CONFIG.skip.has(title)) continue;
      fromNavbox.add(title);
      if (!kinds.has(title)) kinds.set(title, 'region');
    }
    await sleep(300);
  }
}

async function collectFromCategories(kinds, categories) {
  for (const category of categories) {
    const kind = /^Landmarks in /i.test(category) ? 'site' : 'region';
    const url =
      `${WIKI}?action=query&list=categorymembers&format=json&cmlimit=500` +
      `&cmtitle=Category%3A${encodeURIComponent(category)}`;
    const data = await getJson(url);
    for (const member of data.query?.categorymembers || []) {
      if (member.title.startsWith('Category:')) continue;
      if (CONFIG.skip.has(member.title)) continue;
      // "site" wins over an earlier "region": a landmark category is the more
      // specific statement about what a page is.
      if (kind === 'site' || !kinds.has(member.title)) kinds.set(member.title, kind);
    }
    await sleep(300);
  }
}

async function fetchPages(titles) {
  const pages = [];
  for (let i = 0; i < titles.length; i += 20) {
    const chunk = titles.slice(i, i + 20);
    const url =
      `${WIKI}?action=query&prop=revisions&rvprop=content&rvslots=main&format=json` +
      `&titles=${encodeURIComponent(chunk.join('|'))}`;
    const data = await getJson(url);
    for (const key in data.query?.pages || {}) {
      const page = data.query.pages[key];
      const text = page.revisions?.[0]?.slots?.main?.['*'];
      if (text) pages.push({ title: page.title, text });
    }
    await sleep(400);
  }
  return pages;
}

// Three signals, none of which live in the category tree:
//
//   Appearances section  which games a location is in, one bullet per title.
//                        A bullet tagged {{Mo}}/{{Mdat}} means the place is
//                        only *mentioned* there, never visitable.
//   {{WP-REAL}}          the place exists in reality. Bare means the real name
//                        matches the page title; with an argument the real
//                        name differs — and it usually does. Cumberland Bay is
//                        really Guantánamo Bay, Fort Lully is Navassa Island.
//                        That mapping is hand-curated and is the part you
//                        could never reconstruct by guessing.
//   {{FC}}               the Freedom Cry DLC navbox. Not a "fictional" marker.
function classify(page, kind, listedInNavbox) {
  const appearances = (page.text.match(/==\s*Appearances\s*==([\s\S]*?)(?:\n==|$)/i) || [])[1] || '';
  const bullets = appearances.split('\n').filter((line) => line.trim().startsWith('*'));
  const bullet = bullets.find((line) => CONFIG.gameTitles.some((re) => re.test(line)));

  // The Appearances section is what proves a *category* hit belongs to this
  // game, since categories carry no game at all. A navbox hit needs no such
  // proof — the navbox is the game's own list. Requiring one anyway dropped
  // Isla Faro, Montez and Isla Parámo, stub pages that cite the game under
  // References instead of Appearances.
  if (!bullet) return listedInNavbox ? buildEntry(page, kind) : null;
  if (/\{\{(Mo|Mdat)[}|]/i.test(bullet)) return null;
  return buildEntry(page, kind);
}

// A page title is the wiki's canonical name, which is not always what the
// game calls the place. Two ways it drifts, both fixed by reading the bold
// runs in the lead paragraph instead:
//
//   Charlotte (fort)  the parenthetical is wiki disambiguation, not a name
//   Fort Lully        the fort is renamed partway through the story; the
//                     base game calls it Navassa and only Freedom Cry uses
//                     Lully, but the wiki titles pages with the later name
//
// The lead conventionally bolds the name and every alternate. The title is
// still the better label — it's the short, recognisable form, where the lead
// often opens with a formal mouthful (Castillo Morro's lead calls it
// "Castillo de los Tres Reyes Magos del Morro") — so only the disambiguator
// is stripped from it, and the bold runs become alternates.
function leadNames(text) {
  const breakAt = text.search(/\n==/);
  const lead = text.slice(0, breakAt > 0 ? breakAt : 1500);
  const bold = [...lead.matchAll(/'''([^']+)'''/g)].map((match) => match[1].trim());
  return [...new Set(bold.filter(Boolean))];
}

function buildEntry(page, kind) {
  // "Charlotte (fort)" is a wiki disambiguation, not what anyone calls it.
  const name = page.title.replace(/\s*\([^)]*\)\s*$/, '');
  const aka = leadNames(page.text).filter((alt) => alt !== name && alt !== page.title);

  const wpReal = page.text.match(/\{\{WP-REAL(\|([^}]*))?\}\}/i);

  return {
    name,
    // Other names the lead gives it — mostly the base game's name for a place
    // the wiki titles by its later one (Fort Lully was Navassa).
    aka,
    kind,
    // null means the wiki claims no real-world counterpart — which covers
    // invented places (Isle-du-Fey), in-game buildings (Nassau bureau), and
    // real places nobody has tagged yet (New Providence, The Blue Hole).
    // Only a person can tell those apart, so they stay in the list.
    realName: wpReal ? (wpReal[2] ? wpReal[2].split('|')[0].trim() : page.title) : null,
    dlc: /\{\{FC\}\}/.test(page.text) ? 'Freedom Cry' : null,
    // Always the page title — the display name may have been cleaned up.
    wikiUrl:
      'https://assassinscreed.fandom.com/wiki/' + encodeURIComponent(page.title.replace(/ /g, '_')),
  };
}

async function main() {
  console.log('Collecting pages from navboxes and categories…');
  const { kinds, fromNavbox } = await collectTitles();
  console.log(`  ${kinds.size} pages (grouping headings dropped)`);

  console.log('Reading page sources…');
  const pages = await fetchPages([...kinds.keys()].sort());

  const candidates = pages
    .map((page) => classify(page, kinds.get(page.title) || 'region', fromNavbox.has(page.title)))
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));

  const outDir = path.join('data', 'candidates');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, CONFIG.gameId + '.json');

  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        gameId: CONFIG.gameId,
        generated: new Date().toISOString().slice(0, 10),
        source: 'assassinscreed.fandom.com (CC BY-SA)',
        candidates,
      },
      null,
      2
    ) + '\n'
  );

  const mapped = candidates.filter((c) => c.realName).length;
  const sites = candidates.filter((c) => c.kind === 'site').length;
  console.log(`\nWrote ${outPath}`);
  console.log(`  ${candidates.length} visitable locations`);
  console.log(`    ${candidates.length - sites} regions, ${sites} sites inside cities`);
  console.log(`    ${mapped} with a real-world name from the wiki`);
  console.log(`    ${candidates.length - mapped} with none — judge those yourself`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
