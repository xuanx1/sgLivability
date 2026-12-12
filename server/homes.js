// Where people live, and how far they walk from home.
//
// Residents are counted by subzone and dwelling type in the General Household Survey 2025. They are
// placed on the homes the URA Master Plan 2025 land-use layer zones for them:
//   HDB residents      on the HDB blocks (HDB building footprints) in their subzone
//   condo residents    on the subzone's other non-landed residential land
//   landed residents   on the subzone's landed housing lots (plot ratio "LND")
//   others             on any residential land in the subzone
// Within a subzone, residents of a type are shared across its parcels in proportion to permitted floor
// area: parcel area times gross plot ratio (a parcel whose plot ratio is set case by case takes the
// median plot ratio of its type in the planning area). An HDB parcel's share is split between its
// blocks by footprint. From each home, the walk to the nearest bus stop, rail station exit and hawker
// centre is routed over the OpenStreetMap path network (server/walknet.js), at 80 metres a minute.
// Where the network is not available, or a home is more than 300 metres from it, the walk is the
// straight-line distance times a detour factor of 1.3.
//
// Shelter: of the routed walk from each home to its nearest bus stop or station exit, the share under
// cover: along covered ways mapped in OpenStreetMap (covered walkways and linkways, arcades, covered
// steps, pedestrian underpasses and indoor corridors), and on the short leg from the home to the path
// network, every 10 metres sampled, where it lies inside an HDB block's footprint (its void deck) or
// within 15 metres of a covered way. Without the network the straight line is sampled the same way.
// A roof covers the walk from rain and from the sun alike.

import { bboxOf, centroidOf, polygonsContain, toPolygons } from './geo.js';
import { multiSourceRoute, walkFrom } from './walknet.js';

export const WALK_M_PER_MIN = 80;
export const DETOUR = 1.3;
export const BUS_WALK_M = 400; // a five-minute walk
export const RAIL_WALK_M = 800; // a ten-minute walk, the Land Transport Master Plan 2040 measure
export const PARK_WALK_M = 800; // a ten-minute walk, the NParks goal for 2030
export const SHELTER_NEAR_M = 15; // a sample this close to a covered way is under it
const SAMPLE_M = 10;
const KX = 111320 * Math.cos((1.35 * Math.PI) / 180); // metres per degree of longitude in Singapore
const KY = 110574; // metres per degree of latitude

const RESIDENTIAL = /RESIDENTIAL/;

/** Nearest-point lookup on a coarse grid. Points are [lon, lat]; returns { d: metres, p }. */
function nearestIndex(points, cell = 0.005) {
  const grid = new Map();
  const key = (i, j) => `${i}:${j}`;
  for (const p of points) {
    const k = key(Math.floor(p[0] / cell), Math.floor(p[1] / cell));
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(p);
  }
  return (lon, lat) => {
    const ci = Math.floor(lon / cell);
    const cj = Math.floor(lat / cell);
    let best = Infinity;
    let at = null;
    for (let r = 0; r < 60; r += 1) {
      for (let i = ci - r; i <= ci + r; i += 1) {
        for (let j = cj - r; j <= cj + r; j += 1) {
          if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== r) continue;
          for (const p of grid.get(key(i, j)) || []) {
            const d = Math.hypot((p[0] - lon) * KX, (p[1] - lat) * KY);
            if (d < best) { best = d; at = p; }
          }
        }
      }
      // Anything in a ring further out is at least r cells away.
      if (best <= r * cell * KY) break;
    }
    return { d: best, p: at };
  };
}

/** Whether a point lies within `near` metres of any of the polylines ([lon, lat] points). */
function nearLines(lines, near) {
  const cell = 0.0005; // about 55 m, more than `near`: a 3 x 3 block of cells around a point suffices
  const grid = new Map();
  const add = (i, j, seg) => { const k = `${i}:${j}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(seg); };
  for (const line of lines) {
    for (let n = 1; n < line.length; n += 1) {
      const a = line[n - 1];
      const b = line[n];
      const seg = [(a[0]) * KX, a[1] * KY, b[0] * KX, b[1] * KY];
      for (let i = Math.floor(Math.min(a[0], b[0]) / cell); i <= Math.floor(Math.max(a[0], b[0]) / cell); i += 1) {
        for (let j = Math.floor(Math.min(a[1], b[1]) / cell); j <= Math.floor(Math.max(a[1], b[1]) / cell); j += 1) add(i, j, seg);
      }
    }
  }
  const near2 = near * near;
  return (lon, lat) => {
    const x = lon * KX;
    const y = lat * KY;
    const ci = Math.floor(lon / cell);
    const cj = Math.floor(lat / cell);
    for (let i = ci - 1; i <= ci + 1; i += 1) {
      for (let j = cj - 1; j <= cj + 1; j += 1) {
        for (const [x0, y0, x1, y1] of grid.get(`${i}:${j}`) || []) {
          const dx = x1 - x0;
          const dy = y1 - y0;
          const len2 = dx * dx + dy * dy;
          const t = len2 ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len2)) : 0;
          const ex = x0 + t * dx - x;
          const ey = y0 + t * dy - y;
          if (ex * ex + ey * ey <= near2) return true;
        }
      }
    }
    return false;
  };
}

/** Bounding-box bucket index over shapes, for point-in-polygon lookups. */
function shapeIndex(shapes, cell = 0.01) {
  const grid = new Map();
  shapes.forEach((s, n) => {
    const [x0, y0, x1, y1] = s.bbox;
    for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i += 1) {
      for (let j = Math.floor(y0 / cell); j <= Math.floor(y1 / cell); j += 1) {
        const k = `${i}:${j}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(n);
      }
    }
  });
  return (lon, lat) => {
    for (const n of grid.get(`${Math.floor(lon / cell)}:${Math.floor(lat / cell)}`) || []) {
      if (polygonsContain(shapes[n], lon, lat)) return n;
    }
    return -1;
  };
}

const num = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0; // '-' means none
};

/** Subzone residents by dwelling type, from the General Household Survey 2025 table. */
function subzoneResidents(records) {
  const out = new Map(); // "AREA|SUBZONE" → { hdb, condo, landed, others }
  let area = null;
  for (const r of records) {
    const name = String(r.Number || '');
    if (name === 'Total') continue;
    const m = /^(.*) - Total$/.exec(name);
    if (m) { area = m[1].toUpperCase(); continue; }
    out.set(`${area}|${name.toUpperCase()}`, {
      hdb: num(r.HDBDwellings_Total), condo: num(r.CondominiumandOtherApartments), landed: num(r.LandedProperties), others: num(r.Others),
    });
  }
  return out;
}

function weightedMedian(pairs) {
  const s = pairs.filter(([, w]) => w > 0).sort((a, b) => a[0] - b[0]);
  const total = s.reduce((t, [, w]) => t + w, 0);
  let acc = 0;
  for (const [v, w] of s) { acc += w; if (acc >= total / 2) return v; }
  return null;
}

/**
 * Build the home points and the walking access of every planning area and of the island.
 * `areas` are the planning areas (with polygons and bbox); the rest are downloaded datasets.
 */
export function buildHomes({ areas, subzonesGeo, landUseGeo, hdbGeo, population, busStops, railExits, hawkers, coveredWays = null, walkNet = null, amenities = null }) {
  const subzones = subzonesGeo.features.map((f) => {
    const polygons = toPolygons(f.geometry);
    return { key: `${f.properties.PLN_AREA_N}|${f.properties.SUBZONE_N}`, area: f.properties.PLN_AREA_N, polygons, bbox: bboxOf(polygons) };
  });
  const inSubzone = shapeIndex(subzones);

  // Residential parcels, with their subzone and type.
  const parcels = [];
  for (const f of landUseGeo.features) {
    const p = f.properties || {};
    if (!RESIDENTIAL.test(p.LU_DESC || '') || !f.geometry) continue;
    const polygons = toPolygons(f.geometry);
    const c = centroidOf(polygons);
    const sz = inSubzone(c.lon, c.lat);
    if (sz < 0) continue;
    const gpr = Number(p.GPR);
    parcels.push({
      polygons, bbox: bboxOf(polygons), lon: c.lon, lat: c.lat, sz, area: Number(p['SHAPE.AREA']) || 0,
      landed: p.GPR === 'LND', gpr: Number.isFinite(gpr) && gpr > 0 ? gpr : null, blocks: [],
    });
  }
  const inParcel = shapeIndex(parcels.filter((x) => !x.landed).map((x) => x), 0.005);
  const nonLanded = parcels.filter((x) => !x.landed);

  // HDB blocks, and the parcels they stand on.
  const blocks = [];
  for (const f of hdbGeo.features) {
    if (!f.geometry) continue;
    const polygons = toPolygons(f.geometry);
    const c = centroidOf(polygons);
    const sz = inSubzone(c.lon, c.lat);
    if (sz < 0) continue;
    const footprint = Number(f.properties?.['SHAPE.AREA']) || 1;
    const b = { lon: c.lon, lat: c.lat, sz, footprint, polygons, bbox: bboxOf(polygons) };
    blocks.push(b);
    const pi = inParcel(c.lon, c.lat);
    if (pi >= 0) nonLanded[pi].blocks.push(b);
  }

  // Permitted floor area of each parcel; a case-by-case plot ratio takes its type's median in the area.
  const typeOf = (x) => (x.landed ? 'landed' : x.blocks.length ? 'hdb' : 'condo');
  const gprs = new Map();
  for (const x of parcels) {
    if (x.gpr == null) continue;
    const k = `${subzones[x.sz].area}|${typeOf(x)}`;
    if (!gprs.has(k)) gprs.set(k, []);
    gprs.get(k).push(x.gpr);
  }
  const median = (a) => { const s = [...a].sort((p, q) => p - q); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const islandGpr = median(parcels.filter((x) => x.gpr != null && !x.landed).map((x) => x.gpr));
  for (const x of parcels) {
    const g = x.landed ? 1 : x.gpr ?? (gprs.has(`${subzones[x.sz].area}|${typeOf(x)}`) ? median(gprs.get(`${subzones[x.sz].area}|${typeOf(x)}`)) : islandGpr);
    x.weight = x.area * g;
  }

  // Place residents on homes.
  const residents = subzoneResidents(population);
  const homes = []; // { lon, lat, people, area }
  const fallback = { anyResidential: 0, subzoneCentre: 0, unplaced: 0 };
  const bySubzone = subzones.map(() => ({ hdb: [], condo: [], landed: [] }));
  for (const x of parcels) bySubzone[x.sz][typeOf(x)].push(x);

  const spread = (people, list, sz) => {
    const total = list.reduce((t, x) => t + x.weight, 0);
    if (!total) return false;
    for (const x of list) {
      const share = (people * x.weight) / total;
      if (x.blocks.length) {
        const fp = x.blocks.reduce((t, b) => t + b.footprint, 0);
        for (const b of x.blocks) homes.push({ lon: b.lon, lat: b.lat, people: (share * b.footprint) / fp, area: subzones[sz].area });
      } else {
        homes.push({ lon: x.lon, lat: x.lat, people: share, area: subzones[sz].area });
      }
    }
    return true;
  };

  subzones.forEach((s, sz) => {
    const r = residents.get(s.key);
    if (!r) return;
    const all = [...bySubzone[sz].hdb, ...bySubzone[sz].condo, ...bySubzone[sz].landed];
    for (const [type, people] of [['hdb', r.hdb], ['condo', r.condo], ['landed', r.landed], ['others', r.others]]) {
      if (!people) continue;
      if (type !== 'others' && spread(people, bySubzone[sz][type], sz)) continue;
      if (spread(people, all, sz)) { if (type !== 'others') fallback.anyResidential += people; continue; }
      // No residential land in the subzone (a camp, a hostel on other land): its centre.
      const c = centroidOf(s.polygons);
      homes.push({ lon: c.lon, lat: c.lat, people, area: s.area });
      fallback.subzoneCentre += people;
    }
  });

  // Walks from every home.
  const toBus = nearestIndex(busStops);
  const toRail = nearestIndex(railExits);
  const toHawker = nearestIndex(hawkers);
  const covered = coveredWays?.length ? nearLines(coveredWays, SHELTER_NEAR_M) : null;
  const inBlock = shapeIndex(blocks, 0.002);
  /** Share of the straight line from a home to a point that is under cover. */
  const shelterOf = (h, p, metres) => {
    const n = Math.max(1, Math.ceil(metres / SAMPLE_M));
    let under = 0;
    for (let k = 0; k < n; k += 1) {
      const t = (k + 0.5) / n;
      const lon = h.lon + (p[0] - h.lon) * t;
      const lat = h.lat + (p[1] - h.lat) * t;
      if (covered?.(lon, lat) || inBlock(lon, lat) >= 0) under += 1;
    }
    return under / n;
  };
  // Routed walks: one search over the path network from every destination of a kind at once.
  const route = walkNet ? (targets) => walkFrom(walkNet.graph, walkNet.snap, multiSourceRoute(walkNet.graph, walkNet.snap, targets)) : null;
  const walkBus = route?.(busStops);
  const walkRail = route?.(railExits);
  const walkHawker = route?.(hawkers);
  const walkStop = route?.([...busStops, ...railExits]);
  const coords = walkNet?.graph.coords;
  // Everyday amenities: the walk to the nearest of each kind, routed where the network allows.
  const AMENITY = ['park', 'clinic', 'grocery', 'school'];
  const amenityWalk = Object.fromEntries(AMENITY.filter((k) => amenities?.[k]?.length).map((k) => {
    const straight = nearestIndex(amenities[k]);
    const routedTo = route?.(amenities[k]);
    return [k, (lon, lat) => routedTo?.(lon, lat)?.metres ?? straight(lon, lat).d * DETOUR];
  }));
  const routed = { homes: 0, straight: 0 };
  const acc = new Map();
  const get = (k) => { if (!acc.has(k)) acc.set(k, { people: 0, bus: 0, rail: 0, walks: [], shelter: 0, park: 0, clinic: [], grocery: [], school: [] }); return acc.get(k); };
  for (const h of homes) {
    const nb = toBus(h.lon, h.lat);
    const nr = toRail(h.lon, h.lat);
    const rb = walkBus?.(h.lon, h.lat);
    const rr = walkRail?.(h.lon, h.lat);
    const rh = walkHawker?.(h.lon, h.lat);
    const rs = walkStop?.(h.lon, h.lat);
    if (rs?.metres != null) routed.homes += 1; else routed.straight += 1;
    const bus = rb?.metres ?? nb.d * DETOUR;
    const rail = rr?.metres ?? nr.d * DETOUR;
    const hawk = (rh?.metres ?? toHawker(h.lon, h.lat).d * DETOUR) / WALK_M_PER_MIN;
    let shelter = null;
    if (rs?.metres > 0) {
      // Along the route as mapped, plus the leg from the home to the network (void deck, linkway).
      const leg = rs.snapMetres > 0 ? shelterOf(h, [coords[rs.node * 2], coords[rs.node * 2 + 1]], rs.snapMetres) * rs.snapMetres : 0;
      shelter = Math.min(1, (rs.coveredMetres + leg) / rs.metres);
    } else if (covered) {
      const stop = nb.d <= nr.d ? nb : nr;
      shelter = stop.p ? shelterOf(h, stop.p, stop.d) : null;
    }
    const am = Object.fromEntries(Object.entries(amenityWalk).map(([k, f]) => [k, f(h.lon, h.lat)]));
    for (const k of [h.area, '*']) {
      const a = get(k);
      if (am.park != null && am.park <= PARK_WALK_M) a.park += h.people;
      for (const t of ['clinic', 'grocery', 'school']) if (am[t] != null) a[t].push([am[t] / WALK_M_PER_MIN, h.people]);
      a.people += h.people;
      if (bus <= BUS_WALK_M) a.bus += h.people;
      if (rail <= RAIL_WALK_M) a.rail += h.people;
      a.walks.push([hawk, h.people]);
      if (shelter != null) a.shelter += shelter * h.people;
    }
  }
  const summarise = (a) => (a && a.people > 0 ? {
    residents: Math.round(a.people),
    busAccess: (a.bus / a.people) * 100,
    railAccess: (a.rail / a.people) * 100,
    walkMinutes: weightedMedian(a.walks),
    shelter: covered || walkNet ? (a.shelter / a.people) * 100 : null,
    parkAccess: amenityWalk.park ? (a.park / a.people) * 100 : null,
    clinicWalk: a.clinic.length ? weightedMedian(a.clinic) : null,
    groceryWalk: a.grocery.length ? weightedMedian(a.grocery) : null,
    schoolWalk: a.school.length ? weightedMedian(a.school) : null,
  } : null);

  return {
    city: summarise(acc.get('*')),
    areas: Object.fromEntries(areas.map((a) => [a.name, summarise(acc.get(a.name))])),
    stats: {
      parcels: parcels.length, hdbBlocks: blocks.length, homes: homes.length, coveredWays: coveredWays?.length ?? 0,
      routedHomes: routed.homes, straightLineHomes: routed.straight, walkNetworkBuiltAt: walkNet?.builtAt ?? null,
      placedOnAnyResidential: Math.round(fallback.anyResidential), placedAtSubzoneCentre: Math.round(fallback.subzoneCentre),
    },
  };
}
