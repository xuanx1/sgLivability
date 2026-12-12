// Walking routes over the OpenStreetMap path network, read from the local Singapore extract
// (osmfile.js), or through the public Overpass API (no key) when the extract cannot be had.
//
// Every way a person may walk along is fetched: footways, paths, steps, indoor corridors, pedestrian
// streets, and roads from service lanes up to trunk roads, whose pavements are mostly not mapped apart
// from them. Motorways and their slip roads, ways under construction or proposed, and ways closed to
// people on foot are left out. Ways are joined where they share a point, and long segments are cut into
// pieces of at most 20 metres, so a point snaps to the network within about 10 metres of a passing path.
//
// From a set of destinations (bus stops, station exits, hawker centres) one shortest-path search over
// the whole network gives every point its walk to the nearest destination, and how much of that walk is
// under cover: a covered way (covered walkways and linkways, arcades, covered steps), a pedestrian
// underpass or an indoor corridor, as in the covered layer of osm.js. A point joins the network in a
// straight line, uncovered, at the node that gives the shortest walk among those a little further than
// its nearest one: 15 metres for a destination, 40 metres (about half an HDB block's length) for a home.

import fs from 'node:fs/promises';
import path from 'node:path';
import { overpass } from './osm.js';
import { osmQuery } from './osmfile.js';
import { CACHE_DIR } from './seed.js';

const KX = 111320 * Math.cos((1.35 * Math.PI) / 180); // metres per degree of longitude in Singapore
const KY = 110574; // metres per degree of latitude
const MICRO = 1e6; // coordinates are kept in millionths of a degree, about 0.1 metre
export const MAX_EDGE_M = 20; // longer segments are cut into pieces no longer than this
export const MAX_SNAP_M = 300; // a home further than this from any path is off the network
export const TARGET_SLACK_M = 15; // a destination joins every node up to this much further than its nearest
export const HOME_SLACK_M = 40; // a home joins the best node up to this much further than its nearest
export const COVERED = 1; // way flag: under cover

const SG = 'area["ISO3166-1"="SG"][admin_level=2]->.sg;';
// Pedestrian ways, and roads that have pavements beside them.
const HIGHWAYS = '^(footway|path|pedestrian|steps|corridor|cycleway|living_street|bridleway|track|platform'
  + '|service|residential|unclassified|road|tertiary|tertiary_link|secondary|secondary_link'
  + '|primary|primary_link|trunk|trunk_link)$';

/** Overpass QL for every walkable way, within a "south,west,north,east" box if given (the 'walk' selector in osmfile.js). */
export function walkQuery(bbox) {
  const within = bbox ? `(${bbox})` : '';
  return `[out:json][timeout:600];${SG}`
    + `way["highway"~"${HIGHWAYS}"]["foot"!="no"]${within}(area.sg)->.w;`
    // Closed to all, unless people on foot are let through.
    + '(.w; - way.w["access"="no"]["foot"!~"^(yes|designated|permissive)$"];);'
    + 'out tags geom qt;';
}
export const WALK_QUERY = walkQuery();

// All of Singapore in one answer is too slow for a busy public server to send before the five-minute
// limit in osm.js: it is fetched in tiles of a 4 x 3 grid over lon 103.59-104.05, lat 1.20-1.48. The
// tile south of East Coast is all sea; an empty answer counts as a failure in osm.js, so it is left out.
const COLS = 4;
const ROWS = 3;
export const WALK_TILES = [];
for (let i = 0; i < COLS; i += 1) {
  for (let j = 0; j < ROWS; j += 1) {
    if (i === 3 && j === 0) continue; // sea
    const w = 103.59 + (i * 0.46) / COLS;
    const s = 1.2 + (j * 0.28) / ROWS;
    WALK_TILES.push([s, w, s + 0.28 / ROWS, w + 0.46 / COLS].map((v) => v.toFixed(4)).join(','));
  }
}

/** Every walkable way in Singapore: from the extract, or from Overpass tile by tile (a way crossing tiles is kept once). */
export async function fetchWalkWays() {
  try {
    return await osmQuery('walk');
  } catch (err) {
    console.warn(`[walknet] extract unavailable (${err.message}); asking Overpass`);
  }
  const byId = new Map();
  for (const tile of WALK_TILES) {
    // A tile the servers turn away is asked for again after a pause, twice.
    let elements;
    for (let attempt = 0; !elements; attempt += 1) {
      try {
        elements = await overpass(walkQuery(tile));
      } catch (err) {
        if (attempt === 2) throw err;
        await new Promise((r) => setTimeout(r, 60000));
      }
    }
    for (const e of elements) byId.set(e.id, e);
  }
  return [...byId.values()];
}

// Under cover, as in osm.js: covered pedestrian ways, pedestrian underpasses, and indoor corridors.
const SHELTER_WAYS = /^(footway|path|pedestrian|steps|corridor|cycleway|living_street|service|track)$/;
const ON_FOOT = /^(footway|path|pedestrian|steps|corridor)$/;
const ROOF = /^(yes|arcade|colonnade|roof|partial)$/;
const UNDERPASS = /^(yes|building_passage)$/;
function flagsOf(tags = {}) {
  const hw = tags.highway || '';
  const covered = hw === 'corridor'
    || (SHELTER_WAYS.test(hw) && ROOF.test(tags.covered || ''))
    || (ON_FOOT.test(hw) && UNDERPASS.test(tags.tunnel || ''));
  return covered ? COVERED : 0;
}

/**
 * Overpass ways (with geometry) → { ways: [[flags, x0, y0, dx1, dy1, ...]] }: integer millionths of a
 * degree, the first point whole and each later one as the step from the point before.
 */
export function compactWays(elements) {
  const ways = [];
  for (const e of elements) {
    if (e.type !== 'way' || !(e.geometry?.length > 1)) continue;
    const out = [flagsOf(e.tags)];
    let px = 0;
    let py = 0;
    for (const p of e.geometry) {
      if (!p) continue; // a point outside the answer's box
      const x = Math.round(p.lon * MICRO);
      const y = Math.round(p.lat * MICRO);
      if (out.length > 1 && x === px && y === py) continue;
      out.push(x - px, y - py);
      px = x;
      py = y;
    }
    if (out.length >= 5) ways.push(out);
  }
  return { ways };
}

/** Calls fn(flags, x, y, first) for every point of every compact way, in millionths of a degree. */
function eachPoint(compact, fn) {
  for (const w of compact.ways) {
    let x = 0;
    let y = 0;
    for (let i = 1; i < w.length; i += 2) {
      x += w[i];
      y += w[i + 1];
      fn(w[0], x, y, i === 1);
    }
  }
}

/**
 * The walking network: { nodes, coords (lon, lat pairs), offsets, targets, lengths (metres), covered,
 * component (connected piece of each node), componentSize }. Adjacency is compressed rows: the edges
 * of node u are offsets[u] .. offsets[u + 1] - 1. Ways meet at points they share exactly.
 */
export function buildGraph(compact, maxEdge = MAX_EDGE_M) {
  // Bounds, to key a point by its offset from the corner, and an upper bound on nodes and edges.
  let x0 = Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  let points = 0;
  let pieces = 0;
  let px = 0;
  let py = 0;
  eachPoint(compact, (f, x, y, first) => {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    points += 1;
    if (!first) pieces += Math.max(1, Math.ceil(Math.hypot((x - px) * KX, (y - py) * KY) / MICRO / maxEdge));
    px = x;
    py = y;
  });
  const span = y1 - y0 + 1;

  const maxNodes = points + pieces;
  const coords = new Float64Array(maxNodes * 2);
  const from = new Int32Array(pieces);
  const to = new Int32Array(pieces);
  const lengths = new Float32Array(pieces);
  const flags = new Uint8Array(pieces);
  const ids = new Map(); // point key → node
  let nodes = 0;
  let edges = 0;
  const addNode = (lon, lat) => { coords[nodes * 2] = lon; coords[nodes * 2 + 1] = lat; return nodes++; };
  let prev = -1;
  eachPoint(compact, (f, x, y, first) => {
    const key = (x - x0) * span + (y - y0);
    let node = ids.get(key);
    if (node === undefined) { node = addNode(x / MICRO, y / MICRO); ids.set(key, node); }
    if (!first && node !== prev) {
      // Cut the segment into equal pieces, with nodes of its own between them.
      const metres = Math.hypot((x - px) * KX, (y - py) * KY) / MICRO;
      const n = Math.max(1, Math.ceil(metres / maxEdge));
      let a = prev;
      for (let k = 1; k <= n; k += 1) {
        const b = k === n ? node : addNode((px + ((x - px) * k) / n) / MICRO, (py + ((y - py) * k) / n) / MICRO);
        from[edges] = a;
        to[edges] = b;
        lengths[edges] = metres / n;
        flags[edges] = f & COVERED;
        edges += 1;
        a = b;
      }
    }
    prev = node;
    px = x;
    py = y;
  });

  // Both directions of every edge, grouped by the node they leave.
  const offsets = new Int32Array(nodes + 1);
  for (let e = 0; e < edges; e += 1) { offsets[from[e] + 1] += 1; offsets[to[e] + 1] += 1; }
  for (let u = 0; u < nodes; u += 1) offsets[u + 1] += offsets[u];
  const fill = offsets.slice(0, nodes);
  const targets = new Int32Array(edges * 2);
  const len = new Float32Array(edges * 2);
  const covered = new Uint8Array(edges * 2);
  for (let e = 0; e < edges; e += 1) {
    for (const [u, v] of [[from[e], to[e]], [to[e], from[e]]]) {
      const k = fill[u]++;
      targets[k] = v;
      len[k] = lengths[e];
      covered[k] = flags[e];
    }
  }

  // Connected pieces of the network: islands, and fragments not joined to any road.
  const component = new Int32Array(nodes).fill(-1);
  const sizes = [];
  const queue = new Int32Array(nodes);
  for (let s = 0; s < nodes; s += 1) {
    if (component[s] >= 0) continue;
    const c = sizes.length;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    component[s] = c;
    while (head < tail) {
      const u = queue[head++];
      for (let k = offsets[u]; k < offsets[u + 1]; k += 1) {
        const v = targets[k];
        if (component[v] < 0) { component[v] = c; queue[tail++] = v; }
      }
    }
    sizes.push(tail);
  }

  return {
    nodes,
    edges,
    coords: coords.slice(0, nodes * 2),
    offsets,
    targets,
    lengths: len,
    covered,
    component,
    componentSize: Int32Array.from(sizes),
  };
}

/**
 * Nearest-node lookup on a grid of about 110 m cells: (lon, lat, accept?) → { node, metres }, node -1
 * if none within 2 km. Nodes in pieces of the network smaller than minComponent (an unconnected
 * fragment, a platform mapped on its own) are skipped; accept(node), if given, can skip more.
 */
export function snapIndex(graph, minComponent = 100) {
  const cell = 0.001;
  const { nodes, coords, component, componentSize } = graph;
  let lon0 = Infinity;
  let lat0 = Infinity;
  let lon1 = -Infinity;
  let lat1 = -Infinity;
  for (let u = 0; u < nodes; u += 1) {
    const lon = coords[u * 2];
    const lat = coords[u * 2 + 1];
    if (lon < lon0) lon0 = lon;
    if (lon > lon1) lon1 = lon;
    if (lat < lat0) lat0 = lat;
    if (lat > lat1) lat1 = lat;
  }
  const cols = Math.floor((lon1 - lon0) / cell) + 1;
  const rows = Math.floor((lat1 - lat0) / cell) + 1;
  const cellOf = (u) => Math.floor((coords[u * 2 + 1] - lat0) / cell) * cols + Math.floor((coords[u * 2] - lon0) / cell);
  const kept = (u) => componentSize[component[u]] >= minComponent;
  // Nodes sorted by cell: those of cell c are at start[c] .. start[c + 1] - 1.
  const start = new Int32Array(cols * rows + 1);
  for (let u = 0; u < nodes; u += 1) if (kept(u)) start[cellOf(u) + 1] += 1;
  for (let c = 0; c < cols * rows; c += 1) start[c + 1] += start[c];
  const fill = start.slice(0, cols * rows);
  const members = new Int32Array(start[cols * rows]);
  for (let u = 0; u < nodes; u += 1) if (kept(u)) members[fill[cellOf(u)]++] = u;

  const ringM = cell * Math.min(KX, KY);
  const maxRings = Math.ceil(2000 / ringM);
  const snap = (lon, lat, accept) => {
    const ci = Math.floor((lon - lon0) / cell);
    const cj = Math.floor((lat - lat0) / cell);
    let best = Infinity;
    let node = -1;
    for (let r = 0; r <= maxRings; r += 1) {
      for (let j = Math.max(0, cj - r); j <= Math.min(rows - 1, cj + r); j += 1) {
        // Whole rows at the top and bottom of the ring, the two end cells on the rows between.
        const step = j === cj - r || j === cj + r ? 1 : 2 * r || 1;
        for (let i = ci - r; i <= ci + r; i += step) {
          if (i < 0 || i >= cols) continue;
          const c = j * cols + i;
          for (let k = start[c]; k < start[c + 1]; k += 1) {
            const u = members[k];
            const d = Math.hypot((coords[u * 2] - lon) * KX, (coords[u * 2 + 1] - lat) * KY);
            if (d < best && (!accept || accept(u))) { best = d; node = u; }
          }
        }
      }
      // Anything in a ring further out is at least r cells away.
      if (best <= r * ringM) break;
    }
    return { node, metres: best };
  };
  /** Calls fn(node, metres) for every node within `radius` metres. */
  snap.within = (lon, lat, radius, fn) => {
    const i0 = Math.max(0, Math.floor((lon - lon0 - radius / KX) / cell));
    const i1 = Math.min(cols - 1, Math.floor((lon - lon0 + radius / KX) / cell));
    const j0 = Math.max(0, Math.floor((lat - lat0 - radius / KY) / cell));
    const j1 = Math.min(rows - 1, Math.floor((lat - lat0 + radius / KY) / cell));
    for (let j = j0; j <= j1; j += 1) {
      for (let i = i0; i <= i1; i += 1) {
        const c = j * cols + i;
        for (let k = start[c]; k < start[c + 1]; k += 1) {
          const u = members[k];
          const d = Math.hypot((coords[u * 2] - lon) * KX, (coords[u * 2 + 1] - lat) * KY);
          if (d <= radius) fn(u, d);
        }
      }
    }
  };
  return snap;
}

/** Binary min-heap of (key, node) on typed arrays, holding at most `capacity` entries. */
function heap(capacity) {
  const keys = new Float64Array(capacity);
  const vals = new Int32Array(capacity);
  let size = 0;
  return {
    get size() { return size; },
    push(k, v) {
      let i = size++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (keys[p] <= k) break;
        keys[i] = keys[p];
        vals[i] = vals[p];
        i = p;
      }
      keys[i] = k;
      vals[i] = v;
    },
    /** Removes the smallest entry; returns its node, with its key in `top`. */
    pop() {
      const v = vals[0];
      this.top = keys[0];
      const k = keys[--size];
      const x = vals[size];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= size) break;
        if (c + 1 < size && keys[c + 1] < keys[c]) c += 1;
        if (keys[c] >= k) break;
        keys[i] = keys[c];
        vals[i] = vals[c];
        i = c;
      }
      keys[i] = k;
      vals[i] = x;
      return v;
    },
  };
}

/**
 * Walks from every node to the nearest of the targets ([lon, lat]) over the network, in one search from
 * all of them at once: { dist, cov } in metres, cov being the part of that walk under cover (Infinity
 * and 0 where no target can be reached). A target joins the network at every node up to `slack` metres
 * further than its nearest (a bus stop lies between a road and its pavement, mapped as two ways that
 * meet only at crossings); that first leg counts, uncovered.
 */
export function multiSourceRoute(graph, snap, targets, slack = TARGET_SLACK_M) {
  const { nodes, offsets, targets: to, lengths, covered } = graph;
  const dist = new Float64Array(nodes).fill(Infinity);
  const cov = new Float64Array(nodes);
  const starts = [];
  for (const [lon, lat] of targets) {
    const s = snap(lon, lat);
    if (s.node < 0) continue; // off the map
    snap.within(lon, lat, s.metres + slack, (u, d) => {
      if (d < dist[u]) { dist[u] = d; starts.push(u); }
    });
  }
  // Each improvement of a node's walk adds one entry: at most one per directed edge, plus the starts.
  const q = heap(to.length + starts.length);
  for (const u of starts) q.push(dist[u], u);
  while (q.size) {
    const u = q.pop();
    const d = q.top;
    if (d > dist[u]) continue; // superseded
    for (let k = offsets[u]; k < offsets[u + 1]; k += 1) {
      const v = to[k];
      const nd = d + lengths[k];
      if (nd < dist[v]) {
        dist[v] = nd;
        cov[v] = cov[u] + (covered[k] ? lengths[k] : 0);
        q.push(nd, v);
      }
    }
  }
  return { dist: Float32Array.from(dist), cov: Float32Array.from(cov) };
}

/**
 * The walk from a point to the nearest target: (lon, lat) → { metres, coveredMetres, snapMetres }. The
 * point joins the network at whichever node, up to `slack` metres further than the nearest one from
 * which a target can be reached, gives the shortest walk: the nearest is often a service road that
 * meets the footway to the stop only far away. That first leg counts as uncovered. Further than
 * MAX_SNAP_M from the network, metres and coveredMetres are null.
 */
export function walkFrom(graph, snap, routed, slack = HOME_SLACK_M) {
  const { dist, cov } = routed;
  const reachable = (u) => dist[u] < Infinity;
  return (lon, lat) => {
    const s = snap(lon, lat, reachable);
    if (s.node < 0 || s.metres > MAX_SNAP_M) return { metres: null, coveredMetres: null, snapMetres: s.node < 0 ? null : s.metres };
    let best = s.metres + dist[s.node];
    let at = s.node;
    let leg = s.metres;
    snap.within(lon, lat, s.metres + slack, (u, d) => {
      if (d + dist[u] < best) { best = d + dist[u]; at = u; leg = d; }
    });
    return { metres: best, coveredMetres: cov[at], snapMetres: leg, node: at };
  };
}

// ---------- The network, cached ----------
// About 11 MB compacted, so it is kept in the working cache (and the Actions cache), not in the
// committed starter data. Refreshed monthly; while it cannot be fetched, walks are straight lines.
const WALK_FILE = path.join(CACHE_DIR, 'osm-walk.json');
const WALK_TTL = 30 * 24 * 60 * 60 * 1000;

/** { graph, snap } for routing, or null when the network is not available. */
export async function getWalkNetwork() {
  let cached = null;
  try { cached = JSON.parse(await fs.readFile(WALK_FILE, 'utf8')); } catch { /* none yet */ }
  if (!cached || Date.now() - new Date(cached.builtAt).getTime() > WALK_TTL) {
    try {
      const fresh = { builtAt: new Date().toISOString(), ...compactWays(await fetchWalkWays()) };
      if (fresh.ways.length < 100000) throw new Error(`only ${fresh.ways.length} ways`);
      await fs.mkdir(CACHE_DIR, { recursive: true });
      await fs.writeFile(WALK_FILE, JSON.stringify(fresh));
      cached = fresh;
    } catch (err) {
      console.warn(`[walknet] walking network refresh failed: ${err.message}`);
    }
  }
  if (!cached?.ways?.length) return null;
  const graph = buildGraph(cached);
  return { graph, snap: snapIndex(graph), builtAt: cached.builtAt, ways: cached.ways.length };
}
