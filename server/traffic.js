// Live road traffic, read from the colours of Google Maps' traffic layer (no key).
//
// Google Maps draws its traffic layer over each road in four colours, from fast to slow: green (no
// delays), orange, red and dark red (the slowest). The layer is fetched as map tiles with every other
// map feature switched off, so that the only coloured pixels are traffic; each opaque pixel is matched
// to the nearest of the four colours. A road pixel stands for a short length of road, so the shares of
// pixels are shares of the road length Google is drawing traffic on.
//
// Works in Node (PNG decoded with pngjs) and in the browser (decoded on a canvas): the tiles are
// served with Access-Control-Allow-Origin: *. Live only: Google keeps no past traffic, so the record
// holds what was read at each recorded reading, and a day rebuilt later has no traffic reading.

export const TRAFFIC_ZOOM = 13;
// Singapore's main island and its causeway links.
const BOUNDS = { west: 103.59, east: 104.05, south: 1.205, north: 1.475 };
const TILE = 256;
const BLOCK = 8; // pixels are tallied in 8 x 8 blocks, each placed at its centre

// The four colours of Google's traffic layer (as drawn in its tiles), fast to slow.
export const TRAFFIC_CLASSES = [
  { id: 'fast', label: 'No delays', rgb: [22, 224, 152] },
  { id: 'moderate', label: 'Slower', rgb: [255, 208, 66] },
  { id: 'slow', label: 'Slow', rgb: [242, 78, 66] },
  { id: 'jammed', label: 'Very slow', rgb: [168, 38, 38] },
];
const MAX_DIST2 = 40 * 40; // a pixel further than this from every class colour is not counted

// Traffic only: every map element hidden (s.t:0 is all features), traffic overlaid. With
// `week` (seconds since Sunday 00:00 Singapore time) Google draws its typical traffic for that hour of
// the week instead of the live layer: the same four colours, from its history of past weeks.
const tileURL = (x, y, z, n, week = null) => `https://mt${n % 4}.google.com/vt?lyrs=h,traffic${week == null ? '' : `%7Cseconds_into_week:${week}`}&apistyle=s.t%3A0%7Cp.v%3Aoff&x=${x}&y=${y}&z=${z}`;

/** Seconds since Sunday 00:00 in Singapore at a moment, rounded down to the hour. */
export function secondsIntoWeek(when) {
  const d = new Date(when.getTime() + 8 * 3600e3);
  return d.getUTCDay() * 86400 + d.getUTCHours() * 3600;
}

const lon2x = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const lat2y = (lat, z) => ((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z;
const x2lon = (x, z) => (x / 2 ** z) * 360 - 180;
const y2lat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

export function trafficTiles(z = TRAFFIC_ZOOM) {
  const tiles = [];
  for (let x = Math.floor(lon2x(BOUNDS.west, z)); x <= Math.floor(lon2x(BOUNDS.east, z)); x += 1) {
    for (let y = Math.floor(lat2y(BOUNDS.north, z)); y <= Math.floor(lat2y(BOUNDS.south, z)); y += 1) tiles.push([x, y]);
  }
  return tiles;
}

function classify(r, g, b) {
  let best = -1;
  let bestD = MAX_DIST2;
  TRAFFIC_CLASSES.forEach((c, i) => {
    const d = (r - c.rgb[0]) ** 2 + (g - c.rgb[1]) ** 2 + (b - c.rgb[2]) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

/** Tally one tile's RGBA pixels into blocks: [lon, lat, fast, moderate, slow, jammed]. */
function tallyTile(rgba, x, y, z) {
  const blocks = new Map();
  for (let py = 0; py < TILE; py += 1) {
    for (let px = 0; px < TILE; px += 1) {
      const o = (py * TILE + px) * 4;
      if (rgba[o + 3] < 200) continue; // transparent background and anti-aliased edges
      const c = classify(rgba[o], rgba[o + 1], rgba[o + 2]);
      if (c < 0) continue;
      const k = ((py / BLOCK) | 0) * (TILE / BLOCK) + ((px / BLOCK) | 0);
      let b = blocks.get(k);
      if (!b) {
        const bx = x + (((px / BLOCK) | 0) * BLOCK + BLOCK / 2) / TILE;
        const by = y + (((py / BLOCK) | 0) * BLOCK + BLOCK / 2) / TILE;
        b = [Math.round(x2lon(bx, z) * 1e5) / 1e5, Math.round(y2lat(by, z) * 1e5) / 1e5, 0, 0, 0, 0];
        blocks.set(k, b);
      }
      b[2 + c] += 1;
    }
  }
  return [...blocks.values()];
}

async function decodeNode(buf) {
  const { PNG } = await import(/* @vite-ignore */ 'pngjs');
  return PNG.sync.read(Buffer.from(buf)).data;
}
async function decodeBrowser(buf) {
  const bmp = await createImageBitmap(new Blob([buf], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, bmp.width, bmp.height).data;
}

/**
 * Read the whole island's traffic now, or with `typicalAt` Google's typical traffic for that hour of
 * the week. Returns { at, zoom, tiles, failed, counts, blocks, typical }, where counts are road pixels
 * by class island-wide and blocks the placed tallies; null if too few tiles load.
 */
export async function fetchTraffic({ concurrency = 8, timeout = 15000, typicalAt = null } = {}) {
  const week = typicalAt ? secondsIntoWeek(typicalAt) : null;
  const decode = typeof window === 'undefined' ? decodeNode : decodeBrowser;
  const tiles = trafficTiles();
  const blocks = [];
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < tiles.length) {
      const n = next;
      next += 1;
      const [x, y] = tiles[n];
      try {
        const res = await fetch(tileURL(x, y, TRAFFIC_ZOOM, n, week), { signal: AbortSignal.timeout(timeout) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        if (buf.byteLength < 100) continue; // an empty tile: no roads drawn
        blocks.push(...tallyTile(await decode(buf), x, y, TRAFFIC_ZOOM));
      } catch {
        failed += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (failed > tiles.length * 0.1) return null; // a partial island would skew the shares
  const counts = { fast: 0, moderate: 0, slow: 0, jammed: 0 };
  for (const b of blocks) TRAFFIC_CLASSES.forEach((c, i) => { counts[c.id] += b[2 + i]; });
  return { at: (typicalAt ?? new Date()).toISOString(), zoom: TRAFFIC_ZOOM, tiles: tiles.length, failed, counts, blocks, typical: week != null };
}

/** Share (%) of road drawn without delays, from class counts. */
export function freeFlowShare(c) {
  const total = c ? c.fast + c.moderate + c.slow + c.jammed : 0;
  return total ? (c.fast / total) * 100 : null;
}
