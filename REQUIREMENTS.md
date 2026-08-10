# Requirements

What the project owner asked for, in order of when it was raised. This is a record of stated requirements only — not design rationale, and not features that were merely proposed.

## Goal

- A website that shows where the real-world places appearing in a game actually are.
- Mainly Ubisoft games. First prototype: *Assassin's Creed IV: Black Flag* (Resynced / remake).
- Landmarks get short write-ups; Fandom wikis are an acceptable source.

## Hosting

- Start as a GitHub Pages project.
- If it gains users, buy a domain and move to Cloudflare.

## Project setup

- Live under `C:\Users\fuzha\Zhaoyuan_Fu\Leafu`.
- Named `gamemap-atlas`.
- No Chinese text inside the project.

## Region boundary

- **Not** an overlay of the game's own map image. Instead, draw a region on the real map with its edges referencing the game's boundary.
  - Reasons given: avoids using someone else's map image, and avoids dealing with the game map's distorted scale.
  - The point of the project is telling players where these places really are.
- The region is a **rectangle**.
- Adjust it by dragging its **four edges**, not corner points.
- An edge must be draggable **anywhere along its length**, not only at a handle.

## Sub-maps and teleports

- A game can open a **sub-map** somewhere else on the world map, also a rectangle.
- Teleport icons can be placed **inside** the main map, each with a name; clicking one jumps to that sub-map.
- Creating a sub-map should hand over an icon to name and **drag into position** by hand.

## Search

- Be able to search the map, to help decide the region.
- Search results should outline the place's area, the way Google Maps does — a city should not come back as a plain box.
- Results must not be capped at five: either scrolling or a search restricted to the current view.
- When a result is only a point, offer the smallest enclosing geometric unit containing it.
  - Settled on: present the enclosing areas as a list to choose from, rather than auto-picking.
- When an enclosing area's shape is used, keep the **originally searched name** — otherwise it is the same as having searched for the larger place.
- Place names fixed to English.

## Saving

- Copying coordinates to the clipboard is not good enough; saving should be more convenient.
- Chosen approach: a local dev server that receives save requests.
- Editing is a local-only workflow; the published site is for viewing.

## UI

- The search box must not sit on top of the zoom controls, and must be collapsible.
- The game selector and options must not be crammed into the top-right corner.
- Support switching games, adding a game, and renaming.
- Colours should echo the game's theme — offer a primary and secondary colour to choose from.
- Black Flag: primary and secondary swapped (teal primary, gold secondary).

## Code

- Split `main.js` into modules.

## Landmark data

- Want an automated route to obtain in-game landmarks.
- Map Genie is a source used **by hand** to compare the game against reality — filtered to categories like camp, cave, city, ruins, fort, jungle. Collectible-level markers are not the point.
- Order of use: the tool produces candidates first; Map Genie is consulted only when a candidate is uncertain.
