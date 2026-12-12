// Re-score the whole record with the current model.
//
//   node scripts/rescore.js
//
// Every day from RECORD_START to the last day held is read again at its own moment (the snapshot's
// readAt, or 13:00 SGT for a day not yet held) from the historical feeds, with each input as it was
// published that day, and scored on the current model. Live days keep their source and reading time;
// missing days are added as 'reconstructed'. A day that cannot be read keeps its previous snapshot.
//
// Run it after a model change. In GitHub Actions: "Run workflow" on "Record the index" with "Re-score the record" ticked.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fetchAllFeeds } from '../server/feeds.js';
import { DATA_DIR, getStatic } from '../server/static-data.js';
import { getInputs } from '../server/inputs.js';
import { computeAreas, computeCity } from '../server/compute.js';
import { toSnapshot } from '../server/store.js';
import { RECORD_START } from '../server/recorder.js';
import { sgtDate } from '../shared/model.js';

const FILE = path.join(DATA_DIR, 'snapshots.json');
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const old = JSON.parse(await fs.readFile(FILE, 'utf8').catch(() => '[]'));
  const byDate = new Map(old.map((s) => [s.date, s]));
  const last = old.length ? old[old.length - 1].date : sgtDate();
  const stat = await getStatic();
  const out = [];
  let failed = 0;

  for (let d = new Date(`${RECORD_START}T00:00:00Z`); d.toISOString().slice(0, 10) <= last; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    const prev = byDate.get(date);
    const readAt = prev?.readAt ?? `${date}T13:00:00+08:00`;
    const when = new Date(readAt);
    let snap = null;
    for (let attempt = 1; attempt <= 3 && !snap; attempt += 1) {
      try {
        const feeds = await fetchAllFeeds(readAt.slice(0, 19));
        const inputs = await getInputs(stat, when);
        const city = computeCity(feeds, stat, inputs, when);
        if (city.overall == null) throw new Error('no usable reading');
        snap = toSnapshot(date, city, prev?.source ?? 'reconstructed', readAt, computeAreas(feeds, stat, inputs, when));
        console.log(`[rescore] ${date}: ${city.overall.toFixed(1)} (${city.coverage}% coverage)${prev ? `, was ${prev.overall?.toFixed?.(1)}` : ', added'}`);
      } catch (err) {
        console.warn(`[rescore] ${date}, attempt ${attempt}: ${err.message}`);
        await pause(15000);
      }
    }
    if (snap) out.push(snap);
    else if (prev) { out.push(prev); failed += 1; }
    await pause(2500); // keep well under the keyless rate limit
  }
  // Days held before RECORD_START are dropped; days after the last one are left to the recorder.
  await fs.writeFile(`${FILE}.tmp`, JSON.stringify(out, null, 1));
  await fs.rename(`${FILE}.tmp`, FILE);
  console.log(`[rescore] ${out.length} days written${failed ? `, ${failed} kept unchanged after failing` : ''}.`);
}

main().catch((err) => {
  console.error(`[rescore] failed: ${err.message}`);
  process.exit(1);
});
