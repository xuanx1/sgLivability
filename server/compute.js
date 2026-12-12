// Turns raw feeds + structural data + published inputs into the city index and the planning-area
// indices. Runs on the server, in the scheduled recorder and, on the static site, in the browser.
//
// `inputs` (server/inputs.js, or base.json on the static site):
//   population  { total, areas: { NAME: residents } }
//   people      { night: { NAME: n }, day: { NAME: n }, nightTotal, dayTotal }   people present
//   housing     { rti, rpi, cpi, licensed, areas: { NAME: { rti, rpi } } }
//   hours       { city: share[weekday][slot], areas: { NAME: { share } } }   (Monday first, 15-min slots)

import {
  ALL_METRICS, MIN_COVERAGE, PILLARS, interpolate, sgtMinute, sgtWeekday,
} from '../shared/model.js';
import { haversine, polygonsContain } from './geo.js';
import { TRAFFIC_CLASSES } from './traffic.js';
import { alertsByArea } from './flood.js';

// Google's four traffic classes on equal steps, fast to slow: no delays 100, then 67, 33 and 0.
const CLASS_POINTS = TRAFFIC_CLASSES.map((_, i) => 100 - (100 * i) / (TRAFFIC_CLASSES.length - 1));
// An area is read only where Google draws at least this many traffic pixels in it (about a kilometre of road).
export const MIN_TRAFFIC_PIXELS = 300;
/** Road-length-weighted traffic score from class tallies [fast, moderate, slow, jammed]. */
export function trafficScore(t, min = 1) {
  const total = t ? t.reduce((s, n) => s + n, 0) : 0;
  return total >= min ? t.reduce((s, n, i) => s + n * CLASS_POINTS[i], 0) / total : null;
}
const TYPICAL_TO_LIVE = ALL_METRICS.find((m) => m.id === 'traffic')?.typicalToLive ?? null;
/** The traffic reading: live as read; Google's typical traffic only once mapped onto the live scale. */
function trafficReading(t, min, typical) {
  const v = trafficScore(t, min);
  if (v == null || !typical) return v;
  return TYPICAL_TO_LIVE ? interpolate(TYPICAL_TO_LIVE, v) : null;
}
const classTally = (c) => (c ? TRAFFIC_CLASSES.map((k) => c[k.id] || 0) : null);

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

/** Share of food places open at this minute (OpenStreetMap hours), from a week of quarter hours. */
function openShare(share, when) {
  if (!share) return null;
  const day = (sgtWeekday(when) + 6) % 7; // Monday first
  return share[day]?.[Math.floor(sgtMinute(when) / 15)] ?? null;
}

/** Cooked-food stalls in hawker centres, and those in centres open on the day of `when` (NEA closures). */
function hawkerStalls(centres, when, area = null) {
  if (!centres) return null;
  const day = new Date(when.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
  let all = 0;
  let open = 0;
  for (const c of centres) {
    if (area && c.area !== area) continue;
    all += c.food;
    if (!c.closed.some(([a, b]) => day >= a && day <= b)) open += c.food;
  }
  return { all, open };
}

/** Weekday working hours (9 am to 6 pm, Monday to Friday), when workers are counted where they work. */
export function isWorkingHours(when) {
  const wd = sgtWeekday(when);
  const m = sgtMinute(when);
  return wd >= 1 && wd <= 5 && m >= 9 * 60 && m < 18 * 60;
}

/** People present in an area (or the island, name '*') at this moment. */
// Hotel guests and dormitory residents are added to the people present: island-wide at any hour,
// and in their hotel's or dormitory's area outside working hours (where they spend the working day
// is not published).
function peopleAt(inputs, name, when) {
  const p = inputs?.people;
  if (!p) return null;
  const v = inputs?.visitors;
  const d = inputs?.dormitories;
  const day = isWorkingHours(when);
  if (name === '*') return (day ? p.dayTotal : p.nightTotal) + (v?.total ?? 0) + (d?.total ?? 0);
  const base = (day ? p.day : p.night)?.[name];
  if (base == null) return null;
  return base + (day ? 0 : (v?.areas?.[name] ?? 0) + (d?.areas?.[name] ?? 0));
}

function scoreMetric(metric, raw) {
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
  return interpolate(metric.curve, raw);
}

/** Weighted means all the way up. A metric without a reading drops out; its weight is shared. */
export function assemble(readings) {
  let num = 0; let den = 0; let coverage = 0;
  const pillars = PILLARS.map((p) => {
    let pNum = 0; let pDen = 0; let pCov = 0;
    const metrics = p.metrics.map((m) => {
      const raw = readings[m.id] ?? null;
      // A penalty (flash floods) counts only while it is happening, and never towards coverage.
      const score = m.penalty && raw === 0 ? null : scoreMetric(m, raw);
      if (score != null) { pNum += m.weight * score; pDen += m.weight; if (!m.penalty) pCov += m.weight; }
      return { id: m.id, raw: typeof raw === 'number' ? round(raw, 3) : raw, score: round(score, 3) };
    });
    const score = pDen ? pNum / pDen : null;
    if (score != null) { num += p.weight * score; den += p.weight; }
    coverage += p.weight * (pCov / 100);
    return { id: p.id, score: round(score, 3), liveWeight: pCov, metrics };
  });
  return { overall: den ? num / den : null, coverage: round(coverage, 2), pillars };
}

function stationShareRaining(stations) {
  if (!stations?.length) return null;
  return (stations.filter((s) => s.value > 0).length / stations.length) * 100;
}

/**
 * Housing readings. The pillar stands on what a home costs against income: without a price or rent
 * level, price momentum and inflation alone would read as cheap housing, so the pillar is left out.
 */
function housingReadings(m, cpi) {
  // Momentum and inflation alone say little of what a home costs: without a rent level, no housing score.
  if (m?.rti == null) return { rti: null, rpi: null, cpi: null };
  return { rti: m.rti, rpi: m.rpi ?? null, cpi: cpi ?? null };
}

/** City-wide readings from feeds, the structural register and published inputs at a moment in time. */
export function cityReadings(feeds, stat, inputs, when = new Date()) {
  const t = stat.totals;
  const residents = inputs?.population?.total;
  const present = peopleAt(inputs, '*', when);
  const perResidents = (n) => (n != null && residents ? (n / residents) * 100000 : null);
  const perPresent = (n) => (n != null && present ? (n / present) * 100000 : null);
  const h = inputs?.housing;
  return {
    psi: feeds.psi ? max(Object.values(feeds.psi.values)) : null,
    pm25: feeds.pm25 ? max(Object.values(feeds.pm25.values)) : null,
    wbgt: mean((feeds.wbgt?.stations || []).map((s) => s.value)),
    rain: stationShareRaining(feeds.rain?.stations),
    forecast: feeds.forecast ? mode(feeds.forecast.areas.map((a) => a.forecast)) : null,
    temp: mean((feeds.temp?.stations || []).map((s) => s.value)), // shown for reference, not scored
    bus: t.busAccess ?? null,
    shelter: t.shelter ?? null,
    park: t.parkAccess ?? null,
    clinicWalk: t.clinicWalk ?? null,
    clinics: perPresent(t.clinics ?? null),
    grocery: t.groceryWalk ?? null,
    school: t.schoolWalk ?? null,
    rail: t.railAccess ?? null,
    taxi: perPresent(feeds.taxis?.count ?? null),
    traffic: trafficReading(classTally(feeds.traffic?.counts), 1, feeds.traffic?.typical),
    flood: feeds.floods ? feeds.floods.alerts.length : null,
    carpark: feeds.carparks?.share ?? null,
    ...housingReadings(h, h?.cpi),
    ...(() => {
      const st = hawkerStalls(inputs?.hawkers, when);
      return { hawker: perPresent(st?.all ?? null), hawkerOpen: st?.all ? (st.open / st.all) * 100 : null };
    })(),
    licensed: perPresent(h?.licensed ?? null),
    open: openShare(inputs?.hours?.city, when),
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

/**
 * Per-planning-area readings: weather from the nearest stations; networks, taxis and hawker centres
 * inside the boundary per 100,000 residents of the area; housing from the HDB town of the same name.
 */
export function areaReadings(area, feeds, inputs, taxiCounts, when = new Date(), trafficByArea = null, carparksByArea = null, floodsByArea = null) {
  const { lat, lon } = area.centroid;
  const present = peopleAt(inputs, area.name, when);
  const perPresent = (n) => (n != null && present ? (n / present) * 100000 : null);
  const region = feeds.psi ? nearest(feeds.psi.regions, lat, lon) : null;
  const pmRegion = feeds.pm25 ? nearest(feeds.pm25.regions, lat, lon) : null;
  const rainSts = feeds.rain?.stations?.length ? nearby(feeds.rain.stations, lat, lon) : null;
  const fc = nearest(feeds.forecast?.areas, lat, lon);
  const h = inputs?.housing;
  // Housing is weighted by the area's own mix of HDB, condominium and landed homes.
  return {
    psi: region ? feeds.psi.values[region.name] ?? null : null,
    pm25: pmRegion ? feeds.pm25.values[pmRegion.name] ?? null : null,
    wbgt: nearest(feeds.wbgt?.stations, lat, lon)?.value ?? null,
    rain: rainSts ? stationShareRaining(rainSts) : null,
    forecast: fc?.forecast ?? null,
    temp: nearest(feeds.temp?.stations, lat, lon)?.value ?? null,
    bus: area.busAccess ?? null, // from the area's homes; none where no one lives
    shelter: area.shelter ?? null,
    park: area.parkAccess ?? null,
    clinicWalk: area.clinicWalk ?? null,
    clinics: perPresent(area.clinics ?? null),
    grocery: area.groceryWalk ?? null,
    school: area.schoolWalk ?? null,
    rail: area.railAccess ?? null,
    taxi: perPresent(taxiCounts ? taxiCounts[area.name] ?? 0 : null),
    traffic: trafficReading(trafficByArea?.[area.name], MIN_TRAFFIC_PIXELS, feeds.traffic?.typical),
    flood: floodsByArea ? floodsByArea[area.name] ?? 0 : null,
    carpark: carparksByArea?.[area.name] ?? null, // the area's HDB car parks; none where it has none
    ...housingReadings(h?.areas?.[area.name], h?.cpi),
    ...(() => {
      // An area without a hawker centre has none to offer: zero stalls, and no open share to read.
      const st = hawkerStalls(inputs?.hawkers, when, area.name);
      return { hawker: perPresent(st ? st.all : null), hawkerOpen: st?.all ? (st.open / st.all) * 100 : null };
    })(),
    licensed: null, // Published for the whole island only.
    open: openShare(inputs?.hours?.areas?.[area.name]?.share, when),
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

/** Share of lots free in each planning area's HDB car parks, placed by HDB's car park register. */
export function carparksByArea(carparks, carparkAreas) {
  if (!carparks?.byCarpark || !carparkAreas) return null;
  const sums = {};
  for (const [no, [a, t]] of Object.entries(carparks.byCarpark)) {
    const name = carparkAreas[no];
    if (!name) continue;
    const s = (sums[name] ||= [0, 0]);
    s[0] += a;
    s[1] += t;
  }
  return Object.fromEntries(Object.entries(sums).filter(([, [, t]]) => t > 0).map(([k, [a, t]]) => [k, (a / t) * 100]));
}

/** Traffic tallies by planning area: each 8 x 8 pixel block of the traffic layer placed at its centre. */
export function trafficByArea(areas, traffic) {
  if (!traffic?.blocks) return null;
  const out = {};
  for (const b of traffic.blocks) {
    for (const a of areas) {
      if (polygonsContain(a, b[0], b[1])) {
        const t = (out[a.name] ||= TRAFFIC_CLASSES.map(() => 0));
        for (let i = 0; i < t.length; i += 1) t[i] += b[2 + i];
        break;
      }
    }
  }
  return out;
}

export function computeCity(feeds, stat, inputs, when = new Date()) {
  const readings = cityReadings(feeds, stat, inputs, when);
  const idx = assemble(readings);
  const r = Object.fromEntries(Object.entries(readings).map(([k, v]) => [k, typeof v === 'number' ? round(v, 4) : v]));
  return { ...idx, readings: r };
}

export function computeAreas(feeds, stat, inputs, when = new Date()) {
  const taxiCounts = countTaxisByArea(stat.areas, feeds.taxis);
  const traffic = trafficByArea(stat.areas, feeds.traffic);
  const floods = feeds.floods ? alertsByArea(stat.areas, feeds.floods.alerts, polygonsContain) : null;
  const carparks = carparksByArea(feeds.carparks, inputs?.carparkAreas);
  return stat.areas.map((a) => {
    const present = peopleAt(inputs, a.name, when);
    const idx = assemble(present ? areaReadings(a, feeds, inputs, taxiCounts, when, traffic, carparks, floods) : {});
    // Every area with people in it is read; it is scored when enough of the index can be measured.
    const scored = Boolean(present) && idx.overall != null && idx.coverage >= MIN_COVERAGE;
    return {
      name: a.name,
      d: a.d,
      residents: inputs?.population?.areas?.[a.name] ?? null,
      present: present == null ? null : Math.round(present),
      index: {
        overall: scored ? round(idx.overall) : null,
        coverage: idx.coverage ?? 0,
        ...(scored ? {} : { notScored: true }),
        pillars: idx.pillars.map((p) => ({
          ...p,
          score: round(p.score),
          metrics: p.metrics.map((m) => ({ id: m.id, raw: typeof m.raw === 'number' ? round(m.raw) : m.raw, score: round(m.score) })),
        })),
      },
    };
  });
}
