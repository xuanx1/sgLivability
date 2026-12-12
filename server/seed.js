// Starter data: a committed copy (data/seed) of every downloaded input the model needs, so a reading
// never depends on all of its sources answering at once. Readers use the working cache (data/cache)
// first and fall back to the seed when there is none; a stale input is then refreshed as usual, and
// if its source is down the seed copy stands in instead of the metric dropping out.
//
// The recorder refreshes the seed from the cache after a good run (refreshSeed), at most weekly per
// file, so the committed copy stays recent without churning the repository.

import fs from 'node:fs/promises';
import path from 'node:path';

const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
export const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const SEED_DIR = path.join(DATA_DIR, 'seed');
const SEED_EVERY = 7 * 24 * 60 * 60 * 1000;

async function readJSONFile(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
}

/** A cached input by file name, or its seed copy if the cache has none. */
export async function readCacheOrSeed(name) {
  return (await readJSONFile(path.join(CACHE_DIR, name))) ?? readJSONFile(path.join(SEED_DIR, name));
}

// The model's current inputs. HDB resale months from 15 months before the record starts (a window
// and the same months a year earlier); URA rental quarters from the quarter before it.
const FIRST_MONTH = '2025-08';
const FIRST_QUARTER = '2026-Q3';
export function seedable(name) {
  if (['static.json', 'series.json', 'hours.json', 'osm-covered.json', 'osm-residential.json', 'carparks.json', 'hotels.json', 'hawker-centres.json', 'dormitories.json', 'gmaps-hours.json', 'gmaps-places.json', 'amenities.json'].includes(name)) return true;
  let m = /^hdb-resale-(\d{4}-\d{2})\.json$/.exec(name);
  if (m) return m[1] >= FIRST_MONTH;
  m = /^ura-rentals-(\d{4}-Q\d)\.json$/.exec(name);
  return Boolean(m && m[1] >= FIRST_QUARTER);
}

/**
 * Copy cached inputs into the seed when the seed has no copy or its copy is a week older. `keep`
 * decides which cached files belong in the seed (the model's current inputs, not every leftover).
 */
export async function refreshSeed(keep = seedable) {
  let names = [];
  try { names = await fs.readdir(CACHE_DIR); } catch { return []; }
  await fs.mkdir(SEED_DIR, { recursive: true });
  const copied = [];
  for (const name of names.filter((n) => n.endsWith('.json') && keep(n))) {
    const cached = await readJSONFile(path.join(CACHE_DIR, name));
    if (!cached?.builtAt) continue;
    const seeded = await readJSONFile(path.join(SEED_DIR, name));
    const age = seeded?.builtAt ? new Date(cached.builtAt) - new Date(seeded.builtAt) : Infinity;
    // A copy in an older shape is replaced at once, not after a week.
    const reshaped = seeded && (seeded.version !== cached.version || Object.keys(seeded).sort().join() !== Object.keys(cached).sort().join());
    if (age >= SEED_EVERY || age === Infinity || reshaped) {
      await fs.writeFile(path.join(SEED_DIR, name), JSON.stringify(cached));
      copied.push(name);
    }
  }
  return copied;
}
