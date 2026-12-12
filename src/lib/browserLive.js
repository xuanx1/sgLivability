// Static site only: the live city reading computed in the visitor's browser, so the page shows "now"
// whenever it is opened instead of the last scheduled run. Same feeds, same model, same code as the
// server (server/feeds.js, server/compute.js). The slow-moving inputs (bus, rail and hawker totals,
// walk time, resale momentum) come from base.json, published by each recorder run.
//
// Nothing is recorded here: the record is still kept by the scheduled recorder.

import { fetchAllFeeds } from '../../server/feeds.js';
import { computeCity } from '../../server/compute.js';
import { sgtDate } from '../../shared/model.js';

const sgtISO = (d) => `${new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
const dayBefore = (date) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

/** The /api/live shape, computed now. Throws if no feed could be read. */
export async function computeLiveInBrowser(base, snapshots) {
  if (!base?.totals) throw new Error('base.json not available');
  const now = new Date();
  const feeds = await fetchAllFeeds();
  const city = computeCity(feeds, { totals: base.totals }, base.resale, now);
  if (city.overall == null) throw new Error('No usable reading: every live feed failed.');
  const today = sgtDate(now);
  const yesterday = snapshots.find((s) => s.date === dayBefore(today));
  return {
    ...city,
    computedAt: sgtISO(now),
    delta: yesterday?.overall != null ? city.overall - yesterday.overall : null,
    snapshotDate: today,
    stored: snapshots.some((s) => s.date === today),
    storeError: null,
    inBrowser: true,
  };
}
