// OpenStreetMap read from a local Singapore extract instead of the Overpass API.
//
// BBBike cuts a "Singapore" extract from the planet every week (about 40 MB as .osm.pbf, no key). It is
// downloaded to the working cache when missing or a week old, read once per process into a compact
// index, and each Overpass query the index used to send is answered here by a selector that keeps the
// same tag filters and returns elements in the shape Overpass gave (type, id, tags; lat/lon for nodes;
// `center` for "out center"; `geometry` for "out geom"). Callers keep their Overpass QL as the
// fallback for when the file cannot be had: osmQuery(name).catch(() => overpass(QUERY)).
//
// The extract's box takes in a little of Johor and the Riau islands, so "(area.sg)" is kept by testing
// against Singapore's own national boundary (relation 536780, which runs out to sea like Overpass's
// area), assembled from the file.
//
// The .pbf format is decoded here over the `pbf` protobuf reader: osm-pbf-parser took 200 seconds and
// pulled in 54 packages to read the same file, as one object per node.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Pbf from 'pbf';
import { CACHE_DIR } from './seed.js';

export const PBF_URL = 'https://download.bbbike.org/osm/bbbike/Singapore/Singapore.osm.pbf';
export const PBF_FILE = path.join(CACHE_DIR, 'singapore.osm.pbf');
const PBF_TTL = 7 * 24 * 60 * 60 * 1000; // BBBike refreshes its extracts weekly
const KEEP_MS = 10 * 60 * 1000; // the index (a few hundred MB) is let go after this long unused
const SG_RELATION = 536780; // Singapore, boundary=administrative, admin_level=2
const E7 = 1e7; // coordinates are kept in ten-millionths of a degree, as in the file

// ---------- Download ----------

/** Fetch the extract when there is none or it is a week old; a failed fetch keeps the old file. */
async function refreshFile() {
  const stat = await fsp.stat(PBF_FILE).catch(() => null);
  if (stat && Date.now() - stat.mtimeMs < PBF_TTL) return;
  const part = `${PBF_FILE}.part`;
  try {
    const res = await fetch(PBF_URL, { headers: { 'User-Agent': 'livability-index/1.0' }, signal: AbortSignal.timeout(10 * 60 * 1000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await fsp.mkdir(CACHE_DIR, { recursive: true });
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part));
    // A cut-off or error page is not an extract: the file opens with a short OSMHeader block.
    const head = Buffer.alloc(32);
    const fd = await fsp.open(part);
    try { await fd.read(head, 0, 32, 0); } finally { await fd.close(); }
    const { size } = await fsp.stat(part);
    if (size < 5e6 || head.readUInt32BE(0) > 64 * 1024 || !head.includes('OSMHeader')) throw new Error(`not an extract (${size} bytes)`);
    await fsp.rename(part, PBF_FILE);
    console.log(`[osmfile] downloaded ${(size / 1e6).toFixed(1)} MB`);
  } catch (err) {
    await fsp.rm(part, { force: true });
    if (!stat) throw new Error(`OpenStreetMap extract unavailable (${err.message})`);
    console.warn(`[osmfile] refresh failed (${err.message}); using the copy from ${new Date(stat.mtimeMs).toISOString().slice(0, 10)}`);
  }
}

// ---------- Decoding ----------

// Typed arrays that grow as the file is read.
class Grow {
  constructor(Type) { this.Type = Type; this.a = new Type(1 << 16); this.n = 0; }
  push(v) {
    if (this.n === this.a.length) { const b = new this.Type(this.a.length * 2); b.set(this.a); this.a = b; }
    this.a[this.n++] = v;
  }
  done() { return this.a.slice(0, this.n); }
}

/** Index of id in a sorted Float64Array, or -1. */
function find(ids, id) {
  let lo = 0;
  let hi = ids.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = ids[mid];
    if (v === id) return mid;
    if (v < id) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}

const tagsOf = (keys, vals, strings) => {
  if (!keys.length) return null;
  const t = {};
  for (let i = 0; i < keys.length; i += 1) t[strings[keys[i]]] = strings[vals[i]];
  return t;
};

/** Read the extract into { nodes, ways, relations, timestamp }; see the comments on each part. */
function decode(buf) {
  // Nodes: every node's id and position (the file lists them by id), and the tags of tagged ones.
  const nodeIds = new Grow(Float64Array);
  const nodeLat = new Grow(Int32Array);
  const nodeLon = new Grow(Int32Array);
  const taggedAt = new Grow(Float64Array); // ids of tagged nodes; positions are resolved at the end
  const taggedTags = [];
  // Ways: tags (null when untagged, as for most parts of multipolygons) and node ids.
  const wayIds = new Grow(Float64Array);
  const wayTags = [];
  const wayRefs = [];
  // Relations: tags and members ({ types, ids, roles }, types 0 node, 1 way, 2 relation).
  const relIds = new Grow(Float64Array);
  const relTags = [];
  const relMembers = [];
  let timestamp = null;

  let pos = 0;
  while (pos < buf.length) {
    const headerLen = buf.readUInt32BE(pos);
    pos += 4;
    const header = new Pbf(buf.subarray(pos, pos + headerLen)).readFields((tag, h, p) => {
      if (tag === 1) h.type = p.readString(); else if (tag === 3) h.size = p.readVarint();
    }, { type: '', size: 0 });
    pos += headerLen;
    const blob = new Pbf(buf.subarray(pos, pos + header.size)).readFields((tag, b, p) => {
      if (tag === 1) b.raw = p.readBytes(); else if (tag === 3) b.zlib = p.readBytes();
      else if (tag === 4 || tag === 6 || tag === 7) b.unsupported = tag;
    }, {});
    pos += header.size;
    if (blob.unsupported) throw new Error(`compression ${blob.unsupported} in the extract is not supported`);
    const data = blob.raw || zlib.inflateSync(blob.zlib);

    if (header.type === 'OSMHeader') {
      new Pbf(data).readFields((tag, _, p) => {
        if (tag === 32) timestamp = new Date(p.readVarint() * 1000).toISOString();
      }, null);
      continue;
    }
    if (header.type !== 'OSMData') continue;

    // A block: its string table, then groups of one kind of element each.
    const block = { strings: [], groups: [], gran: 100, latOff: 0, lonOff: 0 };
    new Pbf(data).readFields((tag, b, p) => {
      if (tag === 1) p.readMessage((t, s, q) => { if (t === 1) s.push(q.readString()); }, b.strings);
      else if (tag === 2) { const end = p.readVarint() + p.pos; b.groups.push([p.pos, end]); p.pos = end; }
      else if (tag === 17) b.gran = p.readVarint();
      else if (tag === 19) b.latOff = p.readVarint(true);
      else if (tag === 20) b.lonOff = p.readVarint(true);
    }, block);
    const { strings, gran, latOff, lonOff } = block;
    const toE7 = (off, v) => Math.round((off + gran * v) / 100);
    const p = new Pbf(data);
    for (const [start, end] of block.groups) {
      p.pos = start;
      p.readFields((tag, _, q) => {
        if (tag === 2) {
          // Dense nodes: ids and positions as running deltas; tags as key, value, ..., 0 per node.
          const d = q.readMessage((t, o, r) => {
            if (t === 1) r.readPackedSVarint(o.id);
            else if (t === 8) r.readPackedSVarint(o.lat);
            else if (t === 9) r.readPackedSVarint(o.lon);
            else if (t === 10) r.readPackedVarint(o.kv);
          }, { id: [], lat: [], lon: [], kv: [] });
          let id = 0; let lat = 0; let lon = 0; let k = 0;
          for (let i = 0; i < d.id.length; i += 1) {
            id += d.id[i]; lat += d.lat[i]; lon += d.lon[i];
            nodeIds.push(id); nodeLat.push(toE7(latOff, lat)); nodeLon.push(toE7(lonOff, lon));
            if (k < d.kv.length && d.kv[k] !== 0) {
              const t = {};
              for (; k < d.kv.length && d.kv[k] !== 0; k += 2) t[strings[d.kv[k]]] = strings[d.kv[k + 1]];
              taggedAt.push(id); taggedTags.push(t);
            }
            k += 1;
          }
        } else if (tag === 1) {
          // A plain node (rare: most writers use dense nodes).
          const o = q.readMessage((t, n, r) => {
            if (t === 1) n.id = r.readSVarint(); else if (t === 2) r.readPackedVarint(n.keys);
            else if (t === 3) r.readPackedVarint(n.vals); else if (t === 8) n.lat = r.readSVarint();
            else if (t === 9) n.lon = r.readSVarint();
          }, { id: 0, keys: [], vals: [], lat: 0, lon: 0 });
          nodeIds.push(o.id); nodeLat.push(toE7(latOff, o.lat)); nodeLon.push(toE7(lonOff, o.lon));
          const t = tagsOf(o.keys, o.vals, strings);
          if (t) { taggedAt.push(o.id); taggedTags.push(t); }
        } else if (tag === 3) {
          const w = q.readMessage((t, o, r) => {
            if (t === 1) o.id = r.readVarint(true); else if (t === 2) r.readPackedVarint(o.keys);
            else if (t === 3) r.readPackedVarint(o.vals); else if (t === 8) r.readPackedSVarint(o.refs);
          }, { id: 0, keys: [], vals: [], refs: [] });
          const refs = new Float64Array(w.refs.length);
          let ref = 0;
          for (let i = 0; i < refs.length; i += 1) { ref += w.refs[i]; refs[i] = ref; }
          wayIds.push(w.id); wayTags.push(tagsOf(w.keys, w.vals, strings)); wayRefs.push(refs);
        } else if (tag === 4) {
          const rel = q.readMessage((t, o, r) => {
            if (t === 1) o.id = r.readVarint(true); else if (t === 2) r.readPackedVarint(o.keys);
            else if (t === 3) r.readPackedVarint(o.vals); else if (t === 8) r.readPackedVarint(o.roles);
            else if (t === 9) r.readPackedSVarint(o.mem); else if (t === 10) r.readPackedVarint(o.types);
          }, { id: 0, keys: [], vals: [], roles: [], mem: [], types: [] });
          const ids = new Float64Array(rel.mem.length);
          let m = 0;
          for (let i = 0; i < ids.length; i += 1) { m += rel.mem[i]; ids[i] = m; }
          relIds.push(rel.id); relTags.push(tagsOf(rel.keys, rel.vals, strings));
          relMembers.push({ types: Uint8Array.from(rel.types), ids, roles: rel.roles.map((s) => strings[s]) });
        }
      }, null, end);
    }
  }

  // The format sorts each kind by id (osmium's Sort.Type_then_ID), which lookups below rely on.
  const ids = nodeIds.done();
  for (const [name, a] of [['nodes', ids], ['ways', wayIds.a.subarray(0, wayIds.n)], ['relations', relIds.a.subarray(0, relIds.n)]]) {
    for (let i = 1; i < a.length; i += 1) if (a[i] <= a[i - 1]) throw new Error(`${name} in the extract are not sorted by id`);
  }
  // Node ids in ways become positions in the node arrays (-1 for a node outside the extract).
  const refsAt = wayRefs.map((refs) => {
    const at = new Int32Array(refs.length);
    for (let i = 0; i < refs.length; i += 1) at[i] = find(ids, refs[i]);
    return at;
  });
  const tagged = taggedAt.done();
  const taggedIdx = new Int32Array(tagged.length);
  for (let i = 0; i < tagged.length; i += 1) taggedIdx[i] = find(ids, tagged[i]);
  return {
    timestamp,
    nodes: { ids, lat: nodeLat.done(), lon: nodeLon.done(), tagged: { idx: taggedIdx, tags: taggedTags } },
    ways: { ids: wayIds.done(), tags: wayTags, refs: refsAt },
    relations: { ids: relIds.done(), tags: relTags, members: relMembers },
  };
}

// ---------- Singapore's boundary ----------

/** Lines ([[lonE7, latE7], ...]) joined end to end from ways given as node positions; closed rings end where they start. */
function chains(index, parts) {
  const open = parts.map((at) => Array.from(at)).filter((a) => a.length > 1 && a.every((i) => i >= 0));
  const out = [];
  while (open.length) {
    let line = open.pop();
    // Extend the line at either end with any way that shares that end node, either way round.
    for (let grew = true; grew && line[0] !== line[line.length - 1];) {
      grew = false;
      const head = line[0];
      const end = line[line.length - 1];
      for (let i = 0; i < open.length; i += 1) {
        const w = open[i];
        const rev = () => w.slice().reverse();
        if (w[0] === end || w[w.length - 1] === end) line = line.concat((w[0] === end ? w : rev()).slice(1));
        else if (w[0] === head || w[w.length - 1] === head) line = (w[w.length - 1] === head ? w : rev()).slice(0, -1).concat(line);
        else continue;
        open.splice(i, 1);
        grew = true;
        break;
      }
    }
    out.push(line.map((i) => [index.nodes.lon[i], index.nodes.lat[i]]));
  }
  return out;
}

// Singapore's line with Indonesia is outside the extract's box, which ends a little south of the
// main island: only the Malaysian side (Johor Strait, and the sea east and west of it) is in the
// file. The southern side is closed with these points, east to west, after the 1973 Singapore-
// Indonesia territorial sea agreement and its 2009 and 2014 extensions, rounded. The line runs
// mid-channel, kilometres from land on either side, so rounding moves nothing across it.
const SOUTH = [[104.0333, 1.2695], [103.8808, 1.2073], [103.8598, 1.1960], [103.8050, 1.1714], [103.7407, 1.1304], [103.6707, 1.1794], [103.5700, 1.1900]]
  .map(([x, y]) => [Math.round(x * E7), Math.round(y * E7)]);

/**
 * A point-in-Singapore test over the national boundary, even-odd over its rings. A grid of 0.01°
 * cells answers at once for cells no boundary segment passes through, which is nearly all of them.
 */
function boundaryTest(index) {
  const r = find(index.relations.ids, SG_RELATION);
  if (r < 0) throw new Error('Singapore boundary not in the extract');
  const mem = index.relations.members[r];
  const parts = [];
  for (let i = 0; i < mem.ids.length; i += 1) {
    if (mem.types[i] !== 1 || !/^(outer|inner|)$/.test(mem.roles[i])) continue;
    const w = find(index.ways.ids, mem.ids[i]);
    if (w >= 0) parts.push(index.ways.refs[w]);
  }
  const lines = chains(index, parts);
  const closed = (l) => l.length > 3 && l[0][0] === l[l.length - 1][0] && l[0][1] === l[l.length - 1][1];
  let rs = lines.filter(closed);
  if (!rs.length) {
    // The Malaysian side, as one line from west of Tuas to east of Changi, closed round the south.
    const line = lines.reduce((a, b) => (b.length > a.length ? b : a), []);
    if (line.length < 50) throw new Error('Singapore boundary not in the extract');
    if (line[0][0] > line[line.length - 1][0]) line.reverse();
    const [west, east] = [line[0], line[line.length - 1]];
    if (west[0] > 103.65 * E7 || east[0] < 104.0 * E7) throw new Error('Singapore boundary incomplete in the extract');
    rs = [[...line, ...SOUTH, west]];
  }

  const ringHas = (ring, x, y) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  const exact = (x, y) => rs.reduce((inside, ring) => (ringHas(ring, x, y) ? !inside : inside), false);

  const CELL = 0.01 * E7;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const ring of rs) for (const [x, y] of ring) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  const cols = Math.ceil((maxX - minX) / CELL) + 1;
  const rows = Math.ceil((maxY - minY) / CELL) + 1;
  const grid = new Int8Array(cols * rows); // 0 crossed by the boundary, 1 inside, -1 outside
  const crossed = new Uint8Array(cols * rows);
  for (const ring of rs) {
    for (let i = 1; i < ring.length; i += 1) {
      const [x0, y0] = ring[i - 1];
      const [x1, y1] = ring[i];
      for (let c = Math.floor((Math.min(x0, x1) - minX) / CELL); c <= Math.floor((Math.max(x0, x1) - minX) / CELL); c += 1) {
        for (let rr = Math.floor((Math.min(y0, y1) - minY) / CELL); rr <= Math.floor((Math.max(y0, y1) - minY) / CELL); rr += 1) crossed[rr * cols + c] = 1;
      }
    }
  }
  for (let rr = 0; rr < rows; rr += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (!crossed[rr * cols + c]) grid[rr * cols + c] = exact(minX + (c + 0.5) * CELL, minY + (rr + 0.5) * CELL) ? 1 : -1;
    }
  }
  // (lonE7, latE7) → inside Singapore?
  return (x, y) => {
    if (x < minX || x > maxX || y < minY || y > maxY) return false;
    const g = grid[Math.floor((y - minY) / CELL) * cols + Math.floor((x - minX) / CELL)];
    return g === 0 ? exact(x, y) : g === 1;
  };
}

// ---------- The index, once per process ----------

let loading = null;
let release = null;

/** The parsed extract: { nodes, ways, relations, timestamp, inSG(lonE7, latE7) }, kept while in use. */
export function getOsmFile() {
  if (!loading) {
    loading = (async () => {
      await refreshFile();
      const t0 = Date.now();
      const index = decode(await fsp.readFile(PBF_FILE));
      index.inSG = boundaryTest(index);
      console.log(`[osmfile] read ${index.nodes.ids.length} nodes, ${index.ways.ids.length} ways, ${index.relations.ids.length} relations`
        + ` in ${((Date.now() - t0) / 1000).toFixed(1)} s (data of ${index.timestamp?.slice(0, 10) ?? 'unknown date'})`);
      return index;
    })();
    loading.catch(() => { loading = null; });
  }
  clearTimeout(release);
  release = setTimeout(() => { loading = null; }, KEEP_MS);
  release.unref?.();
  return loading;
}

// ---------- Elements in Overpass's shape ----------

const nodeEl = (ix, i, tags) => ({ type: 'node', id: ix.nodes.ids[i], lat: ix.nodes.lat[i] / E7, lon: ix.nodes.lon[i] / E7, tags });
const pointsOf = (ix, at) => {
  const out = [];
  for (const i of at) if (i >= 0) out.push({ lat: ix.nodes.lat[i] / E7, lon: ix.nodes.lon[i] / E7 });
  return out;
};

// Node positions spanned by a way or relation (relations: member nodes and member ways' nodes).
function positionsOf(ix, type, k) {
  if (type === 'way') return ix.ways.refs[k];
  const m = ix.relations.members[k];
  const out = [];
  for (let i = 0; i < m.ids.length; i += 1) {
    if (m.types[i] === 0) out.push(find(ix.nodes.ids, m.ids[i]));
    else if (m.types[i] === 1) { const w = find(ix.ways.ids, m.ids[i]); if (w >= 0) out.push(...ix.ways.refs[w]); }
  }
  return out;
}

/** Overpass's "center": the middle of the bounding box. */
function centerOf(ix, at) {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const i of at) {
    if (i < 0) continue;
    const x = ix.nodes.lon[i];
    const y = ix.nodes.lat[i];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x0 === Infinity ? null : { lat: (y0 + y1) / 2 / E7, lon: (x0 + x1) / 2 / E7 };
}

// "(area.sg)": a node inside, a way or relation with at least one node inside.
const anyInSG = (ix, at) => { for (const i of at) if (i >= 0 && ix.inSG(ix.nodes.lon[i], ix.nodes.lat[i])) return true; return false; };

/**
 * Every element in Singapore whose tags pass `test`, kinds limited to `kinds` ('n', 'w', 'r'), as
 * Overpass prints it with `out` ('center' or 'geom'), in Overpass's order (nodes, ways, relations).
 */
function select(ix, kinds, test, out) {
  const els = [];
  if (kinds.includes('n')) {
    const { idx, tags } = ix.nodes.tagged;
    for (let k = 0; k < idx.length; k += 1) {
      const i = idx[k];
      if (i >= 0 && test(tags[k], 'node') && ix.inSG(ix.nodes.lon[i], ix.nodes.lat[i])) els.push(nodeEl(ix, i, tags[k]));
    }
  }
  if (kinds.includes('w')) {
    for (let k = 0; k < ix.ways.ids.length; k += 1) {
      const tags = ix.ways.tags[k];
      if (!tags || !test(tags, 'way') || !anyInSG(ix, ix.ways.refs[k])) continue;
      const e = { type: 'way', id: ix.ways.ids[k] };
      if (out === 'center') e.center = centerOf(ix, ix.ways.refs[k]); else e.geometry = pointsOf(ix, ix.ways.refs[k]);
      e.tags = tags;
      els.push(e);
    }
  }
  if (kinds.includes('r')) {
    for (let k = 0; k < ix.relations.ids.length; k += 1) {
      const tags = ix.relations.tags[k];
      if (!tags || !test(tags, 'relation')) continue;
      const at = positionsOf(ix, 'relation', k);
      if (!anyInSG(ix, at)) continue;
      const e = { type: 'relation', id: ix.relations.ids[k] };
      if (out === 'center') {
        e.center = centerOf(ix, at);
      } else {
        const m = ix.relations.members[k];
        e.members = Array.from(m.ids, (ref, i) => {
          const type = ['node', 'way', 'relation'][m.types[i]];
          const member = { type, ref, role: m.roles[i] };
          if (type === 'way') { const w = find(ix.ways.ids, ref); if (w >= 0) member.geometry = pointsOf(ix, ix.ways.refs[w]); }
          if (type === 'node') { const n = find(ix.nodes.ids, ref); if (n >= 0) Object.assign(member, { lat: ix.nodes.lat[n] / E7, lon: ix.nodes.lon[n] / E7 }); }
          return member;
        });
      }
      e.tags = tags;
      els.push(e);
    }
  }
  return els;
}

// ---------- The queries ----------
// Each mirrors an Overpass QL query kept beside its caller (named in brackets); keep the two in step.

// [osm.js COVERED_QUERY] Pedestrian ways under a roof, pedestrian underpasses, indoor corridors.
const WALKABLE = /^(footway|path|pedestrian|steps|corridor|cycleway|living_street|service|track)$/;
const ON_FOOT = /^(footway|path|pedestrian|steps|corridor)$/;
const covered = (t) => t.highway === 'corridor'
  || (WALKABLE.test(t.highway || '') && /^(yes|arcade|colonnade|roof|partial)$/.test(t.covered || ''))
  || (ON_FOOT.test(t.highway || '') && /^(yes|building_passage)$/.test(t.tunnel || ''));

// [osm.js RESIDENTIAL_QUERY] Named homes and estates.
const residential = (t) => t.name != null
  && (/^(apartments|residential|condominium|house|yes)$/.test(t.building || '') || t.landuse === 'residential' || t.residential != null);

// [inputs.js FOOD_QUERY] Places to eat or drink with opening hours.
const food = (t) => /^(restaurant|fast_food|cafe|food_court|bar|pub|ice_cream|biergarten)$/.test(t.amenity || '') && t.opening_hours != null;

// [walknet.js walkQuery] Ways on foot: pedestrian ways and roads with pavements, unless closed to people walking.
const WALK_HIGHWAYS = /^(footway|path|pedestrian|steps|corridor|cycleway|living_street|bridleway|track|platform|service|residential|unclassified|road|tertiary|tertiary_link|secondary|secondary_link|primary|primary_link|trunk|trunk_link)$/;
const walk = (t) => WALK_HIGHWAYS.test(t.highway || '') && t.foot !== 'no'
  && !(t.access === 'no' && !/^(yes|designated|permissive)$/.test(t.foot || ''));

// [amenities.js POI_QUERY] Clinics, doctors, polyclinics, supermarkets, markets, schools.
const poi = (t) => /^(clinic|doctors)$/.test(t.amenity || '') || /^(clinic|doctor)$/.test(t.healthcare || '')
  || /Polyclinic/i.test(t.name || '') || t.shop === 'supermarket' || t.amenity === 'marketplace' || t.amenity === 'school';

// [amenities.js GREEN_QUERY] Parks and nature reserves (ways and relations), and park connector paths (ways).
const PARK = /^(park|nature_reserve)$/;
const CONNECTOR = /Park Connector|PCN|Rail Corridor|Round Island Route/i;
const green = (t, type) => PARK.test(t.leisure || '') || (type === 'way' && t.highway != null && CONNECTOR.test(t.name || ''));

// [amenities.js ADDRESS_QUERY] Every address, as a bare point: { type: 'a', id, tags: { pc, h, s }, geometry }.
const address = (t) => t['addr:postcode'] != null || (t['addr:housenumber'] != null && t['addr:street'] != null);
const asPoint = (e) => {
  const c = e.center || { lat: e.lat, lon: e.lon };
  return {
    type: 'a',
    id: e.id,
    tags: { pc: e.tags['addr:postcode'] || '', h: e.tags['addr:housenumber'] || '', s: e.tags['addr:street'] || '' },
    geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
  };
};

const QUERIES = {
  covered: (ix) => select(ix, 'w', covered, 'geom'),
  residential: (ix) => select(ix, 'nwr', residential, 'center'),
  food: (ix) => select(ix, 'nwr', food, 'center'),
  walk: (ix) => select(ix, 'w', walk, 'geom'),
  poi: (ix) => select(ix, 'nwr', poi, 'center'),
  green: (ix) => select(ix, 'wr', green, 'geom'),
  address: (ix) => select(ix, 'nwr', address, 'center').filter((e) => e.center || e.lat != null).map(asPoint),
};

/** Elements for a named query (covered, residential, food, walk, poi, green, address), from the extract. */
export async function osmQuery(name) {
  if (!QUERIES[name]) throw new Error(`unknown OpenStreetMap query ${name}`);
  const els = QUERIES[name](await getOsmFile());
  if (!els.length) throw new Error(`no ${name} elements in the extract`);
  return els;
}

/**
 * Singapore postcodes on OpenStreetMap: Map of 6-digit addr:postcode → [lon, lat]. Where several
 * features carry one postcode, the first building among them stands for it (a block and its
 * entrances), or else the mean of them all.
 */
export async function postcodeIndex() {
  const ix = await getOsmFile();
  const byCode = new Map();
  for (const e of select(ix, 'nwr', (t) => t['addr:postcode'] != null, 'center')) {
    // "Singapore 123456" as well as "123456"; five digits are a six-digit code with its leading 0 dropped.
    const code = /^\s*(?:singapore\s*)?(\d{5,6})\s*$/i.exec(e.tags['addr:postcode'])?.[1]?.padStart(6, '0');
    const c = e.center || { lat: e.lat, lon: e.lon };
    if (!code || !c) continue;
    if (!byCode.has(code)) byCode.set(code, { building: null, sx: 0, sy: 0, n: 0 });
    const s = byCode.get(code);
    if (!s.building && e.tags.building && e.tags.building !== 'no') s.building = [c.lon, c.lat];
    s.sx += c.lon; s.sy += c.lat; s.n += 1;
  }
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  return new Map([...byCode].map(([code, s]) => [code, s.building || [r6(s.sx / s.n), r6(s.sy / s.n)]]));
}
