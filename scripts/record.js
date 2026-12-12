// One run of the recorder — no server needed. Used by the scheduled GitHub Action.
//
//   node scripts/record.js [outDir]
//
// 1. rebuilds any missing days of the record, and back-fills area scores
// 2. takes a reading of every live feed
// 3. appends it to data/readings/YYYY-MM.jsonl, and stores the day's snapshot after 13:00 SGT
// 4. refreshes the committed starter data (data/seed) from this run's downloads, at most weekly
// 5. writes live.json, history.json, areas.json, base.json and base-areas.json into outDir (default
//    dist/data) for the static site. base.json and base-areas.json hold the slow-moving inputs (network
//    totals, walk times, housing and cost-of-living inputs, opening hours,
//    planning-area boundaries) the page needs to compute the live
//    city and area readings in the visitor's browser; live.json and areas.json are the fallbacks.
//
// Exits non-zero if no usable reading could be taken, so a broken run never replaces a good site.

import fs from 'node:fs/promises';
import path from 'node:path';
import { readSnapshots } from '../server/store.js';
import { refreshSeed } from '../server/seed.js';
import {
  areasView, backfillAreas, liveView, logReading, reconstruct, recordDay, takeReading,
} from '../server/recorder.js';

const outDir = path.resolve(process.argv[2] || 'dist/data');

async function main() {
  await reconstruct();
  await backfillAreas();

  const reading = await takeReading();
  if (reading.city.overall == null) throw new Error('No usable reading: every live feed failed.');

  const { added } = await recordDay(reading);
  const logged = await logReading(reading, 20 * 60_000);

  await fs.mkdir(outDir, { recursive: true });
  const write = (name, value) => fs.writeFile(path.join(outDir, name), JSON.stringify(value));
  await write('live.json', await liveView(reading, { stored: true, storeError: null }));
  await write('history.json', { snapshots: await readSnapshots() });
  await write('areas.json', areasView(reading));
  // Everything the browser needs besides the live feeds.
  const { population, people, housing, hours, carparkAreas, visitors, hawkers, dormitories } = reading.inputs;
  await write('base.json', {
    builtAt: new Date().toISOString(), totals: reading.stat.totals,
    inputs: { population, people, housing, carparkAreas, visitors, hawkers, dormitories, hours: hours ? { builtAt: hours.builtAt, places: hours.places, city: hours.city } : null },
  });
  await write('base-areas.json', { viewBox: reading.stat.viewBox, areas: reading.stat.areas, hours: hours?.areas ?? null });

  // Keep the committed starter copy of every downloaded input recent (at most weekly per file).
  const seeded = await refreshSeed();
  if (seeded.length) console.log(`Starter data refreshed: ${seeded.join(', ')}`);

  const c = reading.city;
  console.log(`Reading ${c.overall.toFixed(1)} at ${coveragePct(c)} coverage`
    + `${logged ? ', logged' : ''}${added ? ', stored as today\'s snapshot' : ''}. Site data → ${outDir}`);
}

const coveragePct = (c) => `${Math.round(c.coverage)}%`;

main().then(
  () => process.exit(0),
  (err) => {
    console.error('[record] failed:', err.message);
    process.exit(1);
  },
);
