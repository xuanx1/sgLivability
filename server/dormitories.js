// Migrant-worker dormitories: where some 450,000 work-permit holders sleep.
//
// They are not residents, so the General Household Survey does not count them. MOM publishes every
// licensed dormitory's address (scripts/dormitories.js places each by postcode) but not its beds;
// the beds are published only in total by licence class. So each dormitory's beds are estimated:
// dormitories are ranked by the permitted floor area of the land parcel they stand on (URA Master
// Plan 2025), the largest take the largest class's places (the 60 largest the Class 4 beds, and so
// on down), and each class's beds are shared within it by floor area. Dormitories at one parcel
// share its floor area. Occupied beds are the beds times the published occupancy rate.
//
// A parcel stands for a dormitory only when the dormitory was placed at its own address (postcode
// or house) and the parcel is zoned for something a dormitory can be built on: one placed only to a
// street, a junction or a place (construction-site quarters, fish farms), or one that falls in open
// space, a port, the sea, a road or the like (whole coastlines and estates, millions of square
// metres), gets no floor area and takes the smallest class's share.

import { readCacheOrSeed } from './seed.js';
import { bboxOf, locate, polygonsContain, toPolygons } from './geo.js';

// Licensed dormitories and beds by class at 30 June 2026 (MOM, as reported by Knight Frank,
// "Worker Dormitories in Singapore, H1 2026"), largest class first, and the occupancy rate then.
const PRECISE = new Set(['osm-postcode', 'postcode', 'address', 'osm-address', 'arcgis', 'google-postcode']);
const NOT_A_DORM_PARCEL = /OPEN SPACE|PORT|AIRPORT|WATERBODY|ROAD|PARK|UTILITY|EDUCATIONAL|SPORTS|CIVIC|HEALTH|WORSHIP|CEMETERY|BEACH|TRANSIT|TRANSPORT|RAIL/;

export const DORM_STOCK = {
  asOf: '2026-06-30',
  source: 'Ministry of Manpower licensed dormitory stock, via Knight Frank Research, Worker Dormitories in Singapore H1 2026',
  classes: [
    { cls: 4, dorms: 60, beds: 287837 },
    { cls: 3, dorms: 175, beds: 86211 },
    { cls: 2, dorms: 292, beds: 53122 },
    { cls: 1, dorms: 1039, beds: 40158 },
  ],
  occupancy: 0.958,
};

/** Every parcel of the land-use layer that a dormitory stands on, with its permitted floor area. */
function parcelsUnder(points, landUseGeo) {
  const cell = 0.005;
  const grid = new Map();
  points.forEach((p, i) => {
    const k = `${Math.floor(p.lon / cell)}:${Math.floor(p.lat / cell)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  });
  const parcelOf = points.map(() => null);
  for (const f of landUseGeo.features) {
    if (!f.geometry) continue;
    const polygons = toPolygons(f.geometry);
    const bbox = bboxOf(polygons);
    const [x0, y0, x1, y1] = bbox;
    for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i += 1) {
      for (let j = Math.floor(y0 / cell); j <= Math.floor(y1 / cell); j += 1) {
        for (const n of grid.get(`${i}:${j}`) || []) {
          if (parcelOf[n] || !polygonsContain({ polygons, bbox }, points[n].lon, points[n].lat)) continue;
          const p = f.properties || {};
          const area = Number(p['SHAPE.AREA']) || 0;
          const gpr = Number(p.GPR);
          // A plot ratio decided case by case (or none) counts the land area once.
          parcelOf[n] = { key: `${x0},${y0},${area}`, floor: area * (Number.isFinite(gpr) && gpr > 0 ? gpr : 1), use: p.LU_DESC || null };
        }
      }
    }
  }
  return parcelOf;
}

/**
 * People sleeping in dormitories, by planning area: { people, areas: { NAME: n }, dorms, placed, ... }.
 * Null when the dormitory list is not available.
 */
export async function placeDormitories(areas, landUseGeo) {
  const list = await readCacheOrSeed('dormitories.json');
  if (!list?.dormitories?.length) return null;
  const placed = list.dormitories.filter((d) => Number.isFinite(d.lon) && Number.isFinite(d.lat));
  const parcels = parcelsUnder(placed, landUseGeo)
    .map((p, i) => (p && PRECISE.has(placed[i].by) && !NOT_A_DORM_PARCEL.test(p.use || '') ? p : null));
  const share = new Map();
  for (const p of parcels) if (p) share.set(p.key, (share.get(p.key) || 0) + 1);
  const dorms = placed.map((d, i) => ({
    lon: d.lon, lat: d.lat,
    // Unmatched to a parcel: the smallest floor area, so it takes the smallest class's share.
    floor: parcels[i] ? parcels[i].floor / share.get(parcels[i].key) : 0,
  }));
  dorms.sort((a, b) => b.floor - a.floor);

  // Largest dormitories take the largest class; the last class takes every dormitory left over.
  let at = 0;
  const classes = DORM_STOCK.classes;
  classes.forEach((c, ci) => {
    const group = dorms.slice(at, ci === classes.length - 1 ? dorms.length : at + c.dorms);
    at += group.length;
    const floor = group.reduce((t, d) => t + Math.max(d.floor, 1), 0);
    for (const d of group) d.beds = (c.beds * Math.max(d.floor, 1)) / floor;
  });

  const out = {};
  let people = 0;
  for (const d of dorms) {
    const n = (d.beds || 0) * DORM_STOCK.occupancy;
    people += n;
    const ai = locate(areas, d.lon, d.lat);
    if (ai >= 0) out[areas[ai].name] = (out[areas[ai].name] || 0) + n;
  }
  for (const k of Object.keys(out)) out[k] = Math.round(out[k]);
  return {
    people: Math.round(people),
    areas: out,
    dorms: list.dormitories.length,
    placed: placed.length,
    onParcels: parcels.filter(Boolean).length,
    listAsOf: list.listAsOf,
    listBuiltAt: list.builtAt,
    stockAsOf: DORM_STOCK.asOf,
    occupancy: DORM_STOCK.occupancy,
  };
}
