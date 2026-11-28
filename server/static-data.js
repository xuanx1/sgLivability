// Structural datasets: URA planning areas, LTA bus stops and rail stations, NEA hawker centres,
// HDB resale transactions. Downloaded from data.gov.sg, processed once, cached to disk.

import fs from 'node:fs/promises';
import path from 'node:path';
import { getJSON } from './feeds.js';
import {
  bboxOf, centroidOf, gridSample, haversine, locate, makeProjection, median, toPath, toPolygons,
} from './geo.js';

const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const STATIC_FILE = path.join(CACHE_DIR, 'static.json');
const RESALE_FILE = path.join(CACHE_DIR, 'resale.json');

const STATIC_TTL = 7 * 24 * 60 * 60 * 1000;
const RESALE_TTL = 12 * 60 * 60 * 1000;

export const DATASETS = {
  planningAreas: 'd_4765db0e87b9c86336792efe8a1f7a66', // URA Master Plan 2019 Planning Area Boundary (No Sea)
  hawkers: 'd_4a086da0a5553be1d89383cd90d07ecd', // NEA Hawker Centres (GeoJSON)
  mrtExits: 'd_b39d3a0871985372d7e1637193335da5', // LTA MRT Station Exit (GeoJSON)
  busStops: 'd_3f172c6feb3f4f92a2f47d93eed2908a', // LTA Bus Stop (GeoJSON)
  resale: 'd_8b84c4ee58e3cfc0ece0d773c8ca6abc', // HDB resale flat prices, Jan 2017 onwards
};

// Singapore total mid-year population (SingStat, June 2025). Override with POPULATION.
export const POPULATION = Number(process.env.POPULATION) || 6_110_000;

const WALK_M_PER_MIN = 80;
const DETOUR = 1.3;

async function readJSON(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
}
async function writeJSON(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value));
}

async function downloadDataset(id) {
  const poll = await getJSON(`https://api-open.data.gov.sg/v1/public/api/datasets/${id}/poll-download`, { timeout: 30000, retries: 4 });
  const url = poll?.data?.url;
  if (!url) throw new Error(`No download URL for dataset ${id}`);
  return getJSON(url, { timeout: 120000, retries: 2 });
}

async function buildStatic() {
  console.log('[static] downloading planning areas, bus stops, rail stations and hawker centres…');
  // One at a time with a pause: the download API rate-limits bursts.
  const pause = () => new Promise((r) => setTimeout(r, 2500));
  const pa = await downloadDataset(DATASETS.planningAreas); await pause();
  const bus = await downloadDataset(DATASETS.busStops); await pause();
  const mrt = await downloadDataset(DATASETS.mrtExits); await pause();
  const hawk = await downloadDataset(DATASETS.hawkers);

  const areas = pa.features.map((f) => {
    const polygons = toPolygons(f.geometry).map((poly) => poly.map((ring) => ring.map(([x, y]) => [x, y])));
    return { name: f.properties.PLN_AREA_N, region: f.properties.REGION_N, polygons, bbox: bboxOf(polygons) };
  });
  for (const a of areas) a.centroid = centroidOf(a.polygons);

  // Bus stops
  const busStops = bus.features
    .filter((f) => f.geometry?.type === 'Point')
    .map((f) => f.geometry.coordinates.slice(0, 2));

  // Rail stations: distinct station names, positioned at the mean of their exits.
  const byStation = new Map();
  for (const f of mrt.features) {
    if (f.geometry?.type !== 'Point') continue;
    const name = String(f.properties.STATION_NA || '').trim();
    if (!name) continue;
    const list = byStation.get(name) || [];
    list.push(f.geometry.coordinates);
    byStation.set(name, list);
  }
  const railStations = [...byStation.entries()].map(([name, pts]) => ({
    name,
    lon: pts.reduce((s, p) => s + p[0], 0) / pts.length,
    lat: pts.reduce((s, p) => s + p[1], 0) / pts.length,
  }));

  // Hawker centres that are open (existing, new, replacement or interim).
  const hawkers = hawk.features
    .filter((f) => /^(existing|interim)/i.test(String(f.properties.STATUS || '')))
    .map((f) => ({ name: f.properties.NAME, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));

  const walkToNearest = ([lon, lat]) => {
    let best = Infinity;
    for (const h of hawkers) {
      const d = haversine(lat, lon, h.lat, h.lon);
      if (d < best) best = d;
    }
    return (best * DETOUR) / WALK_M_PER_MIN;
  };

  const counts = areas.map(() => ({ bus: 0, rail: 0, hawker: 0, busPts: [] }));
  for (const p of busStops) {
    const i = locate(areas, p[0], p[1]);
    if (i >= 0) { counts[i].bus += 1; counts[i].busPts.push(p); }
  }
  for (const s of railStations) {
    const i = locate(areas, s.lon, s.lat);
    if (i >= 0) counts[i].rail += 1;
  }
  for (const h of hawkers) {
    const i = locate(areas, h.lon, h.lat);
    if (i >= 0) counts[i].hawker += 1;
  }

  const allWalks = busStops.map(walkToNearest);
  const proj = makeProjection(areas, 1000);

  const outAreas = areas.map((a, i) => {
    const pts = counts[i].busPts.length >= 3 ? counts[i].busPts : gridSample(a);
    return {
      name: a.name,
      region: a.region,
      bbox: a.bbox,
      centroid: a.centroid,
      polygons: a.polygons,
      d: toPath(a.polygons, proj.project),
      busStops: counts[i].bus,
      railStations: counts[i].rail,
      hawkerCentres: counts[i].hawker,
      walkMinutes: median(pts.map(walkToNearest)),
    };
  });

  return {
    builtAt: new Date().toISOString(),
    viewBox: `0 0 ${proj.width} ${proj.height}`,
    totals: {
      busStops: busStops.length,
      railStations: railStations.length,
      hawkerCentres: hawkers.length,
      walkMinutes: median(allWalks),
    },
    areas: outAreas,
  };
}

// ---------- HDB resale momentum ----------
const DATASTORE = 'https://data.gov.sg/api/action/datastore_search';

async function fetchMonth(month) {
  const prices = [];
  let offset = 0;
  for (;;) {
    const url = `${DATASTORE}?resource_id=${DATASETS.resale}&fields=month,town,resale_price&limit=5000&offset=${offset}`
      + `&filters=${encodeURIComponent(JSON.stringify({ month }))}`;
    const j = await getJSON(url, { timeout: 60000, retries: 3 });
    const recs = j?.result?.records || [];
    prices.push(...recs.map((r) => ({ town: r.town, price: Number(r.resale_price) })));
    if (recs.length < 5000) break;
    offset += 5000;
  }
  return prices;
}

function shiftMonth(month, by) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

const TOWN_TO_AREA = { 'KALLANG/WHAMPOA': 'KALLANG' };

async function buildResale() {
  console.log('[static] reading HDB resale transactions…');
  const latest = await getJSON(`${DATASTORE}?resource_id=${DATASETS.resale}&limit=1&sort=${encodeURIComponent('month desc')}`, { timeout: 30000, retries: 3 });
  let month = latest?.result?.records?.[0]?.month;
  if (!month) throw new Error('No resale month found');
  let now = await fetchMonth(month);
  // Early in a month the register is thin: fall back to the last complete month.
  if (now.length < 600) {
    month = shiftMonth(month, -1);
    now = await fetchMonth(month);
  }
  const before = await fetchMonth(shiftMonth(month, -12));
  const yoy = (a, b) => {
    const ma = median(a.map((r) => r.price));
    const mb = median(b.map((r) => r.price));
    return ma && mb ? ((ma - mb) / mb) * 100 : null;
  };
  const towns = {};
  const townNames = new Set(now.map((r) => r.town));
  for (const t of townNames) {
    const a = now.filter((r) => r.town === t);
    const b = before.filter((r) => r.town === t);
    if (a.length >= 15 && b.length >= 15) towns[TOWN_TO_AREA[t] || t] = { yoy: yoy(a, b), n: a.length };
  }
  return {
    builtAt: new Date().toISOString(),
    month,
    transactions: now.length,
    yoy: yoy(now, before),
    towns,
  };
}

// ---------- Loading with disk cache ----------
let staticPromise = null;
let resalePromise = null;

async function loadCached(file, ttl, build, label) {
  const existing = await readJSON(file);
  const fresh = existing && Date.now() - new Date(existing.builtAt).getTime() < ttl;
  if (fresh) return existing;
  try {
    const built = await build();
    await writeJSON(file, built);
    console.log(`[static] ${label} ready`);
    return built;
  } catch (err) {
    console.warn(`[static] ${label} refresh failed: ${err.message}`);
    if (existing) return existing; // stale is better than nothing
    throw err;
  }
}

export function getStatic() {
  if (!staticPromise) {
    staticPromise = loadCached(STATIC_FILE, STATIC_TTL, buildStatic, 'structural datasets')
      .catch((err) => { staticPromise = null; throw err; });
    // Let the cache expire naturally once a day.
    setTimeout(() => { staticPromise = null; }, 24 * 60 * 60 * 1000).unref?.();
  }
  return staticPromise;
}

export function getResale() {
  if (!resalePromise) {
    resalePromise = loadCached(RESALE_FILE, RESALE_TTL, buildResale, 'resale momentum')
      .catch((err) => { resalePromise = null; console.warn('[static] resale unavailable:', err.message); return null; });
    setTimeout(() => { resalePromise = null; }, 6 * 60 * 60 * 1000).unref?.();
  }
  return resalePromise;
}

export { DATA_DIR };
