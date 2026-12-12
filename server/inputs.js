// Inputs beyond the live feeds, each as published on a given date (so a past day of the record is
// scored with what was known that day):
//   population  residents by planning area (General Household Survey 2025)
//   housing     home prices, rents and price change across HDB, condominium and landed homes,
//               weighted by where residents live; household income; CPI
//   food        licensed food establishments (annual)
//   hours       share of food places open by weekday and quarter hour (OpenStreetMap opening hours)
//
// Read by the server and by the scheduled recorder (GitHub Actions). The static site gets the
// result through base.json and never calls these sources itself.

import fs from 'node:fs/promises';
import path from 'node:path';
import OpeningHours from 'opening_hours';
import { getJSON } from './feeds.js';
import { haversine, locate, median, svy21ToWGS84 } from './geo.js';
import { readCacheOrSeed, SEED_DIR } from './seed.js';
import { getOsmLayer, osmElements } from './osm.js';

const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const DATASTORE = 'https://data.gov.sg/api/action/datastore_search';

export const SOURCES = {
  population: 'd_59f9cd511cc4ba054f4007f9c3bbe405', // Resident population by planning area/subzone and dwelling, GHS 2025
  resale: 'd_8b84c4ee58e3cfc0ece0d773c8ca6abc', // HDB resale flat prices, Jan 2017 onwards
  rent: 'd_23000a00c52996c55106084ed0339566', // HDB median rent by town and flat type, quarterly
  income: 'd_50a1946b2b86bc5dbfc52fcc97292f55', // Average and median monthly household market income, resident households
  cpi: 'd_422478b78b3ec1850bf2c4817cee835c', // CPI, % change on a year earlier, monthly
  food: 'd_a9e81ab29216b10b69e23e7957b680b9', // Licensed food establishments (end of period), annual
  ppi: 'd_97f8a2e995022d311c6c68cfda6d034c', // URA private residential property price index, quarterly
  workplace: 'd_0491444ba63dcd286563e945ddeab088', // GHS 2025 employed residents by planning area of workplace
  commute: 'd_27f0f52d2ac065b2cb498a0ac5c11927', // GHS 2025 employed residents by planning area of residence and mode to work
  rentals: 'd_149ac00a2734bb0a03867bbe2ec0e7b0', // URA rentals of non-landed residential buildings by project, latest quarter
  carparks: 'd_23f946fa557947f93a8043bbef41dd09', // HDB car park information: car park number and position (SVY21)
  hotelStats: 'd_8e62605f0c1c948702b6ea0fe45242d3', // Hotel statistics, monthly (occupancy rate), Department of Statistics
  hotels: 'd_654e22f14e5bb817423f0e0c9ac4f632', // Hotels Licensing Board register: every licensed hotel, its rooms and position
  hawkerCentres: 'd_bda4baa634dd1cc7a6c7cad5f19e2d68', // NEA hawker centres: stalls, position, cleaning and works closures
};

// HDB towns that do not share a name with their planning area.
const TOWN_AREAS = {
  'KALLANG/WHAMPOA': ['KALLANG'],
  'CENTRAL AREA': ['DOWNTOWN CORE', 'OUTRAM', 'ROCHOR'],
  CENTRAL: ['DOWNTOWN CORE', 'OUTRAM', 'ROCHOR'],
};
const townToAreas = (town) => TOWN_AREAS[town] || [town];

// Where residents live, in the six groups the General Household Survey reports and housing costs
// can be priced for. ('Others', such as shophouses and quarters, is left out of the weighting.)
export const DWELLINGS = ['h12', 'h3', 'h4', 'h5', 'condo', 'landed'];
const HDB_GROUPS = ['h12', 'h3', 'h4', 'h5'];
const GHS_COLUMNS = {
  h12: 'HDBDwellings_HDB1_and2_RoomFlats1', h3: 'HDBDwellings_HDB3_RoomFlats', h4: 'HDBDwellings_HDB4_RoomFlats',
  h5: 'HDBDwellings_HDB5_RoomandExecutiveFlats', condo: 'CondominiumandOtherApartments', landed: 'LandedProperties',
};
const RESALE_GROUP = { '1 ROOM': 'h12', '2 ROOM': 'h12', '3 ROOM': 'h3', '4 ROOM': 'h4', '5 ROOM': 'h5', EXECUTIVE: 'h5', 'MULTI-GENERATION': 'h5' };
const RENT_GROUP = { '1-RM': 'h12', '2-RM': 'h12', '3-RM': 'h3', '4-RM': 'h4', '5-RM': 'h5', EXEC: 'h5' };
// A housing measure is scored only where the homes it can price house at least half of residents
// (the same bar as an area's overall coverage, MIN_COVERAGE in shared/model.js).
const MIN_PRICED_SHARE = 0.5;
const SQFT_PER_SQM = 10.7639;

const SGT = 8 * 3600e3;
const sgt = (d) => new Date(d.getTime() + SGT); // read with getUTC*
const monthOf = (d) => sgt(d).toISOString().slice(0, 7);
function shiftMonth(month, by) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}
const shiftQuarter = (q, by) => {
  const [y, n] = q.split('-Q').map(Number);
  const i = y * 4 + (n - 1) + by;
  return `${Math.floor(i / 4)}-Q${(i % 4) + 1}`;
};
/** Quarters are taken as published about a month after they end. */
const quarterPublished = (q, asOf) => {
  const [y, n] = q.split('-Q').map(Number);
  return new Date(Date.UTC(y, n * 3, 1) - SGT) <= new Date(asOf.getTime() - 30 * 24 * 3600e3);
};

// The working cache, or the committed starter copy (data/seed) when the cache has none.
const readCache = readCacheOrSeed;
async function writeCache(name, value) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.writeFile(path.join(CACHE_DIR, name), JSON.stringify(value));
}

async function datastore(id, { filters, fields, sort } = {}) {
  const out = [];
  for (let offset = 0; ; offset += 5000) {
    const q = new URLSearchParams({ resource_id: id, limit: '5000', offset: String(offset) });
    if (filters) q.set('filters', JSON.stringify(filters));
    if (fields) q.set('fields', fields);
    if (sort) q.set('sort', sort);
    const j = await getJSON(`${DATASTORE}?${q}`, { timeout: 60000, retries: 3 });
    const recs = j?.result?.records || [];
    out.push(...recs);
    if (recs.length < 5000) return out;
  }
}

// ---------- Population, and where it lives ----------
async function buildPopulation() {
  const recs = await datastore(SOURCES.population);
  const num = (v) => Number(v) || 0; // '-' means none
  const mixOf = (r) => Object.fromEntries(DWELLINGS.map((g) => [g, num(r[GHS_COLUMNS[g]])]));
  const areas = {};
  const mix = {};
  let total = null;
  let totalMix = null;
  for (const r of recs) {
    if (r.Number === 'Total') { total = num(r.Total); totalMix = mixOf(r); }
    const m = /^(.*) - Total$/.exec(r.Number);
    if (m) {
      const name = m[1].toUpperCase();
      areas[name] = num(r.Total);
      mix[name] = mixOf(r);
    }
  }
  if (!total || !totalMix || !Object.keys(areas).length) throw new Error('population table not recognised');
  return { source: 'General Household Survey 2025', total, areas, mix, totalMix };
}

// ---------- Series that change monthly or quarterly ----------
const SERIES_TTL = 12 * 60 * 60 * 1000;
let seriesPromise = null;

async function buildSeries() {
  const [population, rent, income, cpi, food, ppi, workplace, commute, hotelStats] = await Promise.all([
    buildPopulation(),
    datastore(SOURCES.rent, { fields: 'quarter,town,flat_type,median_rent' }),
    datastore(SOURCES.income),
    datastore(SOURCES.cpi, { filters: { DataSeries: 'All Items' } }),
    datastore(SOURCES.food),
    datastore(SOURCES.ppi),
    datastore(SOURCES.workplace),
    datastore(SOURCES.commute),
    datastore(SOURCES.hotelStats),
  ]);
  const ppiByQuarter = {};
  for (const r of ppi) {
    const cls = r.property_type === 'Landed' ? 'landed' : r.property_type === 'Non-Landed' ? 'condo' : null;
    const v = Number(r.index);
    if (cls && Number.isFinite(v)) (ppiByQuarter[r.quarter] ||= {})[cls] = v;
  }
  return {
    builtAt: new Date().toISOString(),
    population,
    rent: rent
      .map((r) => ({ quarter: r.quarter, town: r.town.trim(), group: RENT_GROUP[r.flat_type], rent: Number(r.median_rent) }))
      .filter((r) => r.group && Number.isFinite(r.rent)),
    income: Object.fromEntries(income.map((r) => [r.Dollar, Number(r.Median1)]).filter(([, v]) => Number.isFinite(v))),
    cpi: Object.fromEntries(Object.entries(cpi[0] || {}).filter(([k]) => /^\d{4}[A-Z][a-z]{2}$/.test(k)).map(([k, v]) => [k, Number(v)])),
    food: (() => {
      const years = {};
      for (const row of food) for (const [k, v] of Object.entries(row)) if (/^\d{4}$/.test(k) && Number.isFinite(Number(v))) years[k] = (years[k] || 0) + Number(v);
      // Only years where every category reported.
      return Object.fromEntries(Object.entries(years).filter(([y]) => food.every((row) => Number.isFinite(Number(row[y])))));
    })(),
    ppi: ppiByQuarter,
    people: peoplePresent(population, workplace, commute),
    hotelOccupancy: Object.fromEntries(Object.entries(hotelStats.find((r) => String(r.DataSeries).trim() === 'Average Hotel Occupancy Rate') || {})
      .filter(([k]) => /^\d{4}[A-Z][a-z]{2}$/.test(k)).map(([k, v]) => [k, Number(v)]).filter(([, v]) => Number.isFinite(v))),
  };
}

/**
 * People present in each planning area, at night and in weekday working hours (General Household
 * Survey 2025). At night, the residents. In working hours, the residents, less those who travel to
 * work, plus the residents who work in the area:
 *   day = residents − employed residents + those who work from home + employed residents working there
 * Small areas are grouped as 'Others' in the residence table; that group's employed residents are
 * shared among them by residents. Those who work from home are shared by area in proportion to the
 * employed residents who need no transport to work. Workers with no fixed workplace, or working
 * outside Singapore, are not placed. Non-residents (work-pass holders and visitors) are not in the
 * survey and are not counted.
 */
function peoplePresent(population, workplaceRows, commuteRows) {
  const n = (v) => Number(v) || 0;
  const up = (s) => String(s || '').trim().toUpperCase();
  const residents = population.areas;
  const work = {};
  let wfh = 0;
  for (const r of workplaceRows) {
    const k = up(r.Number);
    if (k === 'WORKS FROM HOME') wfh = n(r.Total);
    else if (residents[k] != null) work[k] = n(r.Total);
  }
  const employed = {};
  const noTransport = {};
  let othersEmployed = 0;
  let othersNoTransport = 0;
  for (const r of commuteRows) {
    const k = up(r.Number);
    if (k === 'TOTAL') continue;
    if (k === 'OTHERS') { othersEmployed = n(r.Total); othersNoTransport = n(r.NoTransportRequired); continue; }
    employed[k] = n(r.Total);
    noTransport[k] = n(r.NoTransportRequired);
  }
  const grouped = Object.keys(residents).filter((k) => employed[k] == null);
  const groupedResidents = grouped.reduce((t, k) => t + residents[k], 0);
  for (const k of grouped) {
    const share = groupedResidents ? residents[k] / groupedResidents : 0;
    employed[k] = othersEmployed * share;
    noTransport[k] = othersNoTransport * share;
  }
  const totalNoTransport = Object.values(noTransport).reduce((t, v) => t + v, 0);
  const day = {};
  for (const k of Object.keys(residents)) {
    const home = totalNoTransport ? (wfh * noTransport[k]) / totalNoTransport : 0;
    day[k] = Math.max(0, residents[k] - employed[k] + home + (work[k] || 0));
  }
  const sum = (o) => Object.values(o).reduce((t, v) => t + v, 0);
  return { night: { ...residents }, day, nightTotal: sum(residents), dayTotal: sum(day) };
}

export function getSeries() {
  if (!seriesPromise) {
    seriesPromise = (async () => {
      const cached = await readCache('series.json');
      if (cached?.population?.mix && cached.ppi && cached.people && cached.hotelOccupancy && Date.now() - new Date(cached.builtAt).getTime() < SERIES_TTL) return cached;
      try {
        const built = await buildSeries();
        await writeCache('series.json', built);
        console.log('[inputs] population, rents, income, CPI, price indices and food licences ready');
        return built;
      } catch (err) {
        console.warn(`[inputs] series refresh failed: ${err.message}`);
        if (cached?.population?.mix && cached.people) return cached;
        throw err;
      }
    })().catch((err) => { seriesPromise = null; throw err; });
    setTimeout(() => { seriesPromise = null; }, 6 * 60 * 60 * 1000).unref?.();
  }
  return seriesPromise;
}

// ---------- HDB resale, by month (complete months never change once past) ----------
const resaleMonths = new Map();
// (Prices are kept for the record of what was sold; the index scores rents, as private sale prices
// are not published without a key.)
async function resaleMonth(month, current) {
  if (resaleMonths.has(month)) return resaleMonths.get(month);
  const name = `hdb-resale-${month}.json`;
  const cached = await readCache(name);
  // A month two or more months back is complete; the last month may still be gaining records.
  const settled = month < shiftMonth(current, -1);
  if (cached?.sizes && (settled || Date.now() - new Date(cached.builtAt).getTime() < SERIES_TTL)) {
    resaleMonths.set(month, cached);
    return cached;
  }
  let recs;
  try {
    recs = await datastore(SOURCES.resale, { filters: { month }, fields: 'month,town,flat_type,resale_price,floor_area_sqm' });
  } catch (err) {
    if (cached) return cached; // an older copy (without floor areas) rather than nothing
    throw err;
  }
  const towns = {}; // town → group → prices
  const sizes = {}; // town → group → floor areas (m²)
  for (const r of recs) {
    const g = RESALE_GROUP[r.flat_type];
    const p = Number(r.resale_price);
    const a = Number(r.floor_area_sqm);
    if (g && Number.isFinite(p)) ((towns[r.town] ||= {})[g] ||= []).push(p);
    if (g && Number.isFinite(a) && a > 0) ((sizes[r.town] ||= {})[g] ||= []).push(a);
  }
  const value = { builtAt: new Date().toISOString(), month, towns, sizes };
  await writeCache(name, value);
  resaleMonths.set(month, value);
  return value;
}

/** HDB resale prices by town and flat group over the three complete months before `asOf`, and a year earlier. */
async function resaleAsOf(asOf) {
  const current = monthOf(asOf);
  const last = shiftMonth(current, -1);
  const window = [0, -1, -2].map((k) => shiftMonth(last, k));
  const before = window.map((m) => shiftMonth(m, -12));
  const months = await Promise.all([...window, ...before].map((m) => resaleMonth(m, current)));
  const pool = (list, field = 'towns') => {
    const out = { island: {}, towns: {} };
    for (const mo of list) {
      for (const [t, groups] of Object.entries(mo[field] || {})) {
        for (const [g, ps] of Object.entries(groups)) {
          ((out.towns[t] ||= {})[g] ||= []).push(...ps);
          (out.island[g] ||= []).push(...ps);
        }
      }
    }
    return out;
  };
  const now = pool(months.slice(0, 3));
  const then = pool(months.slice(3));
  const yoy = (a = [], b = []) => (a.length >= 30 && b.length >= 30 ? ((median(a) - median(b)) / median(b)) * 100 : null);
  const level = (ps = []) => (ps.length >= 10 ? median(ps) : null);
  const area = pool(months.slice(0, 3), 'sizes');
  const summarise = (nowG = {}, thenG = {}, sizeG = {}) => Object.fromEntries(HDB_GROUPS.map((g) => [g, {
    price: level(nowG[g]), yoy: yoy(nowG[g], thenG[g]), n: nowG[g]?.length ?? 0, size: level(sizeG[g]),
  }]));
  return {
    months: window.slice().reverse(),
    island: summarise(now.island, then.island, area.island),
    towns: Object.fromEntries(Object.keys(now.towns).map((t) => [t, summarise(now.towns[t], then.towns[t], area.towns[t])])),
  };
}

// ---------- Private housing (keyless: URA rentals by project, placed via OpenStreetMap) ----------
// URA publishes, without a key, the median monthly rent per square foot of every non-landed private
// project with rental contracts in the latest quarter, with its postal district. Each quarter is
// kept as it is first seen (ura-rentals-YYYY-Qn.json), since the dataset only holds the latest.
// Projects are placed by matching their names to named residential buildings and estates in
// OpenStreetMap; where OpenStreetMap carries a postcode, its postal district must agree, and a name
// found in places more than a kilometre apart is left unplaced.
const RENTALS_TTL = 12 * 60 * 60 * 1000;

// Postal sector (first two digits of a postcode) to URA postal district.
const DISTRICT_SECTORS = {
  1: '01 02 03 04 05 06', 2: '07 08', 3: '14 15 16', 4: '09 10', 5: '11 12 13', 6: '17', 7: '18 19', 8: '20 21',
  9: '22 23', 10: '24 25 26 27', 11: '28 29 30', 12: '31 32 33', 13: '34 35 36 37', 14: '38 39 40 41',
  15: '42 43 44 45', 16: '46 47 48', 17: '49 50 81', 18: '51 52', 19: '53 54 55 82', 20: '56 57', 21: '58 59',
  22: '60 61 62 63 64', 23: '65 66 67 68', 24: '69 70 71', 25: '72 73', 26: '77 78', 27: '75 76', 28: '79 80',
};
const SECTOR_DISTRICT = {};
for (const [d, list] of Object.entries(DISTRICT_SECTORS)) for (const sct of list.split(' ')) SECTOR_DISTRICT[sct] = Number(d);
const districtOf = (postcode) => (/^\d{6}$/.test(postcode || '') ? SECTOR_DISTRICT[postcode.slice(0, 2)] ?? null : null);
const projectKey = (name) => String(name).toUpperCase().replace(/@/g, ' AT ').replace(/[^A-Z0-9 ]/g, '').replace(/\bTHE\b/g, '').replace(/\s+/g, ' ').trim();

let rentalsChecked = 0;
/** Fetch the URA rentals dataset and keep its quarter, at most every twelve hours. */
async function refreshRentals() {
  if (Date.now() - rentalsChecked < RENTALS_TTL) return;
  rentalsChecked = Date.now();
  try {
    const recs = await datastore(SOURCES.rentals);
    const byQuarter = {};
    for (const r of recs) {
      const median = Number(r.median) * SQFT_PER_SQM; // $ per square foot a month → per square metre
      const contracts = Number(r.rental_contracts);
      if (r.qtr && r.project_name && Number.isFinite(median) && contracts > 0) {
        (byQuarter[r.qtr] ||= []).push([r.project_name, Number(r.postal_district), median, contracts]);
      }
    }
    for (const [quarter, projects] of Object.entries(byQuarter)) {
      const name = `ura-rentals-${quarter}.json`;
      if (!(await readCache(name))?.psm) await writeCache(name, { builtAt: new Date().toISOString(), quarter, psm: true, projects });
    }
  } catch (err) {
    console.warn(`[inputs] URA rentals refresh failed: ${err.message}`);
  }
}

/** Quarters of URA rentals held in the cache or the seed. */
async function rentalQuarters() {
  const found = new Set();
  for (const dir of [CACHE_DIR, SEED_DIR]) {
    try {
      for (const n of await fs.readdir(dir)) { const m = /^ura-rentals-(\d{4}-Q\d)\.json$/.exec(n); if (m) found.add(m[1]); }
    } catch { /* no such folder */ }
  }
  return [...found].sort();
}

/** A weighted median of [value, weight] pairs. */
function weightedMedian(pairs) {
  const s = pairs.filter(([, w]) => w > 0).sort((a, b) => a[0] - b[0]);
  const total = s.reduce((t, [, w]) => t + w, 0);
  let acc = 0;
  for (const [v, w] of s) { acc += w; if (acc >= total / 2) return v; }
  return null;
}

// An area's own private rent is used where its placed projects carry at least this many contracts.
const MIN_AREA_CONTRACTS = 20;

/**
 * Private non-landed rent per square metre a month, island-wide and by planning area, for the latest
 * quarter published by `asOf`: the median of project medians, weighted by rental contracts.
 */
async function privateAsOf(stat, asOf) {
  await refreshRentals();
  const quarter = (await rentalQuarters()).filter((q) => quarterPublished(q, asOf)).pop();
  if (!quarter) return null;
  const { projects } = await readCache(`ura-rentals-${quarter}.json`);
  const places = new Map();
  try {
    for (const [name, lon, lat, postcode] of (await getOsmLayer('residential')).places) {
      const k = projectKey(name);
      if (!places.has(k)) places.set(k, []);
      places.get(k).push({ lon, lat, district: districtOf(postcode) });
    }
  } catch (err) {
    console.warn(`[inputs] OpenStreetMap residential names unavailable: ${err.message}`);
  }
  const byArea = {};
  let placed = 0;
  let placedContracts = 0;
  let contracts = 0;
  for (const [name, district, psm, n] of projects) {
    contracts += n;
    let cands = places.get(projectKey(name)) || [];
    const agreeing = cands.filter((c) => c.district === district);
    cands = agreeing.length ? agreeing : cands.filter((c) => c.district == null);
    if (!cands.length) continue;
    const lon = cands.reduce((t, c) => t + c.lon, 0) / cands.length;
    const lat = cands.reduce((t, c) => t + c.lat, 0) / cands.length;
    if (cands.some((c) => haversine(lat, lon, c.lat, c.lon) > 1000)) continue; // the name is used in more than one place
    const ai = locate(stat.areas, lon, lat);
    if (ai < 0) continue;
    (byArea[stat.areas[ai].name] ||= []).push([psm, n]);
    placed += 1;
    placedContracts += n;
  }
  const areas = {};
  for (const [name, list] of Object.entries(byArea)) {
    if (list.reduce((t, [, n]) => t + n, 0) >= MIN_AREA_CONTRACTS) areas[name] = weightedMedian(list);
  }
  return {
    quarter,
    island: weightedMedian(projects.map(([, , psm, n]) => [psm, n])),
    areas,
    matched: { projects: placed, of: projects.length, contracts: placedContracts, ofContracts: contracts },
  };
}

// ---------- As-of rules for the published series ----------
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** CPI for month M is released between about the 23rd and 25th of M+1: taken as known from the 26th. */
function cpiAsOf(cpi, asOf) {
  const d = sgt(asOf);
  let month = shiftMonth(monthOf(asOf), d.getUTCDate() >= 26 ? -1 : -2);
  for (let i = 0; i < 6; i += 1, month = shiftMonth(month, -1)) {
    const [y, m] = month.split('-').map(Number);
    const v = cpi[`${y}${MON[m - 1]}`];
    if (Number.isFinite(v)) return { value: v, month };
  }
  return null;
}

/** Household income for year Y is released in mid-February of Y+1: taken as known from March. */
function incomeAsOf(income, asOf) {
  const d = sgt(asOf);
  for (let y = d.getUTCFullYear() - (d.getUTCMonth() >= 2 ? 1 : 2); y > d.getUTCFullYear() - 6; y -= 1) {
    if (Number.isFinite(income[y])) return { value: income[y], year: y };
  }
  return null;
}

/** Licensed food establishments for year Y are released by mid Y+1: taken as known from July. */
function foodAsOf(food, asOf) {
  const d = sgt(asOf);
  for (let y = d.getUTCFullYear() - (d.getUTCMonth() >= 6 ? 1 : 2); y > d.getUTCFullYear() - 6; y -= 1) {
    if (Number.isFinite(food[y])) return { value: food[y], year: y };
  }
  return null;
}

/** HDB median rents by town and flat group, for the latest quarter published by `asOf`. */
function rentAsOf(rent, asOf) {
  const quarters = [...new Set(rent.map((r) => r.quarter))].filter((q) => quarterPublished(q, asOf)).sort();
  const quarter = quarters[quarters.length - 1];
  if (!quarter) return null;
  const towns = {};
  const island = {};
  for (const r of rent.filter((x) => x.quarter === quarter)) {
    ((towns[r.town] ||= {})[r.group] ||= []).push(r.rent);
    (island[r.group] ||= []).push(r.rent);
  }
  const med = (o) => Object.fromEntries(Object.entries(o).map(([g, v]) => [g, median(v)]));
  return { quarter, island: med(island), towns: Object.fromEntries(Object.entries(towns).map(([t, o]) => [t, med(o)])) };
}

/** Private home price index change on a year earlier, landed and non-landed, as published by `asOf`. */
function ppiAsOf(ppi, asOf) {
  const quarters = Object.keys(ppi).filter((q) => quarterPublished(q, asOf)).sort();
  for (let i = quarters.length - 1; i >= 0; i -= 1) {
    const q = quarters[i];
    const prev = ppi[shiftQuarter(q, -4)];
    if (prev?.condo && prev?.landed && ppi[q].condo && ppi[q].landed) {
      return { quarter: q, condo: (ppi[q].condo / prev.condo - 1) * 100, landed: (ppi[q].landed / prev.landed - 1) * 100 };
    }
  }
  return null;
}

/** Resident-weighted mean over dwelling groups; null unless the groups with a value house half of residents. */
function weighted(mix, valueOf, out = null) {
  const total = DWELLINGS.reduce((s, g) => s + (mix?.[g] || 0), 0);
  if (!total) return null;
  let num = 0;
  let covered = 0;
  for (const g of DWELLINGS) {
    const w = (mix[g] || 0) / total;
    const v = w ? valueOf(g) : null;
    if (w && v != null && Number.isFinite(v)) { num += w * v; covered += w; }
  }
  if (out) out.share = covered;
  return covered >= MIN_PRICED_SHARE ? num / covered : null;
}

/**
 * Housing, cost-of-living and food-licence inputs as published on `asOf`, for the city and for each
 * planning area. Every housing measure is weighted by where residents live: HDB flats by size,
 * condominiums and other apartments, and landed homes.
 */
export async function housingAsOf(asOf = new Date(), stat = null) {
  const warn = (what) => (err) => { console.warn(`[inputs] ${what}: ${err.message}`); return null; };
  const [series, resale, priv] = await Promise.all([
    getSeries(),
    resaleAsOf(asOf).catch(warn('resale')),
    stat ? privateAsOf(stat, asOf).catch(warn('private housing')) : null,
  ]);
  const income = incomeAsOf(series.income, asOf);
  const rent = rentAsOf(series.rent, asOf);
  const cpi = cpiAsOf(series.cpi, asOf);
  const food = foodAsOf(series.food, asOf);
  const ppi = ppiAsOf(series.ppi, asOf);
  const monthly = income?.value ?? null;

  // HDB town for a planning area, if there is one.
  const areaTown = {};
  for (const t of new Set([...Object.keys(resale?.towns || {}), ...Object.keys(rent?.towns || {})])) {
    for (const a of townToAreas(t)) (areaTown[a] ||= new Set()).add(t);
  }
  const fromTown = (area, table, pick) => {
    for (const t of areaTown[area] || []) { const v = pick(table?.[t]); if (v != null) return v; }
    return null;
  };

  // Rent per square metre a month in each dwelling group, for an area or island-wide. HDB: the median
  // rent of the flat size in its town over the median floor area of that size resold there (island-
  // wide where the town has fewer than ten resales). Condominiums and apartments: URA rentals.
  // Landed homes: no published rent, so they are left unpriced.
  const hdbPsm = (area, g) => {
    const rentG = (area && fromTown(area, rent?.towns, (x) => x?.[g])) ?? rent?.island?.[g] ?? null;
    const size = (area && fromTown(area, resale?.towns, (x) => x?.[g]?.size)) ?? resale?.island?.[g]?.size ?? null;
    return rentG != null && size ? rentG / size : null;
  };
  const psm = (area) => (g) => (HDB_GROUPS.includes(g)
    ? hdbPsm(area, g)
    : g === 'condo' ? (area && priv?.areas?.[area]) ?? priv?.island ?? null : null);
  const change = (area) => (g) => (HDB_GROUPS.includes(g)
    ? (area && fromTown(area, resale?.towns, (x) => x?.[g]?.yoy)) ?? resale?.island?.[g]?.yoy ?? null
    : ppi?.[g] ?? null);

  // Every home is priced at one size, that of the most common home (the HDB flat size housing the
  // most residents, by its median floor area in resales), so rents compare across kinds of home.
  const { mix, totalMix } = series.population;
  const commonGroup = HDB_GROUPS.reduce((a, b) => ((totalMix[b] || 0) > (totalMix[a] || 0) ? b : a));
  const standardSize = resale?.island?.[commonGroup]?.size ?? null;

  const measure = (m, area) => {
    const priced = {};
    const r = standardSize ? weighted(m, psm(area), priced) : null;
    return {
      rti: r != null && monthly ? ((r * standardSize) / monthly) * 100 : null,
      rtiPriced: priced.share != null ? Math.round(priced.share * 1000) / 10 : null, // % of residents whose homes are priced
      rpi: weighted(m, change(area)),
    };
  };

  const city = measure(totalMix, null);
  const areas = {};
  for (const [name, m] of Object.entries(mix)) areas[name] = measure(m, name);

  return {
    asOf: asOf.toISOString(),
    ...city,
    cpi: cpi?.value ?? null,
    licensed: food?.value ?? null,
    areas,
    basis: {
      hdbResaleMonths: resale?.months ?? null,
      hdbRentQuarter: rent?.quarter ?? null,
      hdbRentPsm: Object.fromEntries(HDB_GROUPS.map((g) => [g, hdbPsm(null, g)])),
      standardHome: standardSize ? { group: commonGroup, sqm: standardSize } : null,
      privateRentQuarter: priv?.quarter ?? null,
      privateRentPsm: priv?.island ?? null,
      privateMatched: priv?.matched ?? null,
      privateIndexQuarter: ppi?.quarter ?? null,
      privateIndexChange: ppi ? { condo: ppi.condo, landed: ppi.landed } : null,
      incomeYear: income?.year ?? null, income: income?.value ?? null,
      cpiMonth: cpi?.month ?? null, foodYear: food?.year ?? null,
    },
  };
}

// ---------- Opening hours (OpenStreetMap) ----------
const HOURS_TTL = 7 * 24 * 60 * 60 * 1000;
const SLOTS = 96; // quarter hours
// Every place to eat or drink that OpenStreetMap gives opening hours for (the 'food' selector in
// osmfile.js; this QL is its Overpass fallback).
export const FOOD_QUERY = '[out:json][timeout:180];area["ISO3166-1"="SG"][admin_level=2]->.sg;'
  + 'nwr["amenity"~"^(restaurant|fast_food|cafe|food_court|bar|pub|ice_cream|biergarten)$"]["opening_hours"](area.sg);out center tags;';

// Public- and school-holiday rules are dropped: the library has no Singapore calendar, and the
// index does not apply holiday hours.
function stripHolidays(v) {
  return v.split(';').map((r) => r.trim())
    .filter((r) => r && !/^(PH|SH)(\s|$)/.test(r))
    .map((r) => r.replace(/\b(PH|SH)\s*,\s*/g, '').replace(/\s*,\s*(PH|SH)\b/g, ''))
    .join('; ');
}

/** A week (Monday first) of quarter-hour open states for one place, or null if unreadable. */
function weekOf(value) {
  let oh;
  try { oh = new OpeningHours(stripHolidays(value)); } catch { return null; }
  const monday = Date.UTC(2026, 0, 5) - SGT; // Mon 5 Jan 2026, 00:00 SGT (no public holiday)
  const week = new Uint8Array(7 * SLOTS);
  try {
    for (let i = 0; i < week.length; i += 1) week[i] = oh.getState(new Date(monday + i * 15 * 60e3 + 7.5 * 60e3)) ? 1 : 0;
  } catch { return null; }
  return week;
}

async function buildHours(stat, google) {
  const places = await osmElements('food', FOOD_QUERY);
  const sum = (n) => ({ open: new Float64Array(7 * SLOTS), n });
  const city = sum(0);
  const byArea = {};
  // Google Maps' weekly hours for the places OpenStreetMap does not have (scripts/gmaps-hours.js),
  // as open counts by quarter hour of the week.
  const add = (to, g) => { to.n += g.n; for (let i = 0; i < to.open.length; i += 1) to.open[i] += g.open[i] || 0; };
  if (google?.city?.n) {
    add(city, google.city);
    for (const [name, g] of Object.entries(google.areas || {})) add(byArea[name] ||= sum(0), g);
  }
  let unreadable = 0;
  for (const p of places) {
    const week = weekOf(p.tags.opening_hours);
    if (!week) { unreadable += 1; continue; }
    const lat = p.lat ?? p.center?.lat;
    const lon = p.lon ?? p.center?.lon;
    city.n += 1;
    for (let i = 0; i < week.length; i += 1) city.open[i] += week[i];
    const ai = lat != null ? locate(stat.areas, lon, lat) : -1;
    if (ai >= 0) {
      const a = (byArea[stat.areas[ai].name] ||= sum(0));
      a.n += 1;
      for (let i = 0; i < week.length; i += 1) a.open[i] += week[i];
    }
  }
  // Shares in whole percent, Monday first: share[weekday][slot].
  const shares = (s) => Array.from({ length: 7 }, (_, d) => Array.from({ length: SLOTS }, (_, k) => Math.round((s.open[d * SLOTS + k] / s.n) * 1000) / 10));
  return {
    builtAt: new Date().toISOString(),
    query: FOOD_QUERY,
    google: google?.updatedAt ?? null,
    googlePlaces: google?.city?.n ?? 0,
    places: city.n,
    unreadable,
    city: shares(city),
    areas: Object.fromEntries(Object.entries(byArea).filter(([, s]) => s.n >= 15).map(([name, s]) => [name, { n: s.n, share: shares(s) }])),
  };
}

let hoursPromise = null;
export function getHours(stat) {
  if (!hoursPromise) {
    hoursPromise = (async () => {
      const cached = await readCache('hours.json');
      const google = await readCacheOrSeed('gmaps-hours.json');
      if (cached?.query === FOOD_QUERY && cached.google === (google?.updatedAt ?? null) && Date.now() - new Date(cached.builtAt).getTime() < HOURS_TTL) return cached;
      try {
        const built = await buildHours(stat, google);
        await writeCache('hours.json', built);
        console.log(`[inputs] opening hours ready: ${built.places} food places, ${built.googlePlaces} of them from Google Maps (${built.unreadable} unreadable)`);
        return built;
      } catch (err) {
        console.warn(`[inputs] opening hours refresh failed: ${err.message}`);
        return cached;
      }
    })();
    setTimeout(() => { hoursPromise = null; }, 24 * 60 * 60 * 1000).unref?.();
  }
  return hoursPromise;
}

// ---------- Where each HDB car park is ----------
// The live availability feed gives car park numbers only; HDB's car park register gives each one's
// position, which places it in a planning area.
const CARPARKS_TTL = 30 * 24 * 60 * 60 * 1000;
let carparksPromise = null;
export function getCarparkAreas(stat) {
  if (!carparksPromise) {
    carparksPromise = (async () => {
      const cached = await readCache('carparks.json');
      if (cached && Date.now() - new Date(cached.builtAt).getTime() < CARPARKS_TTL) return cached;
      try {
        const areas = {};
        for (const r of await datastore(SOURCES.carparks)) {
          const x = Number(r.x_coord);
          const y = Number(r.y_coord);
          if (!r.car_park_no || !Number.isFinite(x) || !Number.isFinite(y)) continue;
          const { lat, lon } = svy21ToWGS84(y, x);
          const ai = locate(stat.areas, lon, lat);
          if (ai >= 0) areas[r.car_park_no.trim()] = stat.areas[ai].name;
        }
        if (!Object.keys(areas).length) throw new Error('no car parks placed');
        const built = { builtAt: new Date().toISOString(), areas };
        await writeCache('carparks.json', built);
        console.log(`[inputs] ${Object.keys(areas).length} HDB car parks placed in planning areas`);
        return built;
      } catch (err) {
        console.warn(`[inputs] car park register refresh failed: ${err.message}`);
        if (cached) return cached;
        return null;
      }
    })();
    setTimeout(() => { carparksPromise = null; }, 24 * 60 * 60 * 1000).unref?.();
  }
  return carparksPromise;
}

// ---------- Hotel guests (visitors, who are not in the household survey) ----------
// Every licensed hotel's rooms (Hotels Licensing Board register), placed in its planning area, times
// the island's average hotel occupancy rate for the latest month published: occupied rooms, counted
// as one guest each (a floor: no source gives guests per room).
const HOTELS_TTL = 30 * 24 * 60 * 60 * 1000;
let hotelsPromise = null;
async function getHotelRooms(stat) {
  if (!hotelsPromise) {
    hotelsPromise = (async () => {
      const cached = await readCache('hotels.json');
      if (cached && Date.now() - new Date(cached.builtAt).getTime() < HOTELS_TTL) return cached;
      try {
        const poll = await getJSON(`https://api-open.data.gov.sg/v1/public/api/datasets/${SOURCES.hotels}/poll-download`, { timeout: 30000, retries: 3 });
        if (!poll?.data?.url) throw new Error('no download URL');
        const geo = await getJSON(poll.data.url, { timeout: 120000, retries: 2 });
        const areas = {};
        let rooms = 0;
        let hotels = 0;
        for (const f of geo.features || []) {
          const n = Number(f.properties?.TOTALROOMS);
          const [lon, lat] = f.geometry?.coordinates || [];
          if (!(n > 0) || lat == null) continue;
          hotels += 1;
          rooms += n;
          const ai = locate(stat.areas, lon, lat);
          if (ai >= 0) areas[stat.areas[ai].name] = (areas[stat.areas[ai].name] || 0) + n;
        }
        if (!hotels) throw new Error('no hotels in the register');
        const built = { builtAt: new Date().toISOString(), hotels, rooms, areas };
        await writeCache('hotels.json', built);
        console.log(`[inputs] ${hotels} hotels, ${rooms} rooms placed`);
        return built;
      } catch (err) {
        console.warn(`[inputs] hotel register refresh failed: ${err.message}`);
        return cached ?? null;
      }
    })();
    setTimeout(() => { hotelsPromise = null; }, 24 * 60 * 60 * 1000).unref?.();
  }
  return hotelsPromise;
}

/** Hotel statistics for month M are released around the 11th of M+2: taken as known from the 15th. */
function hotelOccupancyAsOf(occupancy, asOf) {
  const d = sgt(asOf);
  let month = shiftMonth(monthOf(asOf), d.getUTCDate() >= 15 ? -2 : -3);
  for (let i = 0; i < 6; i += 1, month = shiftMonth(month, -1)) {
    const [y, m] = month.split('-').map(Number);
    const v = occupancy?.[`${y}${MON[m - 1]}`];
    if (Number.isFinite(v)) return { rate: v, month };
  }
  return null;
}

async function visitorsAsOf(stat, asOf) {
  const [series, hotels] = await Promise.all([getSeries(), getHotelRooms(stat)]);
  const occ = hotelOccupancyAsOf(series.hotelOccupancy, asOf);
  if (!occ || !hotels) return null;
  const share = occ.rate / 100;
  return {
    month: occ.month,
    occupancy: occ.rate,
    rooms: hotels.rooms,
    total: Math.round(hotels.rooms * share),
    areas: Object.fromEntries(Object.entries(hotels.areas).map(([k, n]) => [k, Math.round(n * share)])),
  };
}

// ---------- Hawker centres: every stall, and the days each centre is closed ----------
// NEA's register of all government hawker centres: cooked-food and market stalls, position, and the
// dates each centre closes for its quarterly cleaning or for repairs and works.
const HAWKERS_TTL = 24 * 60 * 60 * 1000;
let hawkersPromise = null;
const dmy = (s) => {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim());
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
};
export function getHawkerCentres(stat) {
  if (!hawkersPromise) {
    hawkersPromise = (async () => {
      const cached = await readCache('hawker-centres.json');
      if (cached && Date.now() - new Date(cached.builtAt).getTime() < HAWKERS_TTL) return cached;
      try {
        const centres = [];
        for (const r of await datastore(SOURCES.hawkerCentres)) {
          const lat = Number(r.latitude_hc);
          const lon = Number(r.longitude_hc);
          if (!/^existing/i.test(r.status || '') || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          const closed = [];
          for (const q of ['q1', 'q2', 'q3', 'q4']) {
            const a = dmy(r[`${q}_cleaningstartdate`]);
            const b = dmy(r[`${q}_cleaningenddate`]);
            if (a && b) closed.push([a, b, 'cleaning']);
          }
          const wa = dmy(r.other_works_startdate);
          const wb = dmy(r.other_works_enddate);
          if (wa && wb) closed.push([wa, wb, String(r.remarks_other_works || 'works').slice(0, 60)]);
          const ai = locate(stat.areas, lon, lat);
          centres.push({
            name: r.name, lon, lat, area: ai >= 0 ? stat.areas[ai].name : null,
            food: Number(r.no_of_food_stalls) || 0, market: Number(r.no_of_market_stalls) || 0, closed,
          });
        }
        if (!centres.length) throw new Error('no hawker centres');
        const built = { builtAt: new Date().toISOString(), centres };
        await writeCache('hawker-centres.json', built);
        console.log(`[inputs] ${centres.length} hawker centres, ${centres.reduce((t, c) => t + c.food, 0)} cooked-food stalls`);
        return built;
      } catch (err) {
        console.warn(`[inputs] hawker centre register refresh failed: ${err.message}`);
        return cached ?? null;
      }
    })();
    setTimeout(() => { hawkersPromise = null; }, 6 * 60 * 60 * 1000).unref?.();
  }
  return hawkersPromise;
}

/** Everything compute.js needs beyond the live feeds and the structural register, as of `asOf`. */
export async function getInputs(stat, asOf = new Date()) {
  const [series, housing, hours, carparks, visitors, hawkers] = await Promise.all([
    getSeries(), housingAsOf(asOf, stat), getHours(stat), getCarparkAreas(stat), visitorsAsOf(stat, asOf).catch(() => null),
    getHawkerCentres(stat),
  ]);
  return {
    population: series.population,
    people: series.people,
    housing,
    hours,
    carparkAreas: carparks?.areas ?? null, // HDB car park number → planning area
    visitors, // hotel guests: { month, occupancy, total, areas: { NAME: n } }
    hawkers: hawkers?.centres ?? null, // NEA hawker centres: [{ name, area, food, market, closed: [[from, to, why]] }]
    // Work-permit holders sleeping in dormitories (server/dormitories.js): { total, areas: { NAME: n } }
    dormitories: stat.totals?.dormitories
      ? { total: stat.totals.dormitories.people, areas: Object.fromEntries(stat.areas.map((x) => [x.name, x.dormitoryPeople || 0])) }
      : null,
  };
}
