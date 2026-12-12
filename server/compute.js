// Turns raw feeds + structural data into the city index and the planning-area indices.

import {
  CONGESTION_PROFILE, PILLARS, SERVICE_CLOCKS, interpolate, sgtMinute, sgtWeekday,
} from '../shared/model.js';
import { haversine, polygonsContain } from './geo.js';
import { POPULATION } from './static-data.js';

const round = (v, dp = 2) => (v == null || !Number.isFinite(v) ? v ?? null : Math.round(v * 10 ** dp) / 10 ** dp);
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const max = (xs) => (xs.length ? Math.max(...xs) : null);

function mode(xs) {
  const counts = new Map();
  for (const x of xs) if (x) counts.set(x, (counts.get(x) || 0) + 1);
  let best = null; let n = 0;
  for (const [k, c] of counts) if (c > n) { best = k; n = c; }
  return best;
}

export function clocksAt(when = new Date()) {
  const minute = sgtMinute(when);
  const wd = sgtWeekday(when);
  const weekend = wd === 0 || wd === 6;
  return {
    minute,
    weekend,
    bus_share: interpolate(SERVICE_CLOCKS.bus.curve, minute),
    rail_share: interpolate(SERVICE_CLOCKS.rail.curve, minute),
    hawker_share: interpolate(SERVICE_CLOCKS.hawker.curve, minute),
    congestion: interpolate(weekend ? CONGESTION_PROFILE.weekend : CONGESTION_PROFILE.weekday, minute),
  };
}

function scoreMetric(metric, raw, { area = false } = {}) {
  if (raw == null || (typeof raw === 'number' && !Number.isFinite(raw))) return null;
  if (metric.categories) {
    if (metric.categories[raw] != null) return metric.categories[raw];
    // Unknown wording: match on the strongest keyword present.
    const s = String(raw).toLowerCase();
    if (s.includes('thunder')) return 30;
    if (s.includes('heavy')) return 34;
    if (s.includes('shower') || s.includes('rain')) return 62;
    if (s.includes('haz')) return 52;
    if (s.includes('cloud')) return 88;
    if (s.includes('fair')) return 100;
    return null;
  }
  const curve = area && metric.areaCurve ? metric.areaCurve : metric.curve;
  return interpolate(curve, raw);
}

/** Weighted means all the way up. A metric without a reading drops out; its weight is shared. */
export function assemble(readings, { area = false } = {}) {
  let num = 0; let den = 0; let coverage = 0;
  const pillars = PILLARS.map((p) => {
    let pNum = 0; let pDen = 0;
    const metrics = p.metrics.map((m) => {
      const raw = readings[m.id] ?? null;
      const score = scoreMetric(m, raw, { area });
      if (score != null) { pNum += m.weight * score; pDen += m.weight; }
      return { id: m.id, raw: typeof raw === 'number' ? round(raw, 3) : raw, score: round(score, 3) };
    });
    const score = pDen ? pNum / pDen : null;
    if (score != null) { num += p.weight * score; den += p.weight; }
    coverage += p.weight * (pDen / 100);
    return { id: p.id, score: round(score, 3), liveWeight: pDen, metrics };
  });
  return { overall: den ? num / den : null, coverage: round(coverage, 2), pillars };
}

function stationShareRaining(stations) {
  if (!stations?.length) return null;
  return (stations.filter((s) => s.value > 0).length / stations.length) * 100;
}

/** City-wide readings from feeds and structural data at a moment in time. */
export function cityReadings(feeds, stat, resale, when = new Date()) {
  const c = clocksAt(when);
  const temps = (feeds.temp?.stations || []).map((s) => s.value);
  const rain = stationShareRaining(feeds.rain?.stations);
  const t = stat.totals;
  const per100k = (n) => (n / POPULATION) * 100000;
  const temp = mean(temps);
  return {
    wbgt: mean((feeds.wbgt?.stations || []).map((s) => s.value)),
    psi: feeds.psi ? max(Object.values(feeds.psi.values)) : null,
    pm25: feeds.pm25 ? max(Object.values(feeds.pm25.values)) : null,
    temp,
    rain,
    forecast: feeds.forecast ? mode(feeds.forecast.areas.map((a) => a.forecast)) : null,
    taxi: feeds.taxis?.count ?? null,
    carpark: feeds.carparks?.share ?? null,
    congestion: c.congestion,
    bus: per100k(t.busStops * c.bus_share),
    rail: per100k(t.railStations * c.rail_share),
    bus_share: c.bus_share,
    rail_share: c.rail_share,
    hawker_share: c.hawker_share,
    heat: temp,
    rainhouse: rain,
    rpi: resale?.yoy ?? null,
    hawker: per100k(t.hawkerCentres * c.hawker_share),
    variety: null, // Not yet published as a keyless series.
    proximity: t.walkMinutes ?? null,
  };
}

function nearest(list, lat, lon) {
  let best = null; let bd = Infinity;
  for (const x of list || []) {
    if (x.lat == null) continue;
    const d = haversine(lat, lon, x.lat, x.lon);
    if (d < bd) { bd = d; best = x; }
  }
  return best;
}

function nearby(list, lat, lon, radiusM = 5000, minCount = 3) {
  const withD = (list || []).map((x) => ({ x, d: haversine(lat, lon, x.lat, x.lon) })).sort((a, b) => a.d - b.d);
  const inside = withD.filter((w) => w.d <= radiusM);
  return (inside.length >= minCount ? inside : withD.slice(0, minCount)).map((w) => w.x);
}

/** Per-planning-area readings. Weather from the nearest stations; counts inside the boundary. */
export function areaReadings(area, feeds, resale, clocks, taxiCounts) {
  const { lat, lon } = area.centroid;
  const region = feeds.psi ? nearest(feeds.psi.regions, lat, lon) : null;
  const pmRegion = feeds.pm25 ? nearest(feeds.pm25.regions, lat, lon) : null;
  const tempSt = nearest(feeds.temp?.stations, lat, lon);
  const rainSts = feeds.rain?.stations?.length ? nearby(feeds.rain.stations, lat, lon) : null;
  const fc = nearest(feeds.forecast?.areas, lat, lon);
  const temp = tempSt?.value ?? null;
  const rain = rainSts ? stationShareRaining(rainSts) : null;
  return {
    wbgt: nearest(feeds.wbgt?.stations, lat, lon)?.value ?? null,
    psi: region ? feeds.psi.values[region.name] ?? null : null,
    pm25: pmRegion ? feeds.pm25.values[pmRegion.name] ?? null : null,
    temp,
    rain,
    forecast: fc?.forecast ?? null,
    taxi: taxiCounts ? taxiCounts[area.name] ?? 0 : null,
    carpark: null, // The car park feed carries no coordinates.
    congestion: clocks.congestion,
    bus: area.busStops * clocks.bus_share,
    rail: area.railStations * clocks.rail_share,
    heat: temp,
    rainhouse: rain,
    rpi: resale?.towns?.[area.name]?.yoy ?? null,
    hawker: area.hawkerCentres * clocks.hawker_share,
    variety: null,
    proximity: area.walkMinutes ?? null,
  };
}

export function countTaxisByArea(areas, taxis) {
  if (!taxis?.points) return null;
  const out = Object.fromEntries(areas.map((a) => [a.name, 0]));
  for (const [lon, lat] of taxis.points) {
    for (const a of areas) {
      if (polygonsContain(a, lon, lat)) { out[a.name] += 1; break; }
    }
  }
  return out;
}

export function computeCity(feeds, stat, resale, when = new Date()) {
  const readings = cityReadings(feeds, stat, resale, when);
  const idx = assemble(readings);
  const r = Object.fromEntries(Object.entries(readings).map(([k, v]) => [k, typeof v === 'number' ? round(v, 4) : v]));
  return { ...idx, readings: r };
}

export function computeAreas(feeds, stat, resale, when = new Date()) {
  const clocks = clocksAt(when);
  const taxiCounts = countTaxisByArea(stat.areas, feeds.taxis);
  return stat.areas.map((a) => {
    const idx = assemble(areaReadings(a, feeds, resale, clocks, taxiCounts), { area: true });
    return {
      name: a.name,
      d: a.d,
      index: {
        overall: round(idx.overall),
        coverage: idx.coverage,
        pillars: idx.pillars.map((p) => ({
          ...p,
          score: round(p.score),
          metrics: p.metrics.map((m) => ({ id: m.id, raw: typeof m.raw === 'number' ? round(m.raw) : m.raw, score: round(m.score) })),
        })),
      },
    };
  });
}
