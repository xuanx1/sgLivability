// The Singapore Livability Index — API server (local / self-hosted mode).
//   GET /api/live     city-wide index at this minute (records it, and the day's 13:00 snapshot)
//   GET /api/history  the daily record
//   GET /api/areas    the index for each of the 55 URA planning areas, with SVG map paths
//
// For always-on recording without a server, see .github/workflows/record.yml.

import express from 'express';
import compression from 'compression';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getResale, getStatic } from './static-data.js';
import { readSnapshots } from './store.js';
import {
  areasView, backfillAreas, liveView, logReading, reconstruct, recordDay, takeReading,
} from './recorder.js';

const PORT = Number(process.env.PORT) || 8787;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const app = express();
app.use(compression());

/**
 * Stale-while-revalidate: answer from the last good value and refresh in the background, so no
 * request waits on a slow or rate-limited upstream. Only the very first call, or one whose value
 * has grown too old to show, waits — and even then for at most `maxWaitMs` if a value exists.
 */
function swr(compute, { freshMs, maxAgeMs = 15 * 60_000, maxWaitMs = 5000 }) {
  let memo = null;
  let inflight = null;
  const refresh = () => {
    if (!inflight) {
      inflight = compute()
        .then((value) => { memo = { at: Date.now(), value }; return value; })
        .finally(() => { inflight = null; });
    }
    return inflight;
  };
  return async () => {
    if (!memo) return refresh();
    const age = Date.now() - memo.at;
    if (age < freshMs) return memo.value;
    const pending = refresh().catch((err) => {
      console.warn('[refresh]', err.message);
      return memo.value;
    });
    if (age < maxAgeMs) return memo.value;
    // Too old to serve blindly: give the refresh a moment, then fall back to what we have.
    return Promise.race([pending, new Promise((r) => setTimeout(() => r(memo.value), maxWaitMs))]);
  };
}

async function computeLive() {
  const reading = await takeReading();
  let stored = false;
  let storeError = null;
  try {
    ({ stored } = await recordDay(reading));
    await logReading(reading);
  } catch (err) {
    storeError = err.message;
  }
  return liveView(reading, { stored, storeError });
}

const live = swr(computeLive, { freshMs: 60_000 });
const areas = swr(async () => areasView(await takeReading()), { freshMs: 120_000 });

const handle = (fn) => async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await fn(req));
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: err.message || 'Upstream data unavailable' });
  }
};

app.get('/api/live', handle(live));
app.get('/api/history', handle(async () => ({ snapshots: await readSnapshots() })));
app.get('/api/areas', handle(areas));
app.get('/api/health', (req, res) => res.json({ ok: true }));

// Production: serve the built client.
const dist = path.join(root, 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { index: false, maxAge: '1h' }));
  app.get(/^(?!\/api\/).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.listen(PORT, () => {
  console.log(`Livability API on http://localhost:${PORT}`);
  // Warm the structural cache, then back-fill the record in the background.
  getStatic()
    .then(() => getResale())
    .then(() => live())
    .then(() => reconstruct())
    .then(() => backfillAreas())
    .catch((err) => console.warn('[startup]', err.message));
});
