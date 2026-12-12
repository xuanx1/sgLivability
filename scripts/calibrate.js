// Calibrate the road-traffic curve from the readings the recorder has kept.
//
//   node scripts/calibrate.js            from the readings recorded so far
//   node scripts/calibrate.js --typical  from Google's typical traffic for all 168 hours of the week
//
// Google keeps no past live traffic, but it draws its typical traffic for any hour of the week. With
// --typical the whole island is read at every hour of the week (77 tiles each), and every planning
// area at every hour is one value of the spread. Otherwise this reads every logged reading that
// carries traffic, and prints the spread of
// the free-flow score (city-wide, and every area at every reading, weighted equally) with the curve
// it implies, in the same form as the model's other spread-based curves: the 10th percentile scores
// 35, the 25th 55, the median 70, the 75th 85 and the 90th 95; and, from the readings that also kept
// Google's typical traffic for the same moment, the percentile mapping of typical onto live traffic
// (the traffic metric's typicalToLive), which lets re-scored past days carry traffic. It changes
// nothing: paste both into shared/model.js once at least a full week has been recorded.
import fs from 'node:fs/promises';
import path from 'node:path';

const DIR = path.resolve('data/readings');
const ANCHORS = [[0.1, 35], [0.25, 55], [0.5, 70], [0.75, 85], [0.9, 95]];
const MIN_DAYS = 7;

const pct = (sorted, q) => {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo);
};

const report = (label, xs) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return console.log(`${label}: no readings`);
  const pts = ANCHORS.map(([q, score]) => [Number(pct(s, q).toFixed(1)), score]);
  // Keep the curve rising where neighbouring percentiles tie.
  for (let i = 1; i < pts.length; i += 1) if (pts[i][0] <= pts[i - 1][0]) pts[i][0] = Number((pts[i - 1][0] + 0.1).toFixed(1));
  const curve = [[0, 0], ...pts.filter(([x]) => x < 100), [100, 100]];
  console.log(`${label}: ${s.length} readings, min ${s[0].toFixed(1)}, max ${s.at(-1).toFixed(1)}`);
  console.log(`  10/25/50/75/90th: ${ANCHORS.map(([q]) => pct(s, q).toFixed(1)).join(' / ')}`);
  console.log(`  curve: ${JSON.stringify(curve)}`);
};

const city = [];
const areas = [];
const pairedTypical = [];
const pairedLive = [];
const days = new Set();
const hours = new Set();

if (process.argv.includes('--typical')) {
  const { fetchTraffic, TRAFFIC_CLASSES } = await import('../server/traffic.js');
  const { trafficByArea, MIN_TRAFFIC_PIXELS } = await import('../server/compute.js');
  const { getStatic } = await import('../server/static-data.js');
  const stat = await getStatic();
  const POINTS = [100, 67, 33, 0];
  const score = (t, min) => {
    const n = t.reduce((a, b) => a + b, 0);
    return n >= min ? t.reduce((a, v, i) => a + v * POINTS[i], 0) / n : null;
  };
  const sunday = new Date('2026-12-06T00:00:00+08:00');
  for (let h = 0; h < 168; h += 1) {
    const t = await fetchTraffic({ typicalAt: new Date(sunday.getTime() + h * 3600e3) });
    if (!t) { console.log(`hour ${h}: too many tiles failed`); continue; }
    hours.add(h);
    const c = score(TRAFFIC_CLASSES.map((k) => t.counts[k.id]), 1);
    city.push(c);
    for (const tally of Object.values(trafficByArea(stat.areas, t) || {})) {
      const v = score(tally, MIN_TRAFFIC_PIXELS);
      if (v != null) areas.push(v);
    }
    if (h % 24 === 23) console.log(`  read to ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Math.floor(h / 24)]} 23:00, city ${c.toFixed(1)}`);
  }
  console.log(`Typical traffic read for ${hours.size} of the week's 168 hours.`);
  report('City', city);
  report('Areas', areas);
  process.exit(0);
}

for (const f of (await fs.readdir(DIR)).filter((n) => n.endsWith('.jsonl')).sort()) {
  for (const line of (await fs.readFile(path.join(DIR, f), 'utf8')).split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e.traffic) continue;
    const sgt = new Date(new Date(e.at).getTime() + 8 * 3600e3);
    days.add(sgt.toISOString().slice(0, 10));
    hours.add(`${sgt.getUTCDay()}-${sgt.getUTCHours()}`);
    if (typeof e.readings?.traffic === 'number') city.push(e.readings.traffic);
    for (const v of Object.values(e.traffic.areas || {})) if (typeof v === 'number') areas.push(v);
    // Typical traffic read at the same moment: both sides of the typical-to-live mapping.
    const t = e.trafficTypical;
    if (t) {
      if (typeof t.city === 'number' && typeof e.readings?.traffic === 'number') { pairedTypical.push(t.city); pairedLive.push(e.readings.traffic); }
      for (const [name, v] of Object.entries(t.areas || {})) {
        const live = e.traffic.areas?.[name];
        if (typeof v === 'number' && typeof live === 'number') { pairedTypical.push(v); pairedLive.push(live); }
      }
    }
  }
}


console.log(`Traffic recorded on ${days.size} day(s), ${hours.size} of the week's 168 hours.`);
if (days.size < MIN_DAYS) console.log(`Not enough yet: wait for at least ${MIN_DAYS} days before using the curve.`);
report('City', city);
report('Areas', areas);

// Typical traffic onto the live scale: the same percentile of each, every 5th percentile.
if (pairedTypical.length) {
  const t = [...pairedTypical].sort((a, b) => a - b);
  const l = [...pairedLive].sort((a, b) => a - b);
  const map = [];
  for (let q = 0; q <= 100; q += 5) {
    const x = Number(pct(t, q / 100).toFixed(1));
    const y = Number(pct(l, q / 100).toFixed(1));
    if (!map.length || x > map.at(-1)[0]) map.push([x, y]);
  }
  if (map[0][0] > 0) map.unshift([0, 0]);
  if (map.at(-1)[0] < 100) map.push([100, 100]);
  console.log(`Typical against live: ${t.length} pairs (city and areas).`);
  console.log(`  typicalToLive: ${JSON.stringify(map)}`);
} else {
  console.log('Typical against live: no pairs yet (each recorded reading from now on keeps one).');
}
