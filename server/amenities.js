// Everyday destinations near home: parks and park connectors, GP clinics and polyclinics, groceries
// (supermarkets and wet markets) and primary schools, as points ([lon, lat, ...], WGS84) to walk to.
//
// Each category joins an official register with OpenStreetMap, because no keyless register is both
// complete and current:
//   parks        NParks Parks and Nature Reserves polygons and public OpenStreetMap parks and nature
//                reserves, as points every 50 m along their edges (people walk to the edge, not the
//                middle); NParks park connector loops and OpenStreetMap ways named as park connectors,
//                every 50 m along them. The URA Master Plan land-use parks are added by parkTargets().
//   clinics      MOH CHAS clinics (medical licences only; the register stops in September 2021), the
//                MOH list of Public Health Preparedness Clinics (February 2025) and OpenStreetMap
//                doctors and clinics that neither list has. MOH counts 2,777 GP clinics (2025): many
//                are corporate, aesthetic or hospital clinics that neither list carries.
//   polyclinics  OpenStreetMap polyclinics that are open (not under construction): 28, as MOH counts
//                at the end of February 2026.
//   groceries    OpenStreetMap supermarkets and NEA supermarket licences (the list stops short of
//                NEA's 718 licensed supermarkets in 2025); wet markets in NEA hawker centres (market
//                stalls > 0, less any closed for redevelopment) and other OpenStreetMap marketplaces.
//   schools      every MOE primary school (and P1-S4 school), placed by its postcode or name.
//
// Registers without coordinates are placed by postcode, then by block and street, on OpenStreetMap
// addresses, and failing those by the public Nominatim geocoder (one request a second). A register
// entry that cannot be placed is left out and counted. Duplicates across sources are one entry when
// they share a postcode or lie within 50 m (75 m for supermarkets) and their names agree.

import fs from 'node:fs/promises';
import path from 'node:path';
import { osmElements } from './osm.js';
import { CACHE_DIR, readCacheOrSeed } from './seed.js';
import { svy21ToWGS84, toPolygons } from './geo.js';

const FILE = 'amenities.json';
const TTL = 30 * 24 * 60 * 60 * 1000;
const VERSION = 1;
const UA = { 'User-Agent': 'livability-index/1.0', Accept: 'application/json' };
const STEP_M = 50; // spacing of points along park edges and connectors
const SNAP_M = 20; // one point per cell of this size: overlapping edges from two sources count once
const KX = 111320 * Math.cos((1.35 * Math.PI) / 180); // metres per degree of longitude in Singapore
const KY = 110574; // metres per degree of latitude
const SG_BOX = [103.55, 1.15, 104.1, 1.48];

export const SOURCES = {
  nparksParks: 'd_77d7ec97be83d44f61b85454f844382f', // NParks Parks and Nature Reserves (polygons)
  parkConnectors: 'd_a69ef89737379f231d2ae93fd1c5707f', // NParks Park Connector Loop (lines)
  chas: 'd_548c33ea2d99e29ec63a7cc9edcccedc', // MOH CHAS Clinics (points, Sept 2021)
  phpc: 'd_c5d9b8fd490a8473c563f5e6b221585f', // MOH Public Health Preparedness Clinics (table, Feb 2025)
  supermarkets: 'd_11edd0117280c5776651d7891114c88c', // NEA List of Supermarket Licences (table)
  hawkerCentres: 'd_bda4baa634dd1cc7a6c7cad5f19e2d68', // NEA Dates of Hawker Centres Closure (table, with stalls and coordinates)
  schools: 'd_688b934f82c1059ed0a6993d2a829089', // MOE General Information of Schools (table)
  landUse: 'd_a8c3546b26712e35021f3a681d0353ae', // URA Master Plan 2025 Land Use (read by parkTargets, downloaded elsewhere)
};

// ---------- Small helpers ----------

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const r5 = (x) => Math.round(x * 1e5) / 1e5;
const dist = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);
const inSG = (p) => p && p[0] > SG_BOX[0] && p[0] < SG_BOX[2] && p[1] > SG_BOX[1] && p[1] < SG_BOX[3];
const pc6 = (v) => { const s = String(v ?? '').trim(); return /^\d{5,6}$/.test(s) ? s.padStart(6, '0') : null; };

async function fetchJSON(url, { timeout = 120000, retries = 3 } = {}) {
  let last;
  for (let i = 0; i <= retries; i += 1) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(timeout) });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} for ${url}`), { status: res.status });
      return await res.json();
    } catch (err) {
      last = err;
      if (i < retries) await pause(err.status === 429 ? 10000 * (i + 1) : 2000 * (i + 1));
    }
  }
  throw last;
}

// data.gov.sg rate-limits bursts: one call every few seconds.
async function dataset(id) {
  const poll = await fetchJSON(`https://api-open.data.gov.sg/v1/public/api/datasets/${id}/poll-download`, { timeout: 30000 });
  if (!poll?.data?.url) throw new Error(`no download URL for ${id}`);
  await pause(3000);
  const geo = await fetchJSON(poll.data.url, { timeout: 300000 });
  await pause(3000);
  return geo;
}
async function table(id) {
  const j = await fetchJSON(`https://data.gov.sg/api/action/datastore_search?resource_id=${id}&limit=10000`, { timeout: 60000 });
  const recs = j?.result?.records;
  if (!recs?.length) throw new Error(`no records for ${id}`);
  await pause(3000);
  return recs;
}

/** Attributes of an OneMap-style KML export, held in an HTML table in properties.Description. */
function kmlAttributes(props) {
  if (!props?.Description) return props || {};
  const out = {};
  for (const m of props.Description.matchAll(/<th>(\w+)<\/th>\s*<td>([^<]*)<\/td>/g)) out[m[1]] = m[2].trim();
  return out;
}

// Names compared without their generic words, so "Acumed Medical Group" and "ACUMED MEDICAL
// GROUP PTE LTD" agree and two different clinics in one mall do not.
const GENERIC = new Set(['CLINIC', 'CLINICS', 'MEDICAL', 'CENTRE', 'CENTER', 'SURGERY', 'FAMILY', 'PTE', 'LTD', 'THE', 'AND', 'GROUP', 'HEALTH', 'HEALTHCARE',
  'DR', 'DRS', 'PRACTICE', 'GP', 'SINGAPORE', 'SUPERMARKET', 'SUPERMART', 'MART', 'CO', 'OPERATIVE', 'LIMITED', 'S', 'PL', 'LLP', 'TRADING', 'MARKET', 'BLK', 'BLOCK']);
const tokens = (s) => String(s || '').toUpperCase().replace(/['’.]/g, '').split(/[^A-Z0-9]+/).filter(Boolean);
function sameName(a, b) {
  const ta = tokens(a).filter((t) => !GENERIC.has(t));
  const tb = tokens(b).filter((t) => !GENERIC.has(t));
  if (!ta.length || !tb.length) return !ta.length && !tb.length;
  const sb = new Set(tb);
  const common = ta.filter((t) => sb.has(t)).length;
  if (common / Math.min(ta.length, tb.length) >= 0.5) return true;
  // Run-together names: "RafflesMedical" and "Raffles Medical (Holland Village)".
  const [short, long] = ta.length <= tb.length ? [ta, tokens(b).join('')] : [tb, tokens(a).join('')];
  return short.every((t) => t.length >= 4 && long.includes(t));
}

/** Points within `r` metres of a place, on a grid. */
function pointGrid(items, at = (x) => x, cell = 0.001) {
  const grid = new Map();
  for (const it of items) {
    const p = at(it);
    const k = `${Math.floor(p[0] / cell)}:${Math.floor(p[1] / cell)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(it);
  }
  return (p, r) => {
    const out = [];
    const n = Math.ceil(r / (cell * KY));
    const ci = Math.floor(p[0] / cell);
    const cj = Math.floor(p[1] / cell);
    for (let i = ci - n; i <= ci + n; i += 1) {
      for (let j = cj - n; j <= cj + n; j += 1) {
        for (const it of grid.get(`${i}:${j}`) || []) if (dist(at(it), p) <= r) out.push(it);
      }
    }
    return out;
  };
}

/** Points every `step` metres along a line of [lon, lat], ends included. */
function along(line, step = STEP_M) {
  const out = [line[0]];
  let carry = 0;
  for (let i = 1; i < line.length; i += 1) {
    const a = line[i - 1];
    const b = line[i];
    const d = dist(a, b);
    let t = step - carry;
    while (t < d) { out.push([a[0] + ((b[0] - a[0]) * t) / d, a[1] + ((b[1] - a[1]) * t) / d]); t += step; }
    carry = (carry + d) % step;
  }
  out.push(line[line.length - 1]);
  return out;
}

/** One point per SNAP_M cell, rounded, tagged with `kind`; `seen` is shared across calls. */
function snapInto(out, seen, points, kind) {
  const cx = SNAP_M / KX;
  const cy = SNAP_M / KY;
  for (const p of points) {
    if (!inSG(p)) continue;
    const k = `${Math.round(p[0] / cx)}:${Math.round(p[1] / cy)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(kind ? [r5(p[0]), r5(p[1]), kind] : [r5(p[0]), r5(p[1])]);
  }
}

const ringsOf = (geometry) => toPolygons(geometry).flatMap((poly) => poly);
const linesOf = (geometry) => (geometry.type === 'LineString' ? [geometry.coordinates] : geometry.type === 'MultiLineString' ? geometry.coordinates : []);

// ---------- Parks from the URA Master Plan land-use layer ----------

// Land zoned PARK and BEACH AREA. OPEN SPACE is left out: it is mostly green buffers and reserves
// (only 30 of its 769 parcels touch an NParks park); the nature reserves zoned as open space come in
// through NParks's own polygons instead.
const PARK_LAND = /^(PARK|BEACH AREA)$/;
const CONFIRM_M = 30;

/**
 * Points every 50 m along the edges of the parks the Master Plan 2025 zones (land use PARK and
 * BEACH AREA). The Master Plan includes parks not yet built: given `confirmWith` (the `parks`
 * points of getAmenities(), the edges of parks that exist), a parcel is kept only if one of those
 * points lies inside it or within 30 m of its edge. `stats`, if given, receives the counts.
 */
export function parkTargets(landUseGeo, { confirmWith = null, stats = null } = {}) {
  const near = confirmWith ? pointGrid(confirmWith.filter((p) => p[2] !== 'c')) : null;
  const ringHas = (ring, lon, lat) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  const out = [];
  const seen = new Set();
  let parcels = 0;
  let kept = 0;
  for (const f of landUseGeo.features) {
    if (!f.geometry || !PARK_LAND.test(f.properties?.LU_DESC || '')) continue;
    parcels += 1;
    const polys = toPolygons(f.geometry);
    const edge = polys.flatMap((poly) => along(poly[0]));
    if (near) {
      let ok = edge.some((p) => near(p, CONFIRM_M).length);
      if (!ok) {
        // An existing park wholly inside the parcel: test the confirming points in its box.
        const xs = edge.map((p) => p[0]);
        const ys = edge.map((p) => p[1]);
        const c = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
        const r = Math.max(dist(c, [Math.min(...xs), Math.min(...ys)]), 1);
        ok = near(c, r).some((p) => polys.some((poly) => ringHas(poly[0], p[0], p[1]) && !poly.slice(1).some((h) => ringHas(h, p[0], p[1]))));
      }
      if (!ok) continue;
    }
    kept += 1;
    snapInto(out, seen, edge);
  }
  if (stats) Object.assign(stats, { parcels, kept, points: out.length });
  return out;
}

// ---------- OpenStreetMap ----------

// Read from the local extract by the selectors of the same names in osmfile.js; these Overpass QL
// queries are the fallback.
const SG = 'area["ISO3166-1"="SG"][admin_level=2]->.sg;';
const POI_QUERY = `[out:json][timeout:300];${SG}(`
  + 'nwr["amenity"~"^(clinic|doctors)$"](area.sg);nwr["healthcare"~"^(clinic|doctor)$"](area.sg);nwr["name"~"Polyclinic",i](area.sg);'
  + 'nwr["shop"="supermarket"](area.sg);nwr["amenity"="marketplace"](area.sg);'
  + 'nwr["amenity"="school"](area.sg);'
  + ');out center tags;';
const GREEN_QUERY = `[out:json][timeout:300];${SG}(`
  + 'way["leisure"~"^(park|nature_reserve)$"](area.sg);relation["leisure"~"^(park|nature_reserve)$"](area.sg);'
  + 'way["highway"]["name"~"Park Connector|PCN|Rail Corridor|Round Island Route",i](area.sg);'
  + ');out geom tags;';
// Every address: postcode, block and street. Converted to bare points to keep the answer small.
const ADDRESS_QUERY = `[out:json][timeout:300];${SG}(nwr["addr:postcode"](area.sg);nwr["addr:housenumber"]["addr:street"](area.sg););`
  + 'convert a ::id=id(),::geom=center(geom()),pc=t["addr:postcode"],h=t["addr:housenumber"],s=t["addr:street"];out geom;';

const at = (e) => (e.lat != null ? [e.lon, e.lat] : e.center ? [e.center.lon, e.center.lat] : e.geometry?.coordinates || null);

// Street names as NEA, MOE and MOH write them and as OpenStreetMap does, made comparable.
const STREET_WORDS = {
  AVE: 'AVENUE', ST: 'STREET', RD: 'ROAD', DR: 'DRIVE', CRES: 'CRESCENT', CTRL: 'CENTRAL', CL: 'CLOSE', PL: 'PLACE', LOR: 'LORONG', BT: 'BUKIT',
  JLN: 'JALAN', UPP: 'UPPER', UP: 'UPPER', TG: 'TANJONG', NTH: 'NORTH', STH: 'SOUTH', TER: 'TERRACE', HTS: 'HEIGHTS', GDNS: 'GARDENS', GDN: 'GARDEN',
  PK: 'PARK', CTR: 'CENTRE', CENTER: 'CENTRE', LK: 'LINK', GR: 'GROVE', SQ: 'SQUARE', BLVD: 'BOULEVARD', KG: 'KAMPONG', MT: 'MOUNT', E: 'EAST', W: 'WEST', N: 'NORTH', S: 'SOUTH',
};
const streetKey = (s) => tokens(s).map((t) => STREET_WORDS[t] || t).join(' ');
const houseKey = (h) => String(h || '').toUpperCase().replace(/^BLK\s*/, '').replace(/\s+/g, '');

/** Place finders on OpenStreetMap addresses: by postcode, and by block and street. */
function addressBook(elements) {
  const byPostcode = new Map();
  const byStreet = new Map();
  for (const e of elements) {
    const p = e.geometry?.coordinates;
    if (!inSG(p)) continue;
    const pc = pc6(e.tags?.pc);
    if (pc) { if (!byPostcode.has(pc)) byPostcode.set(pc, []); byPostcode.get(pc).push(p); }
    if (e.tags?.h && e.tags?.s) {
      const k = `${houseKey(e.tags.h)}|${streetKey(e.tags.s)}`;
      if (!byStreet.has(k)) byStreet.set(k, []);
      byStreet.get(k).push(p);
    }
  }
  // Several points for one postcode (a building and its entrances, or a stray tag): the one
  // nearest the rest.
  const medoid = (ps) => (ps.length < 3 ? ps[0] : ps.reduce((best, p) => {
    const s = ps.reduce((t, q) => t + dist(p, q), 0);
    return s < best.s ? { p, s } : best;
  }, { p: null, s: Infinity }).p);
  return {
    postcode: (pc) => (byPostcode.has(pc) ? medoid(byPostcode.get(pc)) : null),
    street: (house, street) => {
      const k = `${houseKey(house)}|${streetKey(street)}`;
      return byStreet.has(k) ? medoid(byStreet.get(k)) : null;
    },
    size: byPostcode.size,
  };
}

// ---------- Nominatim (last resort for a register entry) ----------

async function nominatim(params) {
  await pause(1100); // the usage policy allows one request a second
  const q = new URLSearchParams({ ...params, countrycodes: 'sg', format: 'json', limit: '1', addressdetails: '0' });
  const j = await fetchJSON(`https://nominatim.openstreetmap.org/search?${q}`, { timeout: 30000, retries: 1 });
  const r = j?.[0];
  if (!r) return null;
  // A street, a town or the country is too coarse to stand for one building.
  if (['highway', 'boundary'].includes(r.class) || (r.class === 'place' && !['house', 'building', 'postcode'].includes(r.type))) return null;
  const p = [Number(r.lon), Number(r.lat)];
  return inSG(p) ? p : null;
}

/** A geocoder over the address book, CHAS's own coordinates and Nominatim, remembering answers. */
function geocoder(book, known, remembered) {
  const tally = { known: 0, postcode: 0, street: 0, nominatim: 0, unplaced: 0, nominatimError: null };
  const memo = new Map(Object.entries(remembered || {}).filter(([, v]) => v)); // misses are asked again
  const unplaced = [];
  const place = async ({ postcode, house, street, name, source }) => {
    const pc = pc6(postcode);
    let p = pc && known.get(pc);
    if (p) { tally.known += 1; return p; }
    p = pc && book.postcode(pc);
    if (p) { tally.postcode += 1; return p; }
    p = house && street ? book.street(house, street) : null;
    if (p) { tally.street += 1; return p; }
    const key = `${pc || ''}|${houseKey(house)}|${streetKey(street)}`;
    // Nominatim is asked until it first refuses (it blocks heavy users), then not again this build.
    if (!memo.has(key) && !tally.nominatimError) {
      let hit = null;
      try {
        if (pc) hit = await nominatim({ postalcode: pc });
        if (!hit && house && street) hit = await nominatim({ street: `${house} ${street}` });
      } catch (err) { tally.nominatimError = err.message.slice(0, 80); }
      memo.set(key, hit && [r5(hit[0]), r5(hit[1])]);
    }
    p = memo.get(key);
    if (p) { tally.nominatim += 1; return p; }
    tally.unplaced += 1;
    unplaced.push([source || '', name || '', pc || '', [house, street].filter(Boolean).join(' ')]);
    return null;
  };
  return { place, tally, memo, unplaced };
}

/** "86 Redhill Close #01-600, Singapore 150086" → { house, street, postcode }. */
function parseAddress(s) {
  const text = String(s || '');
  const postcode = (text.match(/(\d{6})\D*$/) || [])[1] || null;
  const first = text.split(/[#,]/)[0].trim();
  const m = /^(?:BLK\s*)?(\d+[A-Z]?)\s+(.+)$/i.exec(first);
  return { postcode, house: m ? m[1] : null, street: m ? m[2] : null };
}

// ---------- Categories ----------

function buildParks(nparksGeo, connectorGeo, green) {
  const out = [];
  const seen = new Set();
  const stats = { nparksPolygons: 0, osmParks: 0, osmPrivate: 0, nparksConnectors: 0, osmConnectors: 0 };
  for (const f of nparksGeo.features) {
    if (!f.geometry) continue;
    stats.nparksPolygons += 1;
    for (const ring of ringsOf(f.geometry)) snapInto(out, seen, along(ring), 'p');
  }
  const isConnector = (t) => t.highway && /Park Connector|PCN|Rail Corridor|Round Island Route/i.test(t.name || '');
  for (const e of green) {
    const t = e.tags || {};
    if (isConnector(t) || !t.leisure) continue;
    if (/^(private|no|customers|permit)$/.test(t.access || '')) { stats.osmPrivate += 1; continue; }
    stats.osmParks += 1;
    const ways = e.type === 'way' ? [e.geometry] : (e.members || []).filter((m) => m.type === 'way').map((m) => m.geometry);
    for (const w of ways) if (w?.length > 1) snapInto(out, seen, along(w.map((p) => [p.lon, p.lat])), 'p');
  }
  const edges = out.length;
  for (const f of connectorGeo.features) {
    if (!f.geometry) continue;
    stats.nparksConnectors += 1;
    for (const line of linesOf(f.geometry)) snapInto(out, seen, along(line), 'c');
  }
  for (const e of green) {
    if (!isConnector(e.tags || {}) || !(e.geometry?.length > 1)) continue;
    stats.osmConnectors += 1;
    snapInto(out, seen, along(e.geometry.map((p) => [p.lon, p.lat])), 'c');
  }
  return { points: out, stats: { ...stats, edgePoints: edges, connectorPoints: out.length - edges } };
}

const SPECIALIST = /dent|ortho|tcm|chinese med|acupunct|physio|chiro|osteopath|aesthetic|beauty|laser|vet|animal|pet |dialysis|eye|optom|lasik|skin|derma|fertility|ivf|cardi|cancer|onco|psych|hearing|ear, nose|ent |plastic|women|obstet|gynae|paediatric surgery|rehab|spine|bone|neuro|urolog|sleep|speech|hospital/i;
const GENERAL = /general|family|\bGP\b/i;

async function buildClinics({ chasGeo, phpcRows, poi, place }) {
  const clinics = []; // { p, name, pc, src }
  for (const f of chasGeo.features) {
    const a = kmlAttributes(f.properties);
    if (a.LICENCE_TYPE !== 'MC') continue; // MD is dental
    let p = f.geometry?.coordinates?.slice(0, 2);
    if (!inSG(p) && Number(a.X_COORDINATE)) { const w = svy21ToWGS84(Number(a.Y_COORDINATE), Number(a.X_COORDINATE)); p = [w.lon, w.lat]; }
    // One clinic has no coordinates (X and Y of 0): placed by its address instead.
    if (!inSG(p)) p = await place({ postcode: a.POSTAL_CD, house: a.BLK_HSE_NO, street: a.STREET_NAME, name: a.HCI_NAME, source: 'chas' });
    if (!p) continue;
    clinics.push({ p, name: a.HCI_NAME, pc: pc6(a.POSTAL_CD), src: 'chas' });
  }
  const counts = { chas: clinics.length, phpc: 0, phpcNew: 0, phpcUnplaced: 0, osm: 0, osmNew: 0 };
  const near = () => pointGrid(clinics, (c) => c.p);
  const dupOf = (find, c) => find(c.p, 50).some((d) => sameName(d.name, c.name)) || Boolean(c.pc && clinics.some((d) => d.pc === c.pc && sameName(d.name, c.name)));

  let find = near();
  const byPostcode = new Map();
  for (const c of clinics) if (c.pc) { if (!byPostcode.has(c.pc)) byPostcode.set(c.pc, []); byPostcode.get(c.pc).push(c); }
  for (const r of phpcRows) {
    counts.phpc += 1;
    const addr = parseAddress(r.address);
    const pc = pc6(addr.postcode);
    if (pc && byPostcode.has(pc) && byPostcode.get(pc).some((d) => sameName(d.name, r.name))) continue; // a CHAS clinic
    const p = await place({ ...addr, name: r.name, source: 'phpc' });
    if (!p) { counts.phpcUnplaced += 1; continue; }
    const c = { p, name: r.name, pc, src: 'phpc' };
    if (dupOf(find, c)) continue;
    clinics.push(c);
    counts.phpcNew += 1;
  }

  find = near();
  for (const e of poi) {
    const t = e.tags || {};
    const p = at(e);
    if (!inSG(p) || !(['clinic', 'doctors'].includes(t.amenity) || ['clinic', 'doctor'].includes(t.healthcare))) continue;
    if (/polyclinic/i.test(t.name || '') || t.construction || t.disused) continue;
    const label = `${t.name || ''} ${t['healthcare:speciality'] || ''}`;
    if (SPECIALIST.test(label) && !GENERAL.test(label)) continue;
    counts.osm += 1;
    const c = { p, name: t.name || '', pc: pc6(t['addr:postcode']), src: 'osm' };
    // An unnamed OpenStreetMap clinic next to a listed one is taken to be that one.
    if (dupOf(find, c) || (!c.name && find(p, 50).length)) continue;
    clinics.push(c);
    counts.osmNew += 1;
  }
  return { clinics, counts };
}

function buildPolyclinics(poi) {
  const best = new Map();
  for (const e of poi) {
    const t = e.tags || {};
    const p = at(e);
    const m = /^(.*?\bPolyclinic)\b/i.exec(t.name || '');
    // Public polyclinics only: a private "X Polyclinic & Surgery" is a GP clinic.
    if (!m || !inSG(p) || /^(Opposite|After|Before)\b/i.test(t.name) || /surgery/i.test(t.name)) continue;
    if (!(t.amenity === 'clinic' || t.amenity === 'doctors' || ['clinic', 'doctor', 'yes'].includes(t.healthcare))) continue;
    if (t.construction || t.landuse === 'construction' || t.disused || t['disused:amenity']) continue;
    const key = m[1].toUpperCase().replace(/\s+/g, ' ');
    // One per polyclinic: a building outline before a point, a tagged clinic before a bare one.
    const score = (e.type !== 'node' ? 2 : 0) + (t.amenity === 'clinic' ? 1 : 0);
    if (!best.has(key) || best.get(key).score < score) best.set(key, { p, name: m[1], score });
  }
  return [...best.values()].map((x) => ({ p: x.p, name: x.name }));
}

async function buildGroceries({ licenceRows, hawkerRows, poi, place }) {
  const shops = []; // { p, name, pc, kind }
  const counts = { osmSupermarkets: 0, licences: licenceRows.length, licencesRepeated: 0, licencesPlaced: 0, licencesMatched: 0, licencesNew: 0, licencesUnplaced: 0,
    marketCentres: 0, marketsClosed: 0, osmMarkets: 0, osmMarketsNew: 0 };
  for (const e of poi) {
    if (e.tags?.shop !== 'supermarket' || !inSG(at(e))) continue;
    shops.push({ p: at(e), name: e.tags.name || e.tags.brand || '', pc: pc6(e.tags['addr:postcode']), kind: 'supermarket' });
  }
  counts.osmSupermarkets = shops.length;
  const find = pointGrid([...shops], (s) => s.p);
  const osmPostcodes = new Set(shops.map((s) => s.pc).filter(Boolean));
  const licensed = new Set(); // one shop per postcode among the licences
  for (const r of licenceRows) {
    const pc = pc6(r.postal_code);
    if (pc && licensed.has(pc)) { counts.licencesRepeated += 1; continue; }
    if (pc) licensed.add(pc);
    const p = await place({ postcode: pc, house: r.block_house_num, street: r.street_name, name: r.licensee_name, source: 'supermarket licence' });
    if (!p) { counts.licencesUnplaced += 1; continue; }
    counts.licencesPlaced += 1;
    // A licence is the OpenStreetMap supermarket at its postcode or within 75 m: licensee names
    // (a company) rarely match shop names (a brand).
    if ((pc && osmPostcodes.has(pc)) || find(p, 75).length) { counts.licencesMatched += 1; continue; }
    shops.push({ p, name: r.licensee_name, pc, kind: 'supermarket' });
    counts.licencesNew += 1;
  }

  const today = new Date();
  const dmy = (s) => { const m = /^(\d+)\/(\d+)\/(\d{4})$/.exec(s || ''); return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null; };
  const centres = [];
  for (const r of hawkerRows) {
    const p = [Number(r.longitude_hc), Number(r.latitude_hc)];
    if (!inSG(p)) continue;
    centres.push(p);
    if (!(Number(r.no_of_market_stalls) > 0)) continue;
    // Closed for months (redevelopment), not for a few days' cleaning.
    const from = dmy(r.other_works_startdate);
    const to = dmy(r.other_works_enddate);
    if (from && to && from <= today && today <= to && to - from > 90 * 864e5) { counts.marketsClosed += 1; continue; }
    shops.push({ p, name: r.name, pc: null, kind: 'market' });
    counts.marketCentres += 1;
  }
  const nearCentre = pointGrid(centres);
  for (const e of poi) {
    const t = e.tags || {};
    const p = at(e);
    if (t.amenity !== 'marketplace' || !inSG(p)) continue;
    if (/antique|furniture|people's park|wholesale|night|flea|bazaar|farmers/i.test(t.name || '')) continue;
    counts.osmMarkets += 1;
    if (nearCentre(p, 150).length) continue; // the NEA centre itself
    shops.push({ p, name: t.name || 'Wet market', pc: null, kind: 'market' });
    counts.osmMarketsNew += 1;
  }
  return { groceries: shops, counts };
}

async function buildSchools({ schoolRows, poi, book, place }) {
  const primary = schoolRows.filter((r) => /PRIMARY|\(P1/i.test(r.mainlevel_code || ''));
  const osm = poi.filter((e) => e.tags?.amenity === 'school' && e.tags?.name && inSG(at(e)));
  const nameKey = (s) => [...new Set(tokens(String(s).replace(/\bST\b\.?/gi, 'SAINT')))].sort().join(' ');
  const byName = new Map();
  const byPostcode = new Map();
  for (const e of osm) {
    for (const n of [e.tags.name, e.tags['name:en'], e.tags.official_name, e.tags.alt_name].filter(Boolean)) {
      const k = nameKey(n);
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(e);
    }
    const pc = pc6(e.tags['addr:postcode']);
    if (pc) { if (!byPostcode.has(pc)) byPostcode.set(pc, []); byPostcode.get(pc).push(e); }
  }
  const campusFirst = (a, b) => (a.type === 'node') - (b.type === 'node');
  const how = { osmSchoolAtPostcode: 0, osmSchoolByName: 0, address: 0, unplaced: 0 };
  const schools = [];
  for (const r of primary) {
    const pc = pc6(r.postal_code);
    const ref = pc && book.postcode(pc);
    const named = (byName.get(nameKey(r.school_name)) || []).sort(campusFirst);
    let p = null;
    if (pc && byPostcode.has(pc)) { p = at(byPostcode.get(pc).sort(campusFirst)[0]); how.osmSchoolAtPostcode += 1; }
    // A name match is trusted near the school's postcode, or when the postcode is not on the map
    // (a school can share its name with its old campus).
    else if (named.length && (!ref || named.some((e) => dist(at(e), ref) <= 300))) {
      p = at(ref ? named.find((e) => dist(at(e), ref) <= 300) : named[0]);
      how.osmSchoolByName += 1;
    } else {
      const addr = parseAddress(r.address);
      p = await place({ postcode: pc, house: addr.house, street: addr.street, name: r.school_name, source: 'school' });
      if (p) how.address += 1; else how.unplaced += 1;
    }
    if (p) schools.push({ p, name: r.school_name });
  }
  return { schools, counts: { moePrimary: primary.length, ...how } };
}

// ---------- Build, cache, load ----------

async function build(previous) {
  console.log('[amenities] downloading registers…');
  const nparksGeo = await dataset(SOURCES.nparksParks);
  const connectorGeo = await dataset(SOURCES.parkConnectors);
  const chasGeo = await dataset(SOURCES.chas);
  const phpcRows = await table(SOURCES.phpc);
  const licenceRows = await table(SOURCES.supermarkets);
  const hawkerRows = await table(SOURCES.hawkerCentres);
  const schoolRows = await table(SOURCES.schools);

  console.log('[amenities] reading OpenStreetMap…');
  const poi = await osmElements('poi', POI_QUERY);
  await pause(5000);
  const green = await osmElements('green', GREEN_QUERY);
  await pause(5000);
  const book = addressBook(await osmElements('address', ADDRESS_QUERY));

  // CHAS clinics carry MOH's own coordinates: the first word on where a postcode is.
  const known = new Map();
  for (const f of chasGeo.features) {
    const a = kmlAttributes(f.properties);
    const p = f.geometry?.coordinates?.slice(0, 2);
    if (pc6(a.POSTAL_CD) && inSG(p)) known.set(pc6(a.POSTAL_CD), p);
  }
  const { place, tally, memo, unplaced } = geocoder(book, known, previous?.geocoded);

  const parks = buildParks(nparksGeo, connectorGeo, green);
  const { clinics, counts: clinicCounts } = await buildClinics({ chasGeo, phpcRows, poi, place });
  const polyclinics = buildPolyclinics(poi);
  const { groceries, counts: groceryCounts } = await buildGroceries({ licenceRows, hawkerRows, poi, place });
  const { schools, counts: schoolCounts } = await buildSchools({ schoolRows, poi, book, place });

  const pt = (x, ...rest) => [r5(x.p[0]), r5(x.p[1]), ...rest];
  return {
    version: VERSION,
    builtAt: new Date().toISOString(),
    // [lon, lat, 'p' park edge | 'c' park connector]
    parks: parks.points,
    // [lon, lat, name, 'chas' | 'phpc' | 'osm']: one entry per clinic, for counting as well as walking
    clinics: clinics.map((c) => pt(c, c.name, c.src)),
    polyclinics: polyclinics.map((c) => pt(c, c.name)),
    // [lon, lat, name, 'supermarket' | 'market']
    groceries: groceries.map((g) => pt(g, g.name, g.kind)),
    schools: schools.map((s) => pt(s, s.name)),
    counts: {
      parks: parks.stats,
      clinics: { total: clinics.length, ...clinicCounts },
      polyclinics: polyclinics.length,
      groceries: { total: groceries.length, supermarkets: groceries.filter((g) => g.kind === 'supermarket').length, markets: groceries.filter((g) => g.kind === 'market').length, ...groceryCounts },
      schools: { total: schools.length, ...schoolCounts },
      geocoding: { ...tally, osmPostcodes: book.size },
    },
    sources: {
      ...Object.fromEntries(Object.entries(SOURCES).map(([k, id]) => [k, `https://data.gov.sg/datasets/${id}/view`])),
      openStreetMap: 'BBBike Singapore extract (download.bbbike.org), or the Overpass API: clinics, doctors, polyclinics, supermarkets, marketplaces, schools, parks, park connectors, addresses',
      nominatim: 'nominatim.openstreetmap.org, for register entries not placed on OpenStreetMap addresses',
      benchmarks: 'MOH Health Facilities d_e4663ad3f088a46dabd3972dc166402d: 2,777 GP clinics, 27 polyclinics (2025); MOH: 28 polyclinics at end-February 2026; SingStat d_a9e81ab29216b10b69e23e7957b680b9: 718 licensed supermarkets (2025)',
    },
    // Register entries that could not be placed: [source, name, postcode, address]
    unplaced,
    // Nominatim answers, kept so a rebuild does not ask again.
    geocoded: Object.fromEntries([...memo].filter(([, v]) => v)),
  };
}

// A rebuild that comes back with far fewer points than the last (a source answered in part) keeps
// the last copy of that category.
const CATEGORIES = ['parks', 'clinics', 'polyclinics', 'groceries', 'schools'];
function guard(built, previous) {
  if (!previous || previous.version !== VERSION) return built;
  for (const k of CATEGORIES) {
    if (built[k].length < 0.8 * previous[k].length) {
      console.warn(`[amenities] ${k}: ${built[k].length} points against ${previous[k].length} before; keeping the earlier set`);
      built[k] = previous[k];
      built.counts[k] = previous.counts[k];
    }
  }
  return built;
}

let pending = null;
/** The amenity points, rebuilt monthly; the cached or seed copy stands in when sources fail. */
export function getAmenities() {
  if (!pending) {
    pending = (async () => {
      const cached = await readCacheOrSeed(FILE);
      const current = cached?.version === VERSION;
      if (current && Date.now() - new Date(cached.builtAt).getTime() < TTL) return cached;
      try {
        const built = guard(await build(current ? cached : null), current ? cached : null);
        await fs.mkdir(CACHE_DIR, { recursive: true });
        await fs.writeFile(path.join(CACHE_DIR, FILE), JSON.stringify(built));
        console.log(`[amenities] ${built.parks.length} park points, ${built.clinics.length} clinics, ${built.polyclinics.length} polyclinics, ${built.groceries.length} groceries, ${built.schools.length} schools`);
        return built;
      } catch (err) {
        console.warn(`[amenities] refresh failed: ${err.message}`);
        if (current) return cached;
        throw err;
      }
    })().then((v) => { setTimeout(() => { pending = null; }, 24 * 60 * 60 * 1000).unref?.(); return v; }, (err) => { pending = null; throw err; });
  }
  return pending;
}
