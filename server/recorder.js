// Taking a reading and writing it to the record. Shared by the API server and the scheduled
// recorder (scripts/record.js), so both follow exactly the same rules.

import fs from 'node:fs/promises';
import path from 'node:path';
import { sgtDate, sgtMinute } from '../shared/model.js';
import { fetchAllFeeds } from './feeds.js';
import { DATA_DIR, getStatic } from './static-data.js';
import { getInputs } from './inputs.js';
import {
  MIN_TRAFFIC_PIXELS, computeAreas, computeCity, trafficByArea, trafficScore,
} from './compute.js';
import { TRAFFIC_CLASSES, fetchTraffic } from './traffic.js';
import {
  addSnapshot, areaScores, getSnapshot, patchSnapshot, readSnapshots, toSnapshot,
} from './store.js';

/** The first day of the record. */
export const RECORD_START = '2026-11-01';

/** The day's snapshot is the first reading at or after 13:00 Singapore time. */
export const SNAPSHOT_MINUTE = 13 * 60;
const RECONSTRUCT_DAYS = Number(process.env.RECONSTRUCT_DAYS ?? 14);

export const sgtISO = (d = new Date()) => `${new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
export const daysBefore = (date, n) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const r2 = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** One reading of every feed, scored for the city (areas computed on demand). */
export async function takeReading(now = new Date()) {
  const [feeds, stat] = await Promise.all([fetchAllFeeds(), getStatic()]);
  // Google's typical traffic for this hour too, kept beside the live read: the pairs set how a
  // re-scored past day's typical traffic maps onto the live scale (scripts/calibrate.js).
  const typicalTraffic = feeds.traffic ? await fetchTraffic({ typicalAt: now }).catch(() => null) : null;
  const inputs = await getInputs(stat, now);
  const city = computeCity(feeds, stat, inputs, now);
  let areas = null;
  return { now, feeds, typicalTraffic, stat, inputs, city, areas: () => (areas ??= computeAreas(feeds, stat, inputs, now)) };
}

/** Store today's snapshot if it is past 13:00 SGT and the day is not yet held. */
export async function recordDay(reading) {
  const today = sgtDate(reading.now);
  if (await getSnapshot(today)) return { stored: true, added: false };
  if (sgtMinute(reading.now) < SNAPSHOT_MINUTE || reading.city.overall == null) return { stored: false, added: false };
  const added = await addSnapshot(toSnapshot(today, reading.city, 'live', sgtISO(reading.now), reading.areas()));
  return { stored: true, added };
}

/**
 * Append the reading to the intraday log (data/readings/YYYY-MM.jsonl): every recorded reading,
 * not just one a day. Skipped if the last entry is more recent than `minGapMs`.
 */
export async function logReading(reading, minGapMs = 25 * 60_000) {
  const { city, now } = reading;
  if (city.overall == null) return false;
  const file = path.join(DATA_DIR, 'readings', `${sgtDate(now).slice(0, 7)}.jsonl`);
  try {
    const lines = (await fs.readFile(file, 'utf8')).trim().split('\n');
    const last = JSON.parse(lines[lines.length - 1]);
    if (now - new Date(last.at) < minGapMs) return false;
  } catch { /* first entry of the month */ }
  await fs.mkdir(path.dirname(file), { recursive: true });
  const entry = {
    at: sgtISO(now),
    overall: r2(city.overall),
    coverage: city.coverage,
    pillars: Object.fromEntries(city.pillars.map((p) => [p.id, r2(p.score)])),
    readings: Object.fromEntries(Object.entries(city.readings).map(([k, v]) => [k, r2(v)])),
  };
  // Live traffic cannot be fetched again later (Google keeps no past traffic), so the colour counts
  // and every area's traffic reading are kept with the reading.
  const traffic = reading.feeds?.traffic;
  if (traffic) {
    entry.traffic = {
      at: traffic.at, counts: traffic.counts,
      areas: Object.fromEntries(reading.areas()
        .map((a) => [a.name, a.index.pillars.flatMap((p) => p.metrics).find((m) => m.id === 'traffic')?.raw ?? null])
        .filter(([, v]) => v != null)),
    };
  }
  const typical = reading.typicalTraffic;
  if (traffic && typical) {
    const byArea = trafficByArea(reading.stat.areas, typical) || {};
    entry.trafficTypical = {
      counts: typical.counts,
      city: r2(trafficScore(TRAFFIC_CLASSES.map((k) => typical.counts[k.id] || 0))),
      areas: Object.fromEntries(Object.entries(byArea)
        .map(([name, t]) => [name, r2(trafficScore(t, MIN_TRAFFIC_PIXELS))])
        .filter(([, v]) => v != null)),
    };
  }
  await fs.appendFile(file, `${JSON.stringify(entry)}\n`);
  return true;
}

/** The /api/live payload. */
export async function liveView(reading, extra = {}) {
  const today = sgtDate(reading.now);
  const yesterday = await getSnapshot(daysBefore(today, 1));
  const { city } = reading;
  return {
    ...city,
    computedAt: sgtISO(reading.now),
    delta: yesterday?.overall != null && city.overall != null ? city.overall - yesterday.overall : null,
    deltaAt: yesterday?.readAt ?? null, // yesterday's recorded reading, which may be at another hour
    snapshotDate: today,
    ...extra,
  };
}

/** The /api/areas payload. */
export function areasView(reading) {
  return { viewBox: reading.stat.viewBox, computedAt: sgtISO(reading.now), areas: reading.areas() };
}

/** Rebuild missing past days from the historical feeds, read at 13:00 Singapore time. */
export async function reconstruct() {
  if (RECONSTRUCT_DAYS <= 0) return;
  const stat = await getStatic();
  const today = sgtDate();
  const have = new Set((await readSnapshots()).map((s) => s.date));
  for (let n = RECONSTRUCT_DAYS; n >= 1; n -= 1) {
    const date = daysBefore(today, n);
    if (have.has(date)) continue;
    try {
      const at = `${date}T13:00:00`;
      const when = new Date(`${at}+08:00`);
      const feeds = await fetchAllFeeds(at);
      // Inputs as published that day.
      const inputs = await getInputs(stat, when);
      const idx = computeCity(feeds, stat, inputs, when);
      if (idx.overall != null) {
        await addSnapshot(toSnapshot(date, idx, 'reconstructed', `${at}+08:00`, computeAreas(feeds, stat, inputs, when)));
        console.log(`[record] rebuilt ${date}: ${idx.overall.toFixed(1)} (${idx.coverage}% coverage)`);
      }
    } catch (err) {
      console.warn(`[record] could not rebuild ${date}: ${err.message}`);
    }
    await pause(2000); // keep well under the keyless rate limit
  }
}

/** Snapshots written before area scores were kept: re-read the feeds at the snapshot's own moment. */
export async function backfillAreas() {
  const stat = await getStatic();
  const missing = (await readSnapshots()).filter((s) => !s.areas && s.readAt);
  for (const snap of missing) {
    try {
      const feeds = await fetchAllFeeds(snap.readAt.slice(0, 19));
      const when = new Date(snap.readAt);
      const inputs = await getInputs(stat, when);
      await patchSnapshot(snap.date, { areas: areaScores(computeAreas(feeds, stat, inputs, when)) });
      console.log(`[record] area scores added for ${snap.date}`);
    } catch (err) {
      console.warn(`[record] could not add area scores for ${snap.date}: ${err.message}`);
    }
    await pause(2000);
  }
}
