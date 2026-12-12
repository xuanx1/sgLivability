// Static site only: the live city and planning-area readings computed in the visitor's browser, so
// the page shows "now" whenever it is opened instead of the last scheduled run. Same feeds, same model,
// same code as the server (server/feeds.js, server/compute.js). The slow-moving inputs (bus, rail and
// hawker counts, walk times, housing and cost-of-living inputs, opening hours
// reading, area boundaries) come from base.json and base-areas.json,
// published by each recorder run. The feed reads are shared: the area map reuses the city's.
//
// Nothing is recorded here: the record is still kept by the scheduled recorder.

import { fetchAllFeeds } from '../../server/feeds.js';
import { computeAreas, computeCity } from '../../server/compute.js';
import { sgtDate } from '../../shared/model.js';

// The live feeds, and the reading each one shows up as in the city readings.
const FEEDS = { psi: 'psi', pm25: 'pm25', temp: 'temp', wbgt: 'wbgt', rain: 'rain', forecast: 'forecast', taxis: 'taxi', carparks: 'carpark', traffic: 'traffic' };
const missingFeeds = (feeds) => Object.keys(FEEDS).filter((f) => feeds[f] == null);

/**
 * Quality gate: true when the browser could not read a feed that the recorder's last reading
 * (live.json) did have. A reading built from fewer sources must not replace a complete one.
 */
export function lacksRecordedFeeds(missing, recorded) {
  const r = recorded?.readings;
  if (!r) return false;
  return missing.some((f) => r[FEEDS[f]] != null);
}

const sgtISO = (d) => `${new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
const dayBefore = (date) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

/** The /api/live shape, computed now. Throws if no feed could be read. */
export async function computeLiveInBrowser(base, snapshots) {
  if (!base?.totals || !base?.inputs) throw new Error('base.json not available');
  const now = new Date();
  const feeds = await fetchAllFeeds();
  const city = computeCity(feeds, { totals: base.totals }, base.inputs, now);
  if (city.overall == null) throw new Error('No usable reading: every live feed failed.');
  const today = sgtDate(now);
  const yesterday = snapshots.find((s) => s.date === dayBefore(today));
  return {
    ...city,
    computedAt: sgtISO(now),
    delta: yesterday?.overall != null ? city.overall - yesterday.overall : null,
    deltaAt: yesterday?.readAt ?? null, // yesterday's recorded reading, which may be at another hour
    snapshotDate: today,
    stored: snapshots.some((s) => s.date === today),
    storeError: null,
    inBrowser: true,
    missing: missingFeeds(feeds),
  };
}

/** The /api/areas shape, computed now for all 55 planning areas. Throws if no feed could be read. */
export async function computeAreasInBrowser(base, baseAreas) {
  if (!baseAreas?.areas?.length) throw new Error('base-areas.json not available');
  const now = new Date();
  const feeds = await fetchAllFeeds();
  const inputs = { ...base?.inputs, hours: { ...base?.inputs?.hours, areas: baseAreas.hours } };
  const areas = computeAreas(feeds, { areas: baseAreas.areas }, inputs, now);
  if (!areas.some((a) => a.index.overall != null)) throw new Error('No usable area reading.');
  return { viewBox: baseAreas.viewBox, computedAt: sgtISO(now), areas, inBrowser: true, missing: missingFeeds(feeds) };
}
