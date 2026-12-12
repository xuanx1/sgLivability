#!/usr/bin/env node
// Migrant worker dormitories: MOM's list of licensed dormitories (PDF, no key), each placed by its
// postcode: OpenStreetMap's postcodes in the local extract first, then OpenStreetMap's Nominatim geocoder (no key, at most one request a second, results
// kept so only new postcodes are looked up). Writes data/cache/dormitories.json; the recorder copies
// it into the starter data.
//
//   node scripts/dormitories.js          refresh if the list is more than 30 days old
//   node scripts/dormitories.js --force  refresh now
//   node scripts/dormitories.js --place  place the entries still unplaced, trying every way again
//   node scripts/dormitories.js --parts  the same, by the streets and places they name only
//
// Incremental: a refresh keeps every entry already placed (by its address) and looks up only new
// ones. An entry no way could place is marked with the day it was tried and tried again only after
// RETRY_DAYS, so a monthly refresh in the pipeline takes minutes, not an hour of paced look-ups.

import fs from 'node:fs/promises';
import path from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { CACHE_DIR, readCacheOrSeed } from '../server/seed.js';
import { osmQuery, postcodeIndex } from '../server/osmfile.js';

const LIST_URL = 'https://file.go.gov.sg/migrant-worker-dormitories.pdf';
const FILE = 'dormitories.json';
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const RETRY_DAYS = 90;
const today = () => new Date().toISOString().slice(0, 10);
const retryFrom = () => new Date(Date.now() - RETRY_DAYS * 864e5).toISOString().slice(0, 10);
/** Unplaced, and not tried in the last RETRY_DAYS (or every unplaced one, when asked). */
const toTry = (list, all) => list.filter((x) => x.lon == null && (all || !(x.triedAt >= retryFrom())));
const UA = 'livability-index/1.0 (Singapore livability research; github.com/xuanx1/sgLivability)';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function listText() {
  const res = await fetch(LIST_URL, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`MOM list: HTTP ${res.status}`);
  const pdf = await getDocument({ data: new Uint8Array(await res.arrayBuffer()), useSystemFonts: true }).promise;
  let text = '';
  for (let i = 1; i <= pdf.numPages; i += 1) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    text += `${content.items.map((it) => it.str).join(' ')}\n`;
  }
  return text;
}

/** Records from the list: { id, address, postcode, name }. */
function parse(text) {
  const asOf = /Updated as of ([0-9]{1,2} [A-Za-z]+ [0-9]{4})/.exec(text)?.[1] ?? null;
  const flat = text.replace(/\s+/g, ' ');
  const parts = flat.split(/(?=DORM-\d{5})/).filter((p) => /^DORM-\d{5}/.test(p));
  const rows = parts.map((p) => {
    const id = p.slice(0, 10);
    const rest = p.slice(10).trim();
    const m = /^(.*?SINGAPORE\s*(\d{6})?)\s+(.*)$/i.exec(rest);
    const address = (m ? m[1] : rest).trim();
    const postcode = /\b(\d{6})\b/.exec(address)?.[1] ?? /SINGAPORE\s+(\d{6})/i.exec(rest)?.[1] ?? null;
    return { id, address, postcode, name: m ? m[3].trim().slice(0, 120) : null };
  });
  return { asOf, rows };
}

async function geocode(row) {
  const tries = [];
  if (row.postcode) tries.push(`postalcode=${row.postcode}&country=sg`);
  tries.push(`q=${encodeURIComponent(row.address.replace(/#[\w-]+,?/g, ''))}&countrycodes=sg`);
  for (const q of tries) {
    await pause(1100);
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?${q}&format=json&limit=1`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) continue;
      const [hit] = await res.json();
      if (hit) return { lon: Number(hit.lon), lat: Number(hit.lat), by: q.startsWith('postalcode') ? 'postcode' : 'address' };
    } catch { /* try the next way */ }
  }
  return null;
}

// ---------- Placing what the geocoders miss ----------
// Most of these are units in industrial buildings: a house number, a street and a postcode that
// OpenStreetMap does not carry. In turn: the house number on the street among OpenStreetMap's
// tagged addresses (local); Esri's ArcGIS World Geocoder for the full address (keyless, its
// Singapore addresses from commercial data, one request a second); Google Maps' search for the
// postcode (keyless, one request every 15-25 seconds, stopping at any CAPTCHA); the street itself,
// its middle (enough for the planning area, not for the land parcel).
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
async function localPlacer() {
  const streets = new Map(); // street → { houses: Map(number → [lon, lat]), mid: [lon, lat] }
  const add = (name) => { const k = norm(name); if (k && !streets.has(k)) streets.set(k, { houses: new Map(), pts: [] }); return streets.get(k); };
  for (const e of await osmQuery('address')) {
    if (!e.tags.s || !e.tags.h) continue;
    for (const h of String(e.tags.h).split(/[;,]/)) add(e.tags.s).houses.set(norm(h), e.geometry.coordinates);
  }
  for (const e of await osmQuery('walk')) {
    if (!e.tags?.name || !e.geometry?.length) continue;
    const st = add(e.tags.name);
    const g = e.geometry[e.geometry.length >> 1];
    if (g) st.pts.push([g.lon, g.lat]);
    // Every node too, every 2nd at most, for finding where two streets meet.
    (st.nodes ||= []);
    for (let i = 0; i < e.geometry.length; i += 2) st.nodes.push([e.geometry[i].lon, e.geometry[i].lat]);
  }
  const names = [...streets.keys()].sort((a, b) => b.length - a.length); // longest name first
  placeLocal.streets = streets;
  placeLocal.names = names;
  return placeLocal;
  function placeLocal(address) {
    const a = norm(address.replace(/#[\w-]+/g, ' ').replace(/SINGAPORE \d{6}/g, ' '));
    const m = /^(\d+[A-Z]?)\s+(.*)$/.exec(a);
    const rest = m ? m[2] : a;
    const name = names.find((n) => rest.startsWith(`${n} `) || rest === n);
    if (!name) return null;
    const st = streets.get(name);
    const house = m ? st.houses.get(m[1]) : null;
    if (house) return { lon: house[0], lat: house[1], by: 'osm-address' };
    if (!st.pts.length) return null;
    const mid = st.pts[st.pts.length >> 1];
    return { lon: mid[0], lat: mid[1], by: 'street' };
  }
}

const GMAPS = (await fs.readFile(new URL('./gmaps-template.txt', import.meta.url), 'utf8')).trim();
const GUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
class Blocked extends Error {}
/** Google Maps' answer for "Singapore <postcode>": the place it centres on. */
async function googlePostcode(postcode) {
  const url = GMAPS.replace(/q=restaurants/, `q=${encodeURIComponent(`Singapore ${postcode}`)}`).replace(/!7i20/, '!7i5').replace(/!8i\d+/, '!8i0');
  const res = await fetch(url, { headers: { 'user-agent': GUA, 'accept-language': 'en-SG,en;q=0.9' }, signal: AbortSignal.timeout(60000) });
  const text = await res.text();
  if (/\/sorry\//.test(res.url) || /unusual traffic|captcha/i.test(text.slice(0, 5000))) throw new Blocked('Google asked for a CAPTCHA');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const d = JSON.parse(text.replace(/^\)\]\}'\n?/, ''));
  const at = d?.[0]?.[1]?.[0]?.[14]?.[9] ?? d?.[64]?.[0]?.[1]?.[9];
  const [lat, lon] = [at?.[2], at?.[3]];
  return lat > 1.15 && lat < 1.48 && lon > 103.59 && lon < 104.1 ? { lon, lat, by: 'google-postcode' } : null;
}

const ARCGIS = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates';
// Match types precise enough for a land parcel: the address point, the street address, the postcode.
const ARCGIS_TYPES = /^(PointAddress|Subaddress|StreetAddress|Postal|PostalLoc|POI)$/;
/** ArcGIS's best match for an address, if it is confident and in Singapore. */
async function arcgis(address, types = ARCGIS_TYPES, by = 'arcgis') {
  const q = new URLSearchParams({
    SingleLine: address.replace(/#[\w-]+,?/g, ' '), countryCode: 'SGP', maxLocations: '1', outFields: 'Addr_type', f: 'json',
  });
  const res = await fetch(`${ARCGIS}?${q}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const c = (await res.json())?.candidates?.[0];
  if (!c || c.score < 90 || !types.test(c.attributes?.Addr_type || '')) return null;
  const { x: lon, y: lat } = c.location;
  return lat > 1.15 && lat < 1.48 && lon > 103.59 && lon < 104.1 ? { lon, lat, by } : null;
}

// ---------- Entries given by land lot ----------
// Construction-site quarters and fish farms are listed by land lot ("MK07-04703V", "TS17-02943T"),
// which only SLA's cadastral map resolves (keyed). What the entry also names is read instead: a
// house on a street; the junction of two streets (ArcGIS, else where the two streets come closest
// in OpenStreetMap); a single street (its middle); a named place (ArcGIS's locality or landmark).
// Fish farms are listed by coastal area: the island or coast is used, and "Serangoon coastal area"
// is the Serangoon Harbour waters, not Serangoon town.
const ABBR = { AVE: 'AVENUE', ST: 'STREET', RD: 'ROAD', DR: 'DRIVE', CRES: 'CRESCENT', LOR: 'LORONG', JLN: 'JALAN', BT: 'BUKIT', CTRL: 'CENTRAL', PK: 'PARK', IND: 'INDUSTRIAL', HTS: 'HEIGHTS', TG: 'TANJONG', UPP: 'UPPER' };
const ROADISH = /\b(ROAD|AVENUE|STREET|DRIVE|LANE|CRESCENT|WAY|LINK|CLOSE|RISE|LORONG|JALAN|BOULEVARD|WALK|CIRCLE|CENTRAL|HEIGHTS?|VIEW|PLACE|TERRACE|GARDENS|QUAY|CIRCUS|LOOP|GROVE|HILL|PARK|FARMWAY|COAST|GREEN|SQUARE|CENTRE|SECTOR|ESTATE|NORTH|SOUTH|EAST|WEST)\b/;
const COAST = { 'SERANGOON': 'Serangoon Harbour', 'LIM CHU KANG': 'Lim Chu Kang', 'PULAU TEKONG': 'Pulau Tekong', 'PULAU UBIN': 'Pulau Ubin' };
function lotParts(address) {
  let a = String(address).toUpperCase()
    .replace(/\[[A-Z]+\]/g, ' ')
    .replace(/\((?:PREVIOUSLY|FORMERLY)[^)]*\)|\[PREVIOUSLY[^\]]*\]/g, ' ')
    .replace(/\(([^)]*PLANNING AREA[^)]*|PT|N5C\d+|LAMP POST \d+)\)/g, ' ')
    .replace(/\b\d{9}[A-Z]\d{4}\b/g, ' ') // a company number
    .replace(/\b(?:MK|TS)\s?\d{1,2}\s*[-–]?\s*\d{3,5}\s?[A-Z]\b(?:\s*\(?PT\)?)?/g, ' ')
    .replace(/\b(?:MK|TS)\s?\d{1,2}\b/g, ' ')
    .replace(/\b\d{4,5}\s?[A-Z]\b(?:\s*\(?PT\)?)?/g, ' ') // the lot numbers that follow the first
    .replace(/\bPT\b/g, ' ')
    .replace(/\b(?:NEAR )?(?:LAMP POST|LP)\s?\d+\b/g, ' ')
    .replace(/\bSINGAPORE\b|\bTOWN SUBDIVISION\b/g, ' ')
    .replace(/@/g, ', ');
  return a.split(/[,/&]|\bAND\b|\bBESIDES?\b|\(|\)/)
    .map((p) => norm(p).replace(/^(?:AT|ALONG|BEYOND|NEAR|OFF) /, '').split(' ').map((w) => ABBR[w] || w).join(' ').trim())
    .filter((p) => p && !/^\d+$/.test(p));
}

function nearestMeeting(a, b) {
  let best = null;
  for (const p of a) for (const q of b) {
    const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
    if (!best || d < best.d) best = { d, lon: (p[0] + q[0]) / 2, lat: (p[1] + q[1]) / 2 };
  }
  return best && Math.sqrt(best.d) * 111000 < 300 ? best : null; // they must actually meet
}

async function placeByParts(list, placeLocal, { all = false } = {}) {
  const { streets, names } = placeLocal;
  const counts = { house: 0, junction: 0, street: 0, place: 0 };
  const esri = async (q, types, by) => {
    try { return await arcgis(q, types, by); } catch (err) { console.warn(`[dormitories] ArcGIS: ${err.message}`); return null; } finally { await pause(1000); }
  };
  for (const d of toTry(list, all)) {
    const parts = lotParts(d.address);
    const found = []; // streets named, in order
    let p = null;
    for (const part of parts) {
      const m = /^(\d+[A-Z]?) (.+)$/.exec(part);
      const body = m ? m[2] : part;
      const name = names.find((n) => n.length >= 6 && ROADISH.test(n) && (` ${body} `).includes(` ${n} `));
      if (!name) continue;
      found.push(name);
      if (m && !p) {
        const h = streets.get(name).houses.get(m[1]);
        p = h ? { lon: h[0], lat: h[1], by: 'osm-address' } : await esri(`${m[1]} ${name}`, /^(PointAddress|Subaddress|StreetAddress)$/, 'arcgis');
        if (p) counts.house += 1;
      }
    }
    if (!p && found.length >= 2) {
      p = await esri(`${found[0]} & ${found[1]}`, /^StreetInt$/, 'junction');
      if (!p) {
        const j = nearestMeeting(streets.get(found[0]).nodes || [], streets.get(found[1]).nodes || []);
        if (j) p = { lon: j.lon, lat: j.lat, by: 'junction' };
      }
      if (p) counts.junction += 1;
    }
    if (!p && found.length) {
      const st = streets.get(found[0]);
      const mid = st.pts[st.pts.length >> 1];
      if (mid) { p = { lon: mid[0], lat: mid[1], by: 'street' }; counts.street += 1; }
    }
    if (!p) {
      for (const part of parts) {
        const coast = /^(.*) COASTAL AREA$/.exec(part.replace(/^(?:F[CF]\S* |\d+[A-Z] )/, ''))?.[1];
        const q = coast ? COAST[coast] || coast : part;
        if (q.length < 5 || /^(PROJECT|DORMITORY)$/.test(q)) continue;
        p = await esri(q, /^(Locality|Neighborhood|District|POI)$/, 'place');
        if (p) { counts.place += 1; break; }
      }
    }
    if (p) { Object.assign(d, p); delete d.triedAt; } else d.triedAt = today();
    if (!p) console.log(`[dormitories] still unplaced: ${d.address.slice(0, 100)}`);
  }
  return counts;
}

/** Places every entry still without a position, in the order above. */
async function placeRest(list, { online = true, all = false } = {}) {
  const placeLocal = await localPlacer();
  const byPostcode = new Map();
  const counts = { 'osm-address': 0, arcgis: 0, 'google-postcode': 0, street: 0 };
  const esri = async (address) => {
    try { return await arcgis(address); } catch (err) { console.warn(`[dormitories] ArcGIS: ${err.message}`); return null; } finally { await pause(1000); }
  };
  // One Google look-up per postcode, paced; none at all once Google asks for a CAPTCHA.
  const google = async (postcode) => {
    if (!online || !postcode) return null;
    if (!byPostcode.has(postcode)) {
      let g = null;
      try { g = await googlePostcode(postcode); } catch (err) {
        if (err instanceof Blocked) { console.warn('[dormitories] Google asked for a CAPTCHA: stopping online look-ups'); online = false; }
        else console.warn(`[dormitories] Google ${postcode}: ${err.message}`);
      }
      byPostcode.set(postcode, g);
      await pause(15000 + Math.random() * 10000);
    }
    return byPostcode.get(postcode);
  };
  for (const d of toTry(list, all)) {
    const local = placeLocal(d.address);
    // A street's middle is a last resort: the postcode on Google first.
    const p = local?.by === 'osm-address' ? local : (await esri(d.address)) || (await google(d.postcode)) || local;
    if (p) { Object.assign(d, p); counts[p.by] += 1; }
  }
  counts.byParts = await placeByParts(list, placeLocal, { all });
  return counts;
}

// node scripts/dormitories.js --parts   only the entries given by land lot (no Google look-ups)
if (process.argv.includes('--parts')) {
  const held = await readCacheOrSeed(FILE);
  const counts = await placeByParts(held.dormitories, await localPlacer(), { all: true });
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.writeFile(path.join(CACHE_DIR, FILE), JSON.stringify({ ...held, builtAt: new Date().toISOString() }));
  console.log(`[dormitories] by parts ${JSON.stringify(counts)}; ${held.dormitories.filter((d) => d.lon != null).length} of ${held.dormitories.length} now placed`);
  process.exit(0);
}

// node scripts/dormitories.js --place   places the entries still unplaced, without re-reading the list
if (process.argv.includes('--place')) {
  const held = await readCacheOrSeed(FILE);
  const counts = await placeRest(held.dormitories, { all: true });
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.writeFile(path.join(CACHE_DIR, FILE), JSON.stringify({ ...held, builtAt: new Date().toISOString() }));
  console.log(`[dormitories] placed ${JSON.stringify(counts)}; ${held.dormitories.filter((d) => d.lon != null).length} of ${held.dormitories.length} now placed`);
  process.exit(0);
}

const force = process.argv.includes('--force');
const cached = await readCacheOrSeed(FILE);
if (!force && cached && Date.now() - new Date(cached.builtAt).getTime() < MAX_AGE) {
  console.log(`[dormitories] ${cached.dormitories.length} held, list as of ${cached.listAsOf}; fresh enough`);
  process.exit(0);
}
const { asOf, rows } = parse(await listText());
if (rows.length < 100) throw new Error(`only ${rows.length} dormitories read from the list`);
const known = new Map((cached?.dormitories || []).filter((d) => d.lon != null).map((d) => [d.address, d]));
// Entries no way could place lately: not looked up again until RETRY_DAYS have passed.
const tried = new Map((cached?.dormitories || []).filter((d) => d.lon == null && d.triedAt >= retryFrom()).map((d) => [d.address, d.triedAt]));
// OpenStreetMap's own postcodes first (local, no requests), then Nominatim for the rest.
const postcodes = await postcodeIndex().catch(() => null);
const out = [];
let looked = 0;
for (const r of rows) {
  const k = known.get(r.address);
  const pc = r.postcode ? postcodes?.get(r.postcode) : null;
  const place = k ? { lon: k.lon, lat: k.lat, by: k.by }
    : pc ? { lon: pc[0], lat: pc[1], by: 'osm-postcode' }
      : tried.has(r.address) ? null
        : (looked += 1, await geocode(r));
  out.push({ ...r, ...(place || { lon: null, lat: null, by: null, ...(tried.has(r.address) ? { triedAt: tried.get(r.address) } : {}) }) });
  if (looked && looked % 100 === 0) console.log(`[dormitories] looked up ${looked}…`);
}
await placeRest(out);
const placed = out.filter((d) => d.lon != null).length;
await fs.mkdir(CACHE_DIR, { recursive: true });
await fs.writeFile(path.join(CACHE_DIR, FILE), JSON.stringify({ builtAt: new Date().toISOString(), listAsOf: asOf, source: LIST_URL, dormitories: out }));
console.log(`[dormitories] ${out.length} dormitories (list as of ${asOf}), ${placed} placed, ${looked} looked up`);
