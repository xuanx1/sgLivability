#!/usr/bin/env node
// Opening hours of Singapore's food places from Google Maps, keyless and signed out.
//
// Google Maps' web app searches with GET https://www.google.com/search?tbm=map&...&pb=... and the
// reply carries, for most places, the whole week's opening hours. This replays that request (the
// captured template is scripts/gmaps-template.txt) on a 600-metre grid over the island, one page of
// 100 results per point and query, and keeps every food place it sees with its weekly hours.
//
//   node scripts/gmaps-hours.js              sweep: every request never made, then any older than
//                                            90 days, oldest first; then aggregate
//   node scripts/gmaps-hours.js --budget 8   the pipeline's share: the 8 most overdue requests only,
//                                            stopping at the first refusal; then aggregate
//   node scripts/gmaps-hours.js --aggregate  only rebuild the aggregate from what is held
//
// Nothing is ever swept twice from scratch. Every place is kept in data/cache/gmaps-places.json with
// the day it was last seen, and every request (query × grid point) with the day it was last made;
// the starter data carries a copy (data/seed), so a fresh checkout or a lost cache resumes rather
// than starts again, and each run merges the cache and the starter copy, freshest first. A place is
// dropped only once every request has been made again since it was last seen (a full cycle without
// it: closed or gone). Writes data/cache/gmaps-hours.json too (open counts by quarter hour of the
// week, city-wide and by planning area). A place OpenStreetMap already gives hours for (same name,
// within 120 metres) is left to OpenStreetMap, so no place is counted twice.
//
// Polite by design: one request every 15-25 seconds; a refused request is retried once after five
// minutes; after two points refused in a row it rests an hour; it stops at once on any CAPTCHA or
// "unusual traffic" page and never tries to get past one. Reading Google Maps this way is against
// Google's terms, and the request format is undocumented: if it changes, the parser fails loudly.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CACHE_DIR, SEED_DIR, readCacheOrSeed } from '../server/seed.js';
import { locate, polygonsContain } from '../server/geo.js';
import { osmElements } from '../server/osm.js';
import { FOOD_QUERY } from '../server/inputs.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLACES_FILE = path.join(CACHE_DIR, 'gmaps-places.json');
const HOURS_FILE = path.join(CACHE_DIR, 'gmaps-hours.json');
const QUERIES = ['restaurants', 'hawker stall', 'cafe', 'coffee shop', 'food court', 'fast food', 'bakery', 'bar'];
const GRID_M = 600;
const PAGE = 100;
const GAP_MS = [15000, 25000];
const REFRESH_DAYS = 90;
const today = () => new Date().toISOString().slice(0, 10);
const SLOTS = 96;
const SKIP_AREAS = /WATER CATCHMENT|NORTH-EASTERN ISLANDS|WESTERN ISLANDS/;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FOOD = /restaurant|food|hawker|caf[eé]|coffee|bakery|bake|eatery|\bbar\b|pub|dessert|\btea\b|noodle|kopi|bistro|deli|takeaway|juice|ice cream|diner|grill|canteen|kitchen|buffet|brunch|snack|bubble|sushi|ramen|pizza|burger|steak|seafood|barbecue|dim sum|porridge|bak kut teh|satay|chicken rice|vegetarian|halal|bistro|patisserie|confection|chocolate|wine|beer|cocktail|lounge/i;
const NOT_OPEN = /permanently closed|temporarily closed/i;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const readJSON = async (f) => { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return null; } };
const writeJSON = async (f, v) => { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, JSON.stringify(v)); };

// ---------- Requests ----------
const TEMPLATE = (await fs.readFile(path.join(HERE, 'gmaps-template.txt'), 'utf8')).trim();
if (!TEMPLATE.includes('!1d3988.736474939739!2d103.8563!3d1.3343')) throw new Error('gmaps-template.txt: centre not found');
const urlFor = (lon, lat, q) => TEMPLATE
  .replace('!1d3988.736474939739!2d103.8563!3d1.3343', `!1d3988.736474939739!2d${lon.toFixed(5)}!3d${lat.toFixed(5)}`)
  .replace(/!7i20/, `!7i${PAGE}`)
  .replace(/!8i\d+/, '!8i0')
  .replace(/q=restaurants/, `q=${encodeURIComponent(q)}`);

class Blocked extends Error {}

async function search(lon, lat, q) {
  const res = await fetch(urlFor(lon, lat, q), {
    headers: { 'user-agent': UA, 'accept-language': 'en-SG,en;q=0.9' }, signal: AbortSignal.timeout(60000),
  });
  const text = await res.text();
  if (/\/sorry\//.test(res.url) || /unusual traffic|captcha/i.test(text.slice(0, 5000))) throw new Blocked(`blocked at ${res.url}`);
  if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
  const d = JSON.parse(text.replace(/^\)\]\}'\n?/, ''));
  if (!Array.isArray(d)) throw new Error('reply is not the expected array');
  return (d[64] || []).map((x) => x?.[1]).filter(Boolean);
}

/** A place's week as [[day (0 = Monday), open minute, close minute]], or null without a table. */
function weekOf(p) {
  const rows = p[203]?.[0];
  if (!Array.isArray(rows) || rows.length < 7) return null;
  const out = [];
  for (const row of rows) {
    const day = Number(row?.[1]) - 1; // 1 = Monday ... 7 = Sunday
    if (!(day >= 0 && day <= 6) || !Array.isArray(row[3])) return null;
    for (const span of row[3]) {
      const text = String(span?.[0] || '');
      if (/^closed$/i.test(text)) continue;
      if (/24 hours/i.test(text)) { out.push([day, 0, 1440]); continue; }
      const t = span?.[1];
      if (!Array.isArray(t) || !Array.isArray(t[0]) || !Array.isArray(t[1])) continue;
      const open = (t[0][0] ?? 0) * 60 + (t[0][1] ?? 0);
      let close = (t[1][0] ?? 0) * 60 + (t[1][1] ?? 0);
      if (close <= open) close += 1440; // past midnight
      out.push([day, open, close]);
    }
  }
  return out;
}

function placeOf(p) {
  const lat = p[9]?.[2];
  const lon = p[9]?.[3];
  const id = typeof p[10] === 'string' ? p[10] : null;
  const name = typeof p[11] === 'string' ? p[11] : null;
  if (!id || !name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const categories = Array.isArray(p[13]) ? p[13].filter((c) => typeof c === 'string') : [];
  const type = typeof p[88]?.[1] === 'string' ? p[88][1] : '';
  if (!categories.some((c) => FOOD.test(c)) && !/RESTAURANT|CAFE|FOOD|BAKERY|BAR\b/.test(type)) return null;
  const status = p[203]?.[1]?.[4]?.[0] ?? null;
  if (status && NOT_OPEN.test(status)) return null;
  return { id, name, lon: Math.round(lon * 1e6) / 1e6, lat: Math.round(lat * 1e6) / 1e6, c: categories.slice(0, 2), w: weekOf(p) };
}

// ---------- The grid ----------
function gridOf(areas) {
  const keep = areas.filter((a) => !SKIP_AREAS.test(a.name));
  let [w, s, e, n] = [180, 90, -180, -90];
  for (const a of keep) { w = Math.min(w, a.bbox[0]); s = Math.min(s, a.bbox[1]); e = Math.max(e, a.bbox[2]); n = Math.max(n, a.bbox[3]); }
  const dLat = GRID_M / 110574;
  const dLon = GRID_M / (111320 * Math.cos((1.35 * Math.PI) / 180));
  const pts = [];
  for (let lat = s + dLat / 2; lat < n; lat += dLat) {
    for (let lon = w + dLon / 2; lon < e; lon += dLon) {
      if (keep.some((a) => polygonsContain(a, lon, lat))) pts.push([lon, lat]);
    }
  }
  // Spread the order over the island, so a sweep stopped part-way covers everywhere a little.
  const order = pts.map((_, i) => i).sort((a, b) => ((a * 7919) % pts.length) - ((b * 7919) % pts.length));
  return order.map((i) => pts[i]);
}

// ---------- Aggregate ----------
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
const sameName = (a, b) => { const x = norm(a); const y = norm(b); return x && y && (x.includes(y) || y.includes(x)); };
const metres = (a, b) => Math.hypot((a[0] - b[0]) * 111320 * Math.cos((1.35 * Math.PI) / 180), (a[1] - b[1]) * 110574);

async function aggregate(held, areas) {
  // OpenStreetMap's own places with hours: those keep their OpenStreetMap hours.
  let osm = [];
  try {
    osm = (await osmElements('food', FOOD_QUERY)).map((p) => ({ name: p.tags?.name, at: [p.lon ?? p.center?.lon, p.lat ?? p.center?.lat] })).filter((p) => p.name && p.at[0] != null);
  } catch (err) {
    console.warn(`[gmaps] OpenStreetMap places unavailable (${err.message}); duplicates with it are not removed`);
  }
  const cell = 0.002;
  const grid = new Map();
  for (const o of osm) {
    const k = `${Math.floor(o.at[0] / cell)}:${Math.floor(o.at[1] / cell)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(o);
  }
  const inOsm = (p) => {
    const cx = Math.floor(p.lon / cell);
    const cy = Math.floor(p.lat / cell);
    for (let i = -1; i <= 1; i += 1) for (let j = -1; j <= 1; j += 1) {
      for (const o of grid.get(`${cx + i}:${cy + j}`) || []) if (metres(o.at, [p.lon, p.lat]) <= 120 && sameName(o.name, p.name)) return true;
    }
    return false;
  };
  const sum = () => ({ n: 0, open: new Array(7 * SLOTS).fill(0) });
  const city = sum();
  const byArea = {};
  let withHours = 0;
  let duplicates = 0;
  let gone = 0;
  // The oldest request: once it is newer than a place's last sighting, every request has been made
  // again without the place turning up.
  const keys = jobKeys(held);
  const oldest = keys.every((k) => held.checked[k]) ? keys.reduce((m, k) => (held.checked[k] < m ? held.checked[k] : m), '9999') : null;
  for (const p of Object.values(held.places)) {
    if (oldest && p.s && p.s < oldest) { gone += 1; continue; }
    if (!p.w) continue;
    withHours += 1;
    if (inOsm(p)) { duplicates += 1; continue; }
    const week = new Uint8Array(7 * SLOTS);
    for (const [day, open, close] of p.w) {
      for (let k = 0; k < 7 * SLOTS; k += 1) {
        const m = (k % SLOTS) * 15 + 7.5;
        const d = Math.floor(k / SLOTS);
        // Open if the slot's middle falls in the span, counting spans that run past midnight.
        if ((d === day && m >= open && m < close) || (d === (day + 1) % 7 && m + 1440 >= open && m + 1440 < close)) week[k] = 1;
      }
    }
    const targets = [city];
    const ai = locate(areas, p.lon, p.lat);
    if (ai >= 0) targets.push(byArea[areas[ai].name] ||= sum());
    for (const t of targets) { t.n += 1; for (let k = 0; k < week.length; k += 1) t.open[k] += week[k]; }
  }
  const now = new Date().toISOString();
  const out = {
    builtAt: now, // the starter-data copier keys on builtAt
    updatedAt: now,
    sweep: { points: held.points, done: Object.keys(held.checked).length, total: held.total, startedAt: held.startedAt, oldestRequest: oldest },
    places: Object.keys(held.places).length,
    withHours,
    leftToOsm: duplicates,
    notSeenInACycle: gone,
    city,
    areas: byArea,
  };
  await writeJSON(HOURS_FILE, out);
  console.log(`[gmaps] aggregate: ${Object.keys(held.places).length} food places, ${withHours} with weekly hours, ${duplicates} left to OpenStreetMap; ${gone} not seen in a full cycle; ${Object.keys(held.checked).length}/${held.total} requests made`);
}

// ---------- What is held ----------
// { startedAt, points, total, checked: { 'query|point': day last made }, places: { id: place } },
// each place with s, the day it was last seen. Older copies kept a list of requests done instead.
function upgrade(h) {
  if (!h) return null;
  const day = (h.startedAt || new Date().toISOString()).slice(0, 10);
  h.checked ||= {};
  for (const k of h.done || []) h.checked[k] ||= day;
  delete h.done;
  for (const p of Object.values(h.places || {})) p.s ||= day;
  return h;
}
function merge(a, b) {
  if (!a || !b) return a || b;
  const out = { ...a, checked: { ...a.checked }, places: { ...a.places } };
  for (const [k, d] of Object.entries(b.checked)) if (!(out.checked[k] >= d)) out.checked[k] = d;
  for (const [id, p] of Object.entries(b.places)) {
    const q = out.places[id];
    if (!q || p.s > q.s) out.places[id] = { ...p, w: p.w || q?.w || null };
  }
  if (b.startedAt < out.startedAt) out.startedAt = b.startedAt;
  return out;
}
const jobKeys = (h) => QUERIES.flatMap((q) => Array.from({ length: h.points }, (_, i) => `${q}|${i}`));
const save = (h) => writeJSON(PLACES_FILE, { ...h, builtAt: new Date().toISOString() }); // the starter-data copier keys on builtAt

// ---------- Main ----------
const stat = await readCacheOrSeed('static.json');
if (!stat?.areas?.length) throw new Error('static.json not available: run the site build first');
const areas = stat.areas;
const points = gridOf(areas);
let held = merge(upgrade(await readJSON(PLACES_FILE)), upgrade(await readJSON(path.join(SEED_DIR, 'gmaps-places.json'))));
if (!held || held.points !== points.length) {
  if (held) console.warn(`[gmaps] the grid changed (${held.points} → ${points.length} points): requests start again, places are kept`);
  held = { startedAt: new Date().toISOString(), points: points.length, total: points.length * QUERIES.length, checked: {}, places: held?.places || {} };
}
if (process.argv.includes('--aggregate')) {
  await aggregate(held, areas);
  process.exit(0);
}

const budgetAt = process.argv.indexOf('--budget');
const budget = budgetAt > 0 ? Number(process.argv[budgetAt + 1]) || 8 : Infinity;
const due = new Date(Date.now() - REFRESH_DAYS * 864e5).toISOString().slice(0, 10);
// Never made first (in the grid's spread order), then the oldest; nothing made in the last 90 days.
let jobs = [];
for (const q of QUERIES) points.forEach((pt, i) => { const d = held.checked[`${q}|${i}`]; if (!d || d < due) jobs.push([q, i, pt, d || '']); });
jobs.sort((a, b) => (a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0));
console.log(`[gmaps] ${points.length} points × ${QUERIES.length} queries; ${jobs.length} requests due, ${Object.keys(held.places).length} places held`);
jobs = jobs.slice(0, budget);

let failures = 0;
let since = 0;
for (const [q, i, [lon, lat]] of jobs) {
  let results = null;
  for (let attempt = 0; attempt < (Number.isFinite(budget) ? 1 : 2) && !results; attempt += 1) {
    try {
      results = await search(lon, lat, q);
    } catch (err) {
      if (err instanceof Blocked) {
        await save(held);
        console.error(`[gmaps] stopped: Google asked for a CAPTCHA (${err.message}). Held so far is saved.`);
        await aggregate(held, areas);
        process.exit(Number.isFinite(budget) ? 0 : 2);
      }
      console.warn(`[gmaps] ${q} @ ${i}: ${err.message}${attempt || Number.isFinite(budget) ? '' : '; retrying in 5 minutes'}`);
      if (!attempt && !Number.isFinite(budget)) await pause(300000);
    }
  }
  if (results) {
    failures = 0;
    const day = today();
    for (const raw of results) {
      const p = placeOf(raw);
      if (!p) continue;
      p.s = day;
      if (!p.w && held.places[p.id]?.w) p.w = held.places[p.id].w; // keep a week Google did not show this time
      held.places[p.id] = p;
    }
    held.checked[`${q}|${i}`] = day;
  } else if (Number.isFinite(budget)) {
    break; // the pipeline does not wait: the next run tries again
  } else if ((failures += 1) >= 2) {
    await save(held);
    console.warn('[gmaps] two points refused in a row; resting an hour');
    await pause(3600000);
    failures = 0;
  }
  if ((since += 1) % 20 === 0) {
    await save(held);
    console.log(`[gmaps] ${Object.keys(held.checked).length}/${held.total} made, ${Object.keys(held.places).length} places`);
  }
  if (since % 200 === 0) await aggregate(held, areas);
  if (since < jobs.length) await pause(GAP_MS[0] + Math.random() * (GAP_MS[1] - GAP_MS[0]));
}
await save(held);
await aggregate(held, areas);
console.log(Number.isFinite(budget) ? `[gmaps] ${since} requests made` : '[gmaps] sweep complete');
