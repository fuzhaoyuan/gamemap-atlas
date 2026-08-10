import { MAX_BOUNDARY_POINTS, NOMINATIM, PLACE_LANGUAGE, PREVIEW_THRESHOLD } from './config.js';

export function hasShape(hit) {
  return Boolean(hit.geojson) && hit.geojson.type !== 'Point';
}

// Administrative places (cities, countries, islands) come back with a real
// boundary shape; points (addresses, POIs) don't, so fall back to the
// bounding box Nominatim always returns. Its order is [south, north, west,
// east] as strings, while GeoJSON wants closed [lng, lat] rings.
export function boundaryFromHit(hit) {
  if (hasShape(hit)) return hit.geojson;
  const [south, north, west, east] = hit.boundingbox.map(Number);
  return {
    type: 'Polygon',
    coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
  };
}

export function bboxArea(area) {
  const [south, north, west, east] = (area.boundingbox || []).map(Number);
  if ([south, north, west, east].some(Number.isNaN)) return Infinity;
  return Math.abs(north - south) * Math.abs(east - west);
}

// A place often exists in OSM twice: a `place=city` node and a
// `boundary=administrative` relation carrying the actual outline, both under
// the identical display_name. The node usually ranks first, so without this
// the outline version is invisible and every city collapses to a rectangle.
//
// Only the shapeless twin is dropped. Two *shaped* results sharing a name are
// genuinely different places at different scales — "Tulum" returns both the
// municipality and the town inside it under one display_name — and collapsing
// those hides whichever happened to rank lower.
export function dedupe(hits) {
  const shapedNames = new Set();
  for (const hit of hits) if (hasShape(hit)) shapedNames.add(hit.display_name);

  const seenShapeless = new Set();
  return hits.filter((hit) => {
    if (hasShape(hit)) return true;
    if (shapedNames.has(hit.display_name) || seenShapeless.has(hit.display_name)) return false;
    seenShapeless.add(hit.display_name);
    return true;
  });
}

// Roughly how wide a result is. Shown when several results share a name, which
// is the one case where the name alone can't tell them apart.
export function extentLabel(hit) {
  const [south, north, west, east] = (hit.boundingbox || []).map(Number);
  if ([south, north, west, east].some(Number.isNaN)) return '';
  const km = Math.max(
    (north - south) * 111,
    (east - west) * 111 * Math.cos((((north + south) / 2) * Math.PI) / 180)
  );
  if (km >= 10) return `~${Math.round(km)} km across`;
  if (km >= 1) return `~${km.toFixed(1)} km across`;
  return `~${Math.round(km * 1000)} m across`;
}

export function osmRef(hit) {
  if (!hit.osm_type) return undefined;
  return `${hit.osm_type.charAt(0).toUpperCase()}${hit.osm_id}`;
}

/* ---------------- boundary precision ---------------- */

export function countPoints(geometry) {
  let total = 0;
  const walk = (node) => {
    if (typeof node[0] === 'number') total++;
    else node.forEach(walk);
  };
  if (geometry?.coordinates) walk(geometry.coordinates);
  return total;
}

function perpendicularDistance(point, start, end) {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  if (dx === 0 && dy === 0) return Math.hypot(point[0] - start[0], point[1] - start[1]);
  const t = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / (dx * dx + dy * dy);
  return Math.hypot(point[0] - (start[0] + t * dx), point[1] - (start[1] + t * dy));
}

// Douglas–Peucker, iterative because a pathological ring would otherwise
// recurse once per point and overflow the stack on a 20k-point coastline.
function simplifyRing(ring, tolerance) {
  const n = ring.length;
  if (n < 5) return ring;

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  const stack = [[0, n - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let worst = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const distance = perpendicularDistance(ring[i], ring[first], ring[last]);
      if (distance > worst) {
        worst = distance;
        index = i;
      }
    }
    if (index !== -1 && worst > tolerance) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }

  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(ring[i]);
  // A polygon ring needs at least three distinct points plus the repeated
  // closing one; below that, keep the original rather than emit something
  // Leaflet can't draw.
  return out.length >= 4 ? out : ring;
}

function mapRings(coordinates, depth, fn) {
  if (depth === 0) return fn(coordinates);
  return coordinates.map((child) => mapRings(child, depth - 1, fn));
}

function ringDepth(type) {
  if (type === 'Polygon') return 1;
  if (type === 'MultiPolygon') return 2;
  if (type === 'LineString') return 0;
  if (type === 'MultiLineString') return 1;
  return null;
}

// Trims a shape to a point budget, leaving anything already under it exactly
// as it came. Tolerance is doubled until the budget is met rather than picked
// up front, because the right tolerance depends on how big the place is.
export function fitBoundary(geometry, maxPoints = MAX_BOUNDARY_POINTS) {
  const depth = ringDepth(geometry?.type);
  if (depth === null || countPoints(geometry) <= maxPoints) return geometry;

  let tolerance = 0.00002; // ~2 m
  let result = geometry;
  while (tolerance < 1) {
    const simplified = {
      ...geometry,
      coordinates: mapRings(geometry.coordinates, depth, (ring) => simplifyRing(ring, tolerance)),
    };
    result = simplified;
    if (countPoints(simplified) <= maxPoints) break;
    tolerance *= 2;
  }
  return result;
}

// Search results carry pre-simplified geometry because a result list is 15
// shapes at once. The one being kept is worth re-fetching unsimplified, so a
// small place stays exact instead of inheriting the preview's coarseness.
export async function preciseBoundary(hit) {
  const ref = osmRef(hit);
  if (!ref) return fitBoundary(boundaryFromHit(hit));

  try {
    const res = await fetch(
      `${NOMINATIM}/lookup?format=json&polygon_geojson=1` +
        `&accept-language=${PLACE_LANGUAGE}&osm_ids=${ref}`
    );
    if (!res.ok) throw new Error('lookup returned ' + res.status);
    const [full] = await res.json();
    if (hasShape(full)) return fitBoundary(full.geojson);
  } catch (err) {
    console.warn('Falling back to the preview geometry:', err);
  }
  return fitBoundary(boundaryFromHit(hit));
}

// Overpass encodes an area id as the underlying OSM id plus a type offset.
function areaIdToOsmId(areaId) {
  if (areaId > 3600000000) return 'R' + (areaId - 3600000000);
  if (areaId > 2400000000) return 'W' + (areaId - 2400000000);
  return null;
}

export async function searchPlaces(query, viewbox) {
  const params = new URLSearchParams({
    format: 'json',
    limit: '15',
    polygon_geojson: '1',
    polygon_threshold: PREVIEW_THRESHOLD,
    'accept-language': PLACE_LANGUAGE,
    q: query,
  });

  // viewbox alone only *prefers* results inside the box; bounded=1 is what
  // actually restricts them to it.
  if (viewbox) {
    params.set('viewbox', viewbox.join(','));
    params.set('bounded', '1');
  }

  const res = await fetch(`${NOMINATIM}/search?${params}`);
  if (!res.ok) throw new Error('Nominatim search returned ' + res.status);
  return res.json();
}

// Ask Overpass which areas contain the point, then get their geometry from
// Nominatim so the result objects match search hits exactly.
//
// Deliberately does *not* auto-pick the smallest: a city node usually sits on
// a town hall or harbour, so the tightest enclosing area is often a single
// neighbourhood or even a wharf — Havana's is a street, Nassau's a wharf.
export async function findContainingAreas(hit) {
  const res = await fetch('/api/overpass', {
    method: 'POST',
    body: `[out:json][timeout:25]; is_in(${hit.lat},${hit.lon}); out ids tags;`,
  });
  // Overpass is a free shared service that throttles and times out queued
  // queries; the proxy reports both as 429 so this can say "try again"
  // rather than a generic failure the user can't act on.
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    if (detail) console.warn('Overpass proxy:', detail);
    throw new Error(res.status === 429 ? 'rate-limited' : 'Overpass returned ' + res.status);
  }
  const data = await res.json();

  // is_in also returns timezones, maritime boundaries and seabed features —
  // none of which are places you'd want to mark. Islands are kept alongside
  // administrative areas because they're often the shape people actually
  // mean: New Providence exists both as an admin district whose boundary
  // runs out to sea and as the island itself, and for a pirate-era map it's
  // the island you want.
  const ids = [];
  for (const element of data.elements) {
    const tags = element.tags || {};
    if (!tags.name) continue;
    const wanted =
      tags.boundary === 'administrative' || tags.place === 'island' || tags.place === 'islet';
    if (!wanted) continue;
    const osmId = areaIdToOsmId(element.id);
    if (osmId) ids.push(osmId);
  }
  if (!ids.length) return [];

  const lookup = await fetch(
    `${NOMINATIM}/lookup?format=json&polygon_geojson=1` +
      `&polygon_threshold=${PREVIEW_THRESHOLD}` +
      `&accept-language=${PLACE_LANGUAGE}` +
      `&osm_ids=${ids.join(',')}`
  );
  if (!lookup.ok) throw new Error('Nominatim lookup returned ' + lookup.status);
  const areas = await lookup.json();

  // Order by actual extent rather than admin_level: levels aren't comparable
  // across countries and islands don't have one at all, but bounding-box area
  // ranks everything on the same scale.
  return areas.sort((a, b) => bboxArea(a) - bboxArea(b));
}
