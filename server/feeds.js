// Live government feeds (NEA, MSS, LTA via data.gov.sg), normalised into one shape.
// v2 (api-open.data.gov.sg) is preferred for its fuller station network; v1 is the fallback.
// Keyless access is rate-limited, so every response is cached in memory.
// Runs on the server and, on the static site, in the browser (the feeds allow any origin).
import { fetchTraffic } from './traffic.js';
import { fetchFloodAlerts } from './flood.js';
import { ALL_METRICS } from '../shared/model.js';

const TYPICAL_READY = Boolean(ALL_METRICS.find((m) => m.id === 'traffic')?.typicalToLive);

// In the browser a slow feed should drop out (the model shares its weight among the rest) rather
// than hold up the whole reading, so requests are shorter there and not retried.
const IN_BROWSER = typeof window !== 'undefined';
const DEFAULTS = IN_BROWSER ? { timeout: 6000, retries: 0 } : { timeout: 20000, retries: 2 };

const V1 = 'https://api.data.gov.sg/v1';
const V2 = 'https://api-open.data.gov.sg/v2/real-time/api';
// Browsers set their own User-Agent; sending one would only trigger a CORS preflight.
const UA = !IN_BROWSER
  ? { 'User-Agent': 'livability-index/1.0', Accept: 'application/json' }
  : { Accept: 'application/json' };

const cache = new Map();
const inflight = new Map(); // one request per key at a time: concurrent callers share it

export async function getJSON(url, { timeout = DEFAULTS.timeout, retries = DEFAULTS.retries } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeout);
      const res = await fetch(url, { headers: UA, signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} for ${url}`);
        err.status = res.status;
        err.retryAfter = Number(res.headers.get('retry-after')) || 0;
        throw err;
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        // Rate limited: wait it out properly. Otherwise a short, growing pause.
        const wait = err.status === 429 ? Math.max(err.retryAfter * 1000, 5000 * 2 ** attempt) : 600 * (attempt + 1);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  throw lastErr;
}

async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  if (inflight.has(key)) return inflight.get(key);
  const pending = (async () => {
    try {
      const value = await fn();
      cache.set(key, { at: Date.now(), value });
      return value;
    } catch (err) {
      if (hit) return hit.value; // serve stale rather than nothing
      throw err;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, pending);
  return pending;
}

const isEmpty = (d) => !d || (typeof d === 'object' && Object.keys(d).length === 0);

// Try v2 then v1; each parser returns null when the payload is unusable.
// Historical reads prefer v1, whose date_time returns the reading at that moment.
async function firstOf(attempts, at) {
  let lastErr = null;
  const ordered = at ? [...attempts].reverse() : attempts;
  for (const [url, parse] of ordered) {
    try {
      const out = parse(await getJSON(url));
      if (out != null) return out;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  return null;
}

const q = (key, at) => (at ? `?${key}=${encodeURIComponent(at)}` : '');

// ---------- Regional air quality ----------
function parseRegionsV2(j, field) {
  const d = j?.data;
  const item = d?.items?.[0];
  if (isEmpty(d) || !item?.readings?.[field]) return null;
  return {
    regions: (d.regionMetadata || []).map((r) => ({ name: r.name, lat: r.labelLocation.latitude, lon: r.labelLocation.longitude })),
    values: item.readings[field],
    timestamp: item.timestamp,
  };
}
function parseRegionsV1(j, field) {
  const item = j?.items?.[0];
  if (!item?.readings?.[field]) return null;
  return {
    regions: (j.region_metadata || []).map((r) => ({ name: r.name, lat: r.label_location.latitude, lon: r.label_location.longitude })),
    values: item.readings[field],
    timestamp: item.timestamp,
  };
}

export const fetchPSI = (at) => firstOf([
  [`${V2}/psi${q('date', at)}`, (j) => parseRegionsV2(j, 'psi_twenty_four_hourly')],
  [`${V1}/environment/psi${q('date_time', at)}`, (j) => parseRegionsV1(j, 'psi_twenty_four_hourly')],
], at);

export const fetchPM25 = (at) => firstOf([
  [`${V2}/pm25${q('date', at)}`, (j) => parseRegionsV2(j, 'pm25_one_hourly')],
  [`${V1}/environment/pm25${q('date_time', at)}`, (j) => parseRegionsV1(j, 'pm25_one_hourly')],
], at);

// ---------- Station networks (temperature, rainfall) ----------
function parseStationsV2(j) {
  const d = j?.data;
  const reading = d?.readings?.[0];
  if (isEmpty(d) || !reading?.data?.length) return null;
  const meta = new Map((d.stations || []).map((s) => [s.id, s]));
  return {
    timestamp: reading.timestamp,
    stations: reading.data
      .filter((r) => meta.has(r.stationId) && typeof r.value === 'number')
      .map((r) => {
        const s = meta.get(r.stationId);
        return { id: s.id, name: s.name, lat: s.location.latitude, lon: s.location.longitude, value: r.value };
      }),
  };
}
function parseStationsV1(j) {
  const item = j?.items?.[0];
  if (!item?.readings?.length) return null;
  const meta = new Map((j.metadata?.stations || []).map((s) => [s.id, s]));
  return {
    timestamp: item.timestamp,
    stations: item.readings
      .filter((r) => meta.has(r.station_id) && typeof r.value === 'number')
      .map((r) => {
        const s = meta.get(r.station_id);
        return { id: s.id, name: s.name, lat: s.location.latitude, lon: s.location.longitude, value: r.value };
      }),
  };
}

export const fetchTemperature = (at) => firstOf([
  [`${V2}/air-temperature${q('date', at)}`, parseStationsV2],
  [`${V1}/environment/air-temperature${q('date_time', at)}`, parseStationsV1],
], at);

export const fetchRainfall = (at) => firstOf([
  [`${V2}/rainfall${q('date', at)}`, parseStationsV2],
  [`${V1}/environment/rainfall${q('date_time', at)}`, parseStationsV1],
], at);

// ---------- Two-hour forecast ----------
function parseForecast(j) {
  const d = j?.data ?? j;
  const meta = d?.area_metadata || d?.areaMetadata;
  const item = d?.items?.[0];
  if (!meta || !item?.forecasts?.length) return null;
  const loc = new Map(meta.map((a) => [a.name, a.label_location || a.labelLocation]));
  return {
    timestamp: item.timestamp,
    areas: item.forecasts.map((f) => ({
      name: f.area,
      forecast: typeof f.forecast === 'string' ? f.forecast : f.forecast?.text,
      lat: loc.get(f.area)?.latitude,
      lon: loc.get(f.area)?.longitude,
    })).filter((a) => a.lat != null),
  };
}

export const fetchForecast = (at) => firstOf([
  [`${V2}/two-hr-forecast${q('date', at)}`, parseForecast],
  [`${V1}/environment/2-hour-weather-forecast${q('date_time', at)}`, parseForecast],
], at);

// ---------- Taxis ----------
export const fetchTaxis = (at) => firstOf([
  [`${V1}/transport/taxi-availability${q('date_time', at)}`, (j) => {
    const f = j?.features?.[0];
    if (!f?.geometry?.coordinates) return null;
    return { timestamp: f.properties?.timestamp, points: f.geometry.coordinates, count: f.properties?.taxi_count ?? f.geometry.coordinates.length };
  }],
]);

// ---------- Car parks ----------
export const fetchCarparks = (at) => firstOf([
  [`${V1}/transport/carpark-availability${q('date_time', at)}`, (j) => {
    const item = j?.items?.[0];
    if (!item?.carpark_data?.length) return null;
    let avail = 0;
    let total = 0;
    const byCarpark = {}; // car park number → [lots available, total lots]
    for (const cp of item.carpark_data) {
      for (const info of cp.carpark_info || []) {
        const a = Number(info.lots_available);
        const t = Number(info.total_lots);
        if (Number.isFinite(a) && Number.isFinite(t) && t > 0 && a >= 0 && a <= t) {
          avail += a;
          total += t;
          const c = (byCarpark[cp.carpark_number] ||= [0, 0]);
          c[0] += a;
          c[1] += t;
        }
      }
    }
    if (!total) return null;
    return { timestamp: item.timestamp, available: avail, total, share: (avail / total) * 100, carparks: item.carpark_data.length, byCarpark };
  }],
]);

// ---------- Heat stress (WBGT) ----------
function parseWBGT(j) {
  const rec = j?.data?.records?.[0]; // the reading at `date`, or the latest
  const list = rec?.item?.readings;
  if (!list?.length) return null;
  return {
    timestamp: rec.datetime,
    stations: list
      .map((r) => ({
        id: r.station?.id, name: r.station?.name,
        lat: Number(r.location?.latitude), lon: Number(r.location?.longitude), value: Number(r.wbgt),
      }))
      .filter((s) => Number.isFinite(s.value) && Number.isFinite(s.lat) && Number.isFinite(s.lon)),
  };
}

/** Wet-bulb globe temperature by station, every 15 minutes (v2 only). */
export const fetchWBGT = (at) => firstOf([
  [`${V2}/weather?api=wbgt${at ? `&date=${encodeURIComponent(at)}` : ''}`, parseWBGT],
], at);

const SAFE = async (fn) => {
  try {
    return await fn();
  } catch (err) {
    console.warn('[feeds]', err.message);
    return null;
  }
};

/**
 * Every live feed at once. `at` is an ISO-like local SGT timestamp (YYYY-MM-DDTHH:mm:ss) for
 * historical reconstruction; omitted, it reads the latest values (cached for two minutes).
 */
export async function fetchAllFeeds(at) {
  const key = `feeds:${at || 'now'}`;
  const ttl = at ? 24 * 60 * 60 * 1000 : 2 * 60 * 1000;
  return cached(key, ttl, async () => {
    // Sequential in small groups: keyless endpoints dislike bursts.
    const [psi, pm25, temp] = await Promise.all([SAFE(() => fetchPSI(at)), SAFE(() => fetchPM25(at)), SAFE(() => fetchTemperature(at))]);
    const [rain, forecast, wbgt] = await Promise.all([SAFE(() => fetchRainfall(at)), SAFE(() => fetchForecast(at)), SAFE(() => fetchWBGT(at))]);
    const [taxis, carparks] = await Promise.all([SAFE(() => fetchTaxis(at)), SAFE(() => fetchCarparks(at))]);
    // Google keeps no past live traffic: a past moment takes its typical traffic for that hour of the week.
    // (Only once the typical-to-live mapping is set: until then a typical read could not be used.)
    const traffic = at && !TYPICAL_READY ? null
      : await SAFE(() => fetchTraffic(at ? { typicalAt: new Date(`${at.slice(0, 19)}+08:00`) } : {}));
    // PUB's flash-flood log, back to October 2025; null when it cannot be read.
    const floods = await SAFE(() => fetchFloodAlerts(at));
    return { psi, pm25, temp, wbgt, rain, forecast, taxis, carparks, traffic, floods, fetchedAt: new Date().toISOString() };
  });
}
