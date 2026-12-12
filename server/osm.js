// OpenStreetMap layers, read from the local Singapore extract (osmfile.js), or through the public
// Overpass API (no key) when the extract cannot be had. Each layer is cached to disk and refreshed
// weekly; when both fail, the cached or seed copy stands in.
//   covered    footways and other paths under a roof (covered walkways, linkways, arcades) and
//              pedestrian underpasses: shelter from rain and sun
//   residential  named residential buildings and estates, to place URA's private rental projects

import fs from 'node:fs/promises';
import path from 'node:path';
import { CACHE_DIR, readCacheOrSeed } from './seed.js';
import { osmQuery } from './osmfile.js';

// Public Overpass servers, tried in turn, only when the extract is unavailable. The volunteer-run
// main server (overpass-api.de) comes last: it bans heavy users, so the mirrors carry the load.
export const OVERPASS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];
const SG = 'area["ISO3166-1"="SG"][admin_level=2]->.sg;';
const LAYER_TTL = 7 * 24 * 60 * 60 * 1000;

/** Elements for an Overpass QL query, from the first server that answers with any. */
export async function overpass(query) {
  const errors = [];
  // Every server, twice: they turn away load in bursts.
  for (const url of [...OVERPASS, ...OVERPASS]) {
    if (errors.length === OVERPASS.length) await new Promise((r) => setTimeout(r, 30000));
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'livability-index/1.0' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(300000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const elements = (await res.json()).elements || [];
      if (elements.length) return elements;
      throw new Error('no elements');
    } catch (err) {
      errors.push(`${new URL(url).host}: ${err.message}`);
    }
  }
  throw new Error(`Overpass unavailable (${errors.join('; ')})`);
}

/**
 * Elements for a query named in osmfile.js, read from the local extract; its Overpass QL twin is
 * sent to the Overpass servers only when the extract cannot be downloaded or read.
 */
export async function osmElements(name, query) {
  try {
    return await osmQuery(name);
  } catch (err) {
    console.warn(`[osm] ${name}: extract unavailable (${err.message}); asking Overpass`);
    return overpass(query);
  }
}

// Kept in step with the selectors of the same name in osmfile.js.
// Pedestrian ways only: covered roads and road tunnels are for vehicles.
const WALKABLE = '^(footway|path|pedestrian|steps|corridor|cycleway|living_street|service|track)$';
const COVERED_QUERY = `[out:json][timeout:240];${SG}(`
  + `way["highway"~"${WALKABLE}"]["covered"~"^(yes|arcade|colonnade|roof|partial)$"](area.sg);`
  + `way["highway"~"^(footway|path|pedestrian|steps|corridor)$"]["tunnel"~"^(yes|building_passage)$"](area.sg);`
  + `way["highway"="corridor"](area.sg);`
  + ');out geom;';

const RESIDENTIAL_QUERY = `[out:json][timeout:240];${SG}(`
  + 'nwr["name"]["building"~"^(apartments|residential|condominium|house|yes)$"](area.sg);'
  + 'nwr["name"]["landuse"="residential"](area.sg);'
  + 'nwr["name"]["residential"](area.sg);'
  + ');out center tags;';

const round = (x) => Math.round(x * 1e6) / 1e6;

const LAYERS = {
  covered: {
    query: COVERED_QUERY,
    // Polylines as [lon, lat] pairs.
    shape: (els) => ({ ways: els.filter((e) => e.geometry?.length > 1).map((e) => e.geometry.map((p) => [round(p.lon), round(p.lat)])) }),
    count: (v) => v.ways.length,
  },
  residential: {
    query: RESIDENTIAL_QUERY,
    // [name, lon, lat, postcode or null]
    shape: (els) => ({
      places: els.map((e) => {
        const c = e.center || (e.lat != null ? { lat: e.lat, lon: e.lon } : null);
        return c && e.tags?.name ? [e.tags.name, round(c.lon), round(c.lat), e.tags['addr:postcode'] || null] : null;
      }).filter(Boolean),
    }),
    count: (v) => v.places.length,
  },
};

const pending = new Map();
/** A cached OpenStreetMap layer by name, refreshed weekly. */
export function getOsmLayer(name) {
  if (!pending.has(name)) {
    const layer = LAYERS[name];
    const file = `osm-${name}.json`;
    pending.set(name, (async () => {
      const cached = await readCacheOrSeed(file);
      if (cached && Date.now() - new Date(cached.builtAt).getTime() < LAYER_TTL) return cached;
      try {
        const built = { builtAt: new Date().toISOString(), ...layer.shape(await osmElements(name, layer.query)) };
        await fs.mkdir(CACHE_DIR, { recursive: true });
        await fs.writeFile(path.join(CACHE_DIR, file), JSON.stringify(built));
        console.log(`[osm] ${name}: ${layer.count(built)} features`);
        return built;
      } catch (err) {
        console.warn(`[osm] ${name} refresh failed: ${err.message}`);
        if (cached) return cached;
        throw err;
      }
    })().then((v) => { setTimeout(() => pending.delete(name), 60 * 60 * 1000).unref?.(); return v; }, (err) => { pending.delete(name); throw err; }));
  }
  return pending.get(name);
}
