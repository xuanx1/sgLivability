// Structural datasets: URA planning areas, LTA bus stops and rail stations, NEA hawker centres, and
// where residents live (server/homes.js) with their walks to each.
// Downloaded from data.gov.sg, processed once, cached to disk. Housing, population and the other
// published inputs live in server/inputs.js.

import fs from 'node:fs/promises';
import path from 'node:path';
import { getJSON } from './feeds.js';
import { SEED_DIR } from './seed.js';
import { buildHomes } from './homes.js';
import { getOsmLayer } from './osm.js';
import { placeDormitories } from './dormitories.js';
import { getWalkNetwork } from './walknet.js';
import { getAmenities, parkTargets } from './amenities.js';
import {
  bboxOf, centroidOf, locate, makeProjection, polygonsContain, toPath, toPolygons,
} from './geo.js';

const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const STATIC_FILE = path.join(CACHE_DIR, 'static.json');

const STATIC_TTL = 7 * 24 * 60 * 60 * 1000;

export const DATASETS = {
  planningAreas: 'd_4765db0e87b9c86336792efe8a1f7a66', // URA Master Plan 2019 Planning Area Boundary (No Sea)
  hawkers: 'd_4a086da0a5553be1d89383cd90d07ecd', // NEA Hawker Centres (GeoJSON)
  mrtExits: 'd_b39d3a0871985372d7e1637193335da5', // LTA MRT Station Exit (GeoJSON)
  busStops: 'd_3f172c6feb3f4f92a2f47d93eed2908a', // LTA Bus Stop (GeoJSON)
  subzones: 'd_8594ae9ff96d0c708bc2af633048edfb', // URA Master Plan 2019 Subzone Boundary (No Sea), as used by GHS 2025
  landUse: 'd_a8c3546b26712e35021f3a681d0353ae', // URA Master Plan 2025 Land Use Layer
  hdbBuildings: 'd_16b157c52ed637edd6ba1232e026258d', // HDB Existing Building (footprints)
  population: 'd_59f9cd511cc4ba054f4007f9c3bbe405', // GHS 2025 residents by planning area/subzone and dwelling type
};

// Bumped whenever the shape of the built structural data changes, so an older cache is rebuilt.
const STATIC_VERSION = 6;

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
  return getJSON(url, { timeout: 600000, retries: 2 });
}

async function datastoreAll(id) {
  const j = await getJSON(`https://data.gov.sg/api/action/datastore_search?resource_id=${id}&limit=5000`, { timeout: 60000, retries: 3 });
  const recs = j?.result?.records;
  if (!recs?.length) throw new Error(`No records for dataset ${id}`);
  return recs;
}

async function buildStatic() {
  console.log('[static] downloading planning areas, bus stops, rail stations and hawker centres…');
  // One at a time with a pause: the download API rate-limits bursts.
  const pause = () => new Promise((r) => setTimeout(r, 2500));
  const pa = await downloadDataset(DATASETS.planningAreas); await pause();
  const bus = await downloadDataset(DATASETS.busStops); await pause();
  const mrt = await downloadDataset(DATASETS.mrtExits); await pause();
  const hawk = await downloadDataset(DATASETS.hawkers); await pause();
  const subzonesGeo = await downloadDataset(DATASETS.subzones); await pause();
  const hdbGeo = await downloadDataset(DATASETS.hdbBuildings); await pause();
  const population = await datastoreAll(DATASETS.population); await pause();
  console.log('[static] downloading the Master Plan 2025 land-use layer (about 190 MB)…');
  const landUseGeo = await downloadDataset(DATASETS.landUse);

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
  const railExits = [];
  for (const f of mrt.features) {
    if (f.geometry?.type === 'Point') railExits.push(f.geometry.coordinates.slice(0, 2));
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

  const counts = areas.map(() => ({ bus: 0, rail: 0, hawker: 0 }));
  for (const p of busStops) {
    const i = locate(areas, p[0], p[1]);
    if (i >= 0) counts[i].bus += 1;
  }
  for (const s of railStations) {
    const i = locate(areas, s.lon, s.lat);
    if (i >= 0) counts[i].rail += 1;
  }
  for (const h of hawkers) {
    const i = locate(areas, h.lon, h.lat);
    if (i >= 0) counts[i].hawker += 1;
  }

  // Covered ways for the sheltered-walk measure; without them that measure drops out.
  const covered = await getOsmLayer('covered').catch((err) => { console.warn(`[static] covered ways unavailable: ${err.message}`); return null; });
  // The path network for routed walks; without it walks are straight lines times 1.3.
  const walkNet = await getWalkNetwork().catch((err) => { console.warn(`[static] walking network unavailable: ${err.message}`); return null; });
  // Everyday amenities: parks (built parks' edges and the Master Plan parks they confirm), clinics,
  // supermarkets and wet markets, primary schools.
  const am = await getAmenities().catch((err) => { console.warn(`[static] amenities unavailable: ${err.message}`); return null; });
  const amenities = am ? {
    park: [...am.parks.filter((p) => p[2] === 'p').map((p) => [p[0], p[1]]), ...parkTargets(landUseGeo, { confirmWith: am.parks })],
    clinic: am.clinics.map((c) => [c[0], c[1]]),
    grocery: am.groceries.map((g) => [g[0], g[1]]),
    school: am.schools.map((s) => [s[0], s[1]]),
  } : null;
  const homes = buildHomes({
    areas, subzonesGeo, landUseGeo, hdbGeo, population, busStops, railExits,
    hawkers: hawkers.map((h) => [h.lon, h.lat]),
    coveredWays: covered?.ways ?? null,
    walkNet,
    amenities,
  });
  console.log(`[static] residents placed on ${homes.stats.homes} homes (${homes.stats.parcels} residential parcels, ${homes.stats.hdbBlocks} HDB blocks)`);
  // Work-permit holders in dormitories, whom the household survey does not count.
  const dorms = await placeDormitories(areas, landUseGeo).catch((err) => { console.warn(`[static] dormitories unavailable: ${err.message}`); return null; });
  if (dorms) console.log(`[static] ${dorms.people} people in ${dorms.placed} of ${dorms.dorms} dormitories (${dorms.onParcels} on a land parcel)`);
  const proj = makeProjection(areas, 1000);

  const outAreas = areas.map((a, i) => {
    const h = homes.areas[a.name];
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
      // Walking access from the homes of the area's residents (null where no one lives).
      residents: h?.residents ?? 0,
      busAccess: h?.busAccess ?? null,
      railAccess: h?.railAccess ?? null,
      walkMinutes: h?.walkMinutes ?? null,
      shelter: h?.shelter ?? null,
      dormitoryPeople: dorms ? dorms.areas[a.name] ?? 0 : null,
      parkAccess: h?.parkAccess ?? null,
      clinicWalk: h?.clinicWalk ?? null,
      groceryWalk: h?.groceryWalk ?? null,
      schoolWalk: h?.schoolWalk ?? null,
      clinics: am ? am.clinics.filter((c) => polygonsContain(a, c[0], c[1])).length : null,
    };
  });

  return {
    builtAt: new Date().toISOString(),
    version: STATIC_VERSION,
    viewBox: `0 0 ${proj.width} ${proj.height}`,
    totals: {
      busStops: busStops.length,
      railStations: railStations.length,
      hawkerCentres: hawkers.length,
      residents: homes.city.residents,
      busAccess: homes.city.busAccess,
      railAccess: homes.city.railAccess,
      walkMinutes: homes.city.walkMinutes,
      shelter: homes.city.shelter,
      parkAccess: homes.city.parkAccess,
      clinicWalk: homes.city.clinicWalk,
      groceryWalk: homes.city.groceryWalk,
      schoolWalk: homes.city.schoolWalk,
      clinics: am ? am.clinics.length : null,
      amenitiesBuiltAt: am?.builtAt ?? null,
      coveredWaysBuiltAt: covered?.builtAt ?? null,
      dormitories: dorms ? { ...dorms, areas: undefined } : null,
    },
    homes: homes.stats,
    areas: outAreas,
  };
}

// ---------- Loading with disk cache ----------
let staticPromise = null;

async function loadCached(file, ttl, build, label) {
  // The working cache, else the committed starter copy, whichever is in the current shape.
  let existing = await readJSON(file);
  if (existing?.version !== STATIC_VERSION) existing = await readJSON(path.join(SEED_DIR, path.basename(file)));
  const current = existing?.version === STATIC_VERSION;
  const fresh = current && Date.now() - new Date(existing.builtAt).getTime() < ttl;
  if (fresh) return existing;
  try {
    const built = await build();
    await writeJSON(file, built);
    console.log(`[static] ${label} ready`);
    return built;
  } catch (err) {
    console.warn(`[static] ${label} refresh failed: ${err.message}`);
    if (current) return existing; // stale is better than nothing, but not an older shape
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

export { DATA_DIR };
