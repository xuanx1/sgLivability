#!/usr/bin/env node
// Migrant worker dormitories: MOM's list of licensed dormitories (PDF, no key), each placed by its
// postcode: OpenStreetMap's postcodes in the local extract first, then OpenStreetMap's Nominatim geocoder (no key, at most one request a second, results
// kept so only new postcodes are looked up). Writes data/cache/dormitories.json; the recorder copies
// it into the starter data.
//
//   node scripts/dormitories.js          refresh if the list is more than 30 days old
//   node scripts/dormitories.js --force  refresh now

import fs from 'node:fs/promises';
import path from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { CACHE_DIR, readCacheOrSeed } from '../server/seed.js';
import { postcodeIndex } from '../server/osmfile.js';

const LIST_URL = 'https://file.go.gov.sg/migrant-worker-dormitories.pdf';
const FILE = 'dormitories.json';
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;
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

const force = process.argv.includes('--force');
const cached = await readCacheOrSeed(FILE);
if (!force && cached && Date.now() - new Date(cached.builtAt).getTime() < MAX_AGE) {
  console.log(`[dormitories] ${cached.dormitories.length} held, list as of ${cached.listAsOf}; fresh enough`);
  process.exit(0);
}
const { asOf, rows } = parse(await listText());
if (rows.length < 100) throw new Error(`only ${rows.length} dormitories read from the list`);
const known = new Map((cached?.dormitories || []).filter((d) => d.lon != null).map((d) => [d.address, d]));
// OpenStreetMap's own postcodes first (local, no requests), then Nominatim for the rest.
const postcodes = await postcodeIndex().catch(() => null);
const out = [];
let looked = 0;
for (const r of rows) {
  const k = known.get(r.address);
  const pc = r.postcode ? postcodes?.get(r.postcode) : null;
  const place = k ? { lon: k.lon, lat: k.lat, by: k.by }
    : pc ? { lon: pc[0], lat: pc[1], by: 'osm-postcode' }
      : (looked += 1, await geocode(r));
  out.push({ ...r, ...(place || { lon: null, lat: null, by: null }) });
  if (looked && looked % 100 === 0) console.log(`[dormitories] looked up ${looked}…`);
}
const placed = out.filter((d) => d.lon != null).length;
await fs.mkdir(CACHE_DIR, { recursive: true });
await fs.writeFile(path.join(CACHE_DIR, FILE), JSON.stringify({ builtAt: new Date().toISOString(), listAsOf: asOf, source: LIST_URL, dormitories: out }));
console.log(`[dormitories] ${out.length} dormitories (list as of ${asOf}), ${placed} placed, ${looked} looked up`);
