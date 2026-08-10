# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
node server.js        # dev server on :8000 (npm run dev); pass a port as an argument
node server.js --static  # viewer mode on :8001 (npm run prod) — no /api routes at all
npm run check         # syntax-check every source file + validate all JSON
node tools/wiki-candidates.js   # regenerate data/candidates/ac-black-flag.json (~90s)
```

There is no build step, no bundler, and no dependencies — `node_modules` never exists. There are no tests; `npm run check` is the whole verification story, and it should pass before committing.

Editing `js/`, `css/`, or `index.html` only needs a browser reload. **Editing `server.js` requires restarting the process** — Node does not hot-reload, and a stale process silently 404s any route added since it started.

`npm run check` copies browser modules to `.mjs` before checking them, because `node --check` **exits 0 without validating anything** on a `.js` file containing `import`. Checking those files directly proves nothing.

## Requirements

`REQUIREMENTS.md` records what the project owner asked for, in their terms. Treat it as the source of truth for scope; don't widen it. Two standing constraints from it:

- **No Chinese text inside the project.** (Conversation may be in Chinese; files are English.)
- **No game map images.** The project deliberately does not overlay a game's own map art — that was considered and rejected, both because game maps are distorted re-imaginings of real geography and because it means redistributing someone else's artwork. Real places get real OSM boundaries instead.

Map Genie is consulted **by hand** as a reference. Its robots.txt (Ziff Davis) forbids automated access; don't scrape it.

## Architecture

### Viewer / editor split

`main.js` probes `GET /api/ping` at startup. Success means the local dev server is running, which sets `state.editable`, adds `body.editor`, and wires the editor modules. On static hosting (GitHub Pages) the probe fails and every editing control stays hidden via `body:not(.editor) .editor-only`.

This is the central design fact: **authoring is local-only, the deployed site is read-only**, and the same `index.html` serves both. Anything that writes must go through `server.js`, so it must also be gated behind `state.editable`.

### Modules and the event bus

Browser code is plain ES modules loaded natively. `state.js` holds shared mutable state *and* a DOM-`CustomEvent` bus, which exists specifically to break an import cycle: `games.js` emits `EVENTS.gameLoaded`, and `editor.js` / `candidates.js` listen. Neither imports the other. Keep new cross-module notifications on that bus rather than adding imports.

Import direction is otherwise one-way: `config` and `state` and `util` are leaves; `geo` depends on `config`; `mapView` on state/config/util; `games`, `search`, `editor`, `candidates` on those; `main` on everything.

### Data

`data/games/index.json` lists `{id, name}` — the picker reads only this, so `handleSave` keeps it in sync on every save.

The id is the filename and is derived from the name, so **renaming a game renames its files**: `handleSave` moves `data/games/<id>.json` and `data/candidates/<id>.json`, rewrites the index entry, and returns the new id, which the client must adopt (`state.game.id`, the index entry, and `localStorage`) or it will save to a stale path next time. A slug that would collide with a *different* game keeps the old id and reports `collision: true` rather than overwriting.

Landmark `boundary` is GeoJSON. `server.js` writes game files with **geometry on a single line** (`writeGameJson`) while indenting everything else: pretty-printing coordinates put every number on its own row and tripled one real file to 2.2 MB.

All writes go through `writeFileAtomic` (temp file + rename, with retries and a direct-write fallback for Windows `EPERM`). A previous browser-side File System Access implementation truncated a game file to 0 bytes; the atomic path is why that can't recur.

`name` is the real-world name, `gameName` what the game calls it (omitted when identical), `wikiUrl` the game wiki article. `gameName` is what marks a checklist row done.

**Storage and display disagree on purpose.** The stored field named `name` is the real place, but on screen the *game's* name leads and the real one sits underneath — a player arrives looking for Cumberland Bay, not Guantánamo Bay. `displayName()` / `realName()` in `mapView.js` are the only place that inversion lives; the list sorts by `displayName` too, or it looks unsorted. Don't "fix" this by renaming the stored fields.

`kind: "site"` marks a building inside a city (from the wiki's `Landmarks in <city>` categories) and draws a dot at the shape's centre instead of the outline — these do have OSM footprints, but a 60 m building is sub-pixel at the zoom the map opens at. Omitted means a region, drawn as its polygon.

**`state.game.bounds` is currently decorative**: it draws the red rectangle and sets the opening viewport, nothing else. It was once used to validate geocoding results in the candidate pipeline, but that pipeline no longer geocodes. Don't assume anything filters on it.

`data/candidates/` holds the wiki-derived checklist from `tools/wiki-candidates.js` — names and wiki links only, **no geometry and no geocoding**. The panel adds nothing itself; its `search` button hands a place to the search panel, and `state.pendingCandidate` carries the in-game name and wiki link across to whatever gets marked. That flag is cleared by a *trusted* Enter in the search box (`event.isTrusted` distinguishes a real keypress from the synthetic one the checklist dispatches).

An earlier version geocoded every candidate and shipped the geometry; it was dropped because every match still had to be eyeballed — a name-similar hit inside the right region looks identical to a correct one in a list — so the shapes were never trusted, and the file was 20× larger for nothing.

## External services — hard-won specifics

**Nominatim**
- Requests pin `accept-language=en` (`PLACE_LANGUAGE`). Without it names localise to the *author's* browser, freezing e.g. "拿骚" into the file for every later visitor.
- `polygon_threshold` is used **only for search previews** (15 shapes at once, one ever kept — unsimplified that's 165 KB vs 19 KB for one query). Selecting a result re-fetches that one place unsimplified via `/lookup` and trims it with `fitBoundary` to a point budget; the highlight redraws from it and the result is cached on the hit, so the shape on screen is the shape that gets saved. Resolving at mark time instead would leave the preview quietly coarser than the stored geometry. A flat tolerance is wrong in both directions — it leaves a coastline enormous while flattening a small place into a triangle on zoom. Ambergris Caye goes 23,469 → 1,469 points; Cuba (198) and a Havana fortress (193) are left untouched. Douglas–Peucker there is iterative on purpose: a 20k-point ring would overflow the stack recursively.
- **`bounded=1` is not a correctness filter.** It does not return "not found" for a place outside the box — it returns whatever inside the box has a vaguely similar name (searching "Barbados" in the Caribbean yields a Cuban *stadium*). It is fine behind the user-driven "search current view" checkbox, where a visibly wrong result is the user's own doing; never rely on it to validate a match.
- A place commonly exists twice: a `place=city` **node** (no polygon) and a `boundary=administrative` **relation** (the outline), under an identical `display_name`. `dedupe()` in `geo.js` keeps the shaped one and drops only the shapeless twin — two *shaped* results sharing a name are different places at different scales (searching "Tulum" returns both the municipality and the town inside it), and collapsing those hides one.

**Choosing a boundary — recurring traps**
- **Administrative boundaries include territorial waters.** Havana's `admin_level=4` relation reaches 26 km offshore; New Providence's admin district is 23× the island. When a shape looks like it has too much sea, that's why. A lower admin level often fixes it — Havana's old town (`La Habana Vieja`, level 6) stops at the coastline, and is closer to what the game depicts anyway.
- **The obvious search term often doesn't reach the right object.** Plain "Kingston" only returns the node; the historic city is `Kingston Parish Jamaica` (level 6, 13 km) as opposed to the metro-wide "Kingston and Saint Andrew Corporation" (29 km).
- **Some places have no area at all in OSM.** Port Royal exists only as a `place=village` node — every named polygon nearby is a road, hotel or building, and the next area up is the whole parish. Mark those `kind: "site"` rather than saving a bounding box that corresponds to nothing. Misteriosa Bank isn't in OSM under any name or tagging.

**Overpass** (`findContainingAreas`, editor-only)
- Proxied through `POST /api/overpass` because Overpass rejects unrecognised User-Agents and a browser `fetch` cannot set that header at all.
- Mirrors are tried in order (kumi.systems first — measured far more consistent than overpass-api.de, which alternates sub-second replies with 12s gateway timeouts). Responses are cached in-process by query.
- `is_in` returns timezones, maritime boundaries and seabed banks alongside real areas. Only `boundary=administrative` plus `place=island`/`islet` are kept — islands matter because e.g. New Providence exists both as an island and as an admin district 23× larger that runs out to sea.
- Results are ordered by bounding-box area, **not** `admin_level`: levels aren't comparable across countries and islands have none.

**Fandom wiki** (`tools/wiki-candidates.js`)
- Pages are harvested from **two sources that must both be used**. The game navbox's Locations group (`Template:ACIV`, `Template:FC`) reaches outside the Caribbean — Conttoyor and Chinchorro are filed under *Locations in Mexico*, Príncipe is off Africa — but only names top-level places. The category tree supplies the buildings inside them (Castillo de la Real Fuerza, Queen's Staircase). Either source alone silently drops a whole class of locations.
- In that navbox group, a link followed by `{{c|…}}` is a **heading for its contents**, not a place (*Cayman Islands* just groups Cayman Sound and Grand Cayman). Those are detected structurally and dropped *after* merging, because the category tree pulls the same names in on its own. Case and pluralisation vary between navboxes — ACIV writes `{{c|`, Freedom Cry writes `{{C|` and `[[Fort]]s {{C|`.
- **Navbox subgroups restart their numbering**, so one template can hold several `|listN=` for the same N. Freedom Cry's nested `group4 = French Navy` sits before its top-level `group4 = Locations`; taking the first `|list4=` harvested two naval officers as places. Search for the list *after* the group label's index.
- The Appearances requirement applies to **category hits only**. A navbox hit is already the game's own list, and demanding an Appearances section from it drops stubs like Isla Faro that cite the game under References.
- Categories carry **no game attribution**. The Appearances section does, and a bullet tagged `{{Mo}}`/`{{Mdat}}` means the place is only *mentioned* in that game, not visitable. No Black Flag bullet at all means the page belongs to another game.
- `{{WP-REAL}}` marks a real-world counterpart — bare when the name matches the page title, with an argument when it differs (it usually differs: *Cumberland Bay* is Guantánamo Bay). A regex requiring the `|` silently misses half of them.
- `{{FC}}` is the **Freedom Cry** navbox, not a "fictional" marker.
- **A page title is not necessarily the in-game name.** `Charlotte (fort)` carries a disambiguator, and a place renamed during the story is titled by its *later* name — the base game calls Fort Lully "Navassa", and Fort Matías "Punta Guarico". The lead paragraph bolds every alternate, so those are collected into `aka` and shown in the checklist; the title (minus any parenthetical) stays the label, since the lead often opens with a formal mouthful instead.
- Wiki content still describes the 2013 original; only two pages mention "Resynced".

## Leaflet specifics

- Vector layers get `stroke`/`fill` as inline SVG attributes, so they **cannot inherit CSS variables**. `applyTheme()` sets CSS vars for the HTML chrome and calls `setStyle()` separately for every Leaflet layer — guarded, because `L.Marker` (used for `kind: "site"` landmarks) has no `setStyle`, and throwing inside `eachLayer` would leave every layer after it on the old colour.
- Leaflet's CSS puts `position: absolute` **and `user-select: none`** on `.leaflet-marker-icon`, and `pointer-events: none` unless the marker is interactive. Anything non-trivial put inside a `divIcon` inherits all three. `leaflet.css` is loaded before `css/style.css`, so equal-specificity overrides in ours win.
- Leaflet caches the map container's size. Any layout change that isn't a window resize — collapsing the sidebar in particular — needs `map.invalidateSize()`, or every layer draws at stale coordinates.
- Toggling a layer's visibility uses `addTo`/`removeLayer`, never CSS `display`. A marker hidden with CSS reappears at a stale position.
- Subclassing a Leaflet class means auditing inherited methods for state the subclass never sets. An earlier `L.ImageOverlay` subclass inherited `_animateZoom`, which reads a `_bounds` it never had; the throw aborted Leaflet's event dispatch for every layer queued behind it, scattering unrelated markers.
