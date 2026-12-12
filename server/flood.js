// PUB flash flood alerts, via data.gov.sg (keyless; any origin allowed, so it also runs in the browser).
//   GET https://api-open.data.gov.sg/v2/real-time/api/weather/flood-alerts[?date=YYYY-MM-DDTHH:mm:ss]
// The feed is a log, not a snapshot. Every 2 minutes it writes an empty heartbeat record; an alert is
// one extra record at the moment PUB issues it, and the record is not repeated while the flood lasts:
//   { datetime, item: { identifier, msgType: 'Alert' | 'Cancel', references, readings: [{
//       severity: 'Minor' | 'Moderate' | 'Severe' | 'Extreme', headline: 'Flash Flood Alert',
//       description: 'Flash flood at Sims Avenue East from ... Issued 1625 hours.',
//       instruction, expires, area: { areaDesc: 'Sims Avenue East, Singapore',
//       circle: ['1.31983', '103.90820', '0.05'] } }] } }   // lat, lon, broadcast radius in km (strings)
// A 'Cancel' ("Flash flood subsided at ...") names the alert it ends in `references`
// ("sender, identifier, sentTime"). So a flood is active at a moment if its Alert was issued shortly
// before and no Cancel for it has followed. A page holds 25 records (about 48 minutes); older pages
// are reached with paginationToken, which must be sent together with the same `date` (alone it is
// ignored and the latest page comes back); pages run back across midnight. History starts on
// 7 Oct 2025. "Risk of flash floods"
// warnings are not in this feed, only floods PUB has observed.
// Rate limit: about five quick calls, then HTTP 429 without CORS headers (a browser sees a network
// error), and the limit is shared with every other api-open.data.gov.sg feed. Hence few pages.

const IN_BROWSER = typeof window !== 'undefined';
const DEFAULTS = IN_BROWSER ? { timeout: 6000, retries: 0, pages: 2 } : { timeout: 20000, retries: 2, pages: 4 };
const URL_BASE = 'https://api-open.data.gov.sg/v2/real-time/api/weather/flood-alerts';
// Browsers set their own User-Agent; sending one would only trigger a CORS preflight.
const HEADERS = IN_BROWSER ? { Accept: 'application/json' } : { 'User-Agent': 'livability-index/1.0', Accept: 'application/json' };

// PUB asks people to avoid a flooded road "for the next one (1) hour" and normally cancels within it
// (12 Dec 2025: 44 and 35 minutes). An Alert never cancelled is treated as over after this long.
const LOOKBACK_MS = 3 * 3600 * 1000;

async function getJSON(url, { timeout = DEFAULTS.timeout, retries = DEFAULTS.retries } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(timeout) });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} for ${url}`);
        err.status = res.status;
        err.retryAfter = Number(res.headers.get('retry-after')) || 0;
        throw err;
      }
      const j = await res.json();
      if (j?.code !== 0) throw Object.assign(new Error(`data.gov.sg code ${j?.code}: ${j?.errorMsg}`), { status: j?.code === 24 ? 429 : 0 });
      return j;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        // Rate limited ("try again in 10 seconds"): wait it out. Otherwise a short, growing pause.
        const wait = err.status === 429 ? Math.max(err.retryAfter * 1000, 11000) : 600 * (attempt + 1);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  throw lastErr;
}

// 'YYYY-MM-DDTHH:mm:ss' in Singapore time -> epoch ms.
const sgtMs = (s) => Date.parse(`${s}+08:00`);

const urlFor = (date, token) => {
  const p = [];
  if (date) p.push(`date=${encodeURIComponent(date)}`);
  if (token) p.push(`paginationToken=${encodeURIComponent(token)}`);
  return p.length ? `${URL_BASE}?${p.join('&')}` : URL_BASE;
};

function toAlert(rec, reading) {
  const c = reading?.area?.circle;
  const lat = Number(c?.[0]);
  const lon = Number(c?.[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    lat,
    lon,
    name: String(reading.area.areaDesc || '').replace(/,\s*Singapore$/i, '').trim(),
    severity: reading.severity || undefined,
    text: String(reading.description || '').replace(/^\[[^\]]*\]\s*/, '').replace(/\s+/g, ' ').trim() || undefined,
    issued: rec.datetime,
  };
}

/**
 * Flash floods in progress at `at` (Singapore time 'YYYY-MM-DDTHH:mm:ss'), or now.
 * Returns { timestamp, alerts: [{ lat, lon, name, severity, text, issued }], subsided, complete }:
 * `alerts` are open floods, `subsided` floods that ended within the look-back window, and
 * `complete` is false when a later page failed (the window then reaches less far back).
 * Returns null when the first request fails.
 */
export async function fetchFloodAlerts(at, { pages = DEFAULTS.pages } = {}) {
  const records = [];
  let complete = true;
  const date = at || null;
  let token = null;
  let cutoff = null;
  for (let page = 0; page < pages; page += 1) {
    let j;
    try {
      j = await getJSON(urlFor(date, token));
    } catch {
      if (page === 0) return null;
      complete = false;
      break;
    }
    const recs = j?.data?.records;
    if (!Array.isArray(recs)) {
      if (page === 0) return null;
      complete = false;
      break;
    }
    records.push(...recs);
    if (cutoff == null) {
      const newest = recs[0]?.datetime ? Date.parse(recs[0].datetime) : (at ? sgtMs(at) : Date.now());
      cutoff = newest - LOOKBACK_MS;
    }
    const oldest = recs.length ? Date.parse(recs[recs.length - 1].datetime) : -Infinity;
    if (oldest <= cutoff) break;
    token = j.data.paginationToken || null;
    if (!token) break;
  }
  if (!records.length && !at) return null;

  const cancelled = new Set();
  for (const r of records) {
    if (r?.item?.msgType !== 'Cancel') continue;
    const ref = String(r.item.references || '').split(',').map((s) => s.trim());
    if (ref[1]) cancelled.add(ref[1]);
  }
  const alerts = [];
  const subsided = [];
  for (const r of records) {
    const it = r?.item;
    if (it?.msgType !== 'Alert' || !Array.isArray(it.readings)) continue;
    if (cutoff != null && Date.parse(r.datetime) < cutoff) continue;
    for (const reading of it.readings) {
      if (reading?.event && reading.event !== 'Flood') continue;
      const a = toAlert(r, reading);
      if (a) (cancelled.has(it.identifier) ? subsided : alerts).push(a);
    }
  }
  return {
    timestamp: records[0]?.datetime || (at ? `${at}+08:00` : null),
    alerts,
    subsided,
    complete,
  };
}

/**
 * Alerts per planning area, keyed by area name (every area present, 0 when none), placed by each
 * alert's point (the centre of PUB's circle; its radius is a broadcast radius, not the flood's
 * extent). Points that fall in no area's polygons (a road on a boundary line) are not counted.
 */
export function alertsByArea(areas, alerts, polygonsContain) {
  const out = Object.fromEntries(areas.map((a) => [a.name, 0]));
  for (const { lon, lat } of alerts || []) {
    for (const a of areas) {
      if (polygonsContain(a, lon, lat)) { out[a.name] += 1; break; }
    }
  }
  return out;
}
