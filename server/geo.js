// Small geometry toolkit: point-in-polygon, distances, centroids, and an SVG projection.

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;

export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** GeoJSON Polygon | MultiPolygon → array of polygons, each an array of rings of [lon, lat]. */
export function toPolygons(geometry) {
  if (geometry.type === 'Polygon') return [geometry.coordinates];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}

function ringContains(ring, lon, lat) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function bboxOf(polygons) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const poly of polygons) for (const [x, y] of poly[0]) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

export function polygonsContain(area, lon, lat) {
  const [minX, minY, maxX, maxY] = area.bbox;
  if (lon < minX || lon > maxX || lat < minY || lat > maxY) return false;
  for (const poly of area.polygons) {
    if (ringContains(poly[0], lon, lat)) {
      let inHole = false;
      for (let h = 1; h < poly.length; h += 1) if (ringContains(poly[h], lon, lat)) { inHole = true; break; }
      if (!inHole) return true;
    }
  }
  return false;
}

/** Index of the area containing a point, or -1. */
export function locate(areas, lon, lat) {
  for (let i = 0; i < areas.length; i += 1) if (polygonsContain(areas[i], lon, lat)) return i;
  return -1;
}

function ringAreaCentroid(ring) {
  let a = 0; let cx = 0; let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f; cx += (ring[j][0] + ring[i][0]) * f; cy += (ring[j][1] + ring[i][1]) * f;
  }
  a /= 2;
  return { area: Math.abs(a), lon: cx / (6 * a), lat: cy / (6 * a) };
}

/** Centroid of the largest polygon (so island groups centre on their main island). */
export function centroidOf(polygons) {
  let best = null;
  for (const poly of polygons) {
    const c = ringAreaCentroid(poly[0]);
    if (!best || c.area > best.area) best = c;
  }
  return { lat: best.lat, lon: best.lon };
}

/** Sample points on a regular grid inside an area, ~`stepM` metres apart. */
export function gridSample(area, stepM = 350) {
  const [minX, minY, maxX, maxY] = area.bbox;
  const dLat = stepM / 111320;
  const dLon = stepM / (111320 * Math.cos(rad((minY + maxY) / 2)));
  const pts = [];
  for (let lat = minY + dLat / 2; lat < maxY; lat += dLat) {
    for (let lon = minX + dLon / 2; lon < maxX; lon += dLon) {
      if (polygonsContain(area, lon, lat)) pts.push([lon, lat]);
    }
  }
  if (!pts.length) { const c = centroidOf(area.polygons); pts.push([c.lon, c.lat]); }
  return pts;
}

/** Build an SVG projection that fits all areas into a given width. */
export function makeProjection(areas, width = 1000, pad = 6) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const a of areas) {
    const [x0, y0, x1, y1] = a.bbox;
    minX = Math.min(minX, x0); minY = Math.min(minY, y0);
    maxX = Math.max(maxX, x1); maxY = Math.max(maxY, y1);
  }
  const k = Math.cos(rad((minY + maxY) / 2));
  const spanX = (maxX - minX) * k;
  const spanY = maxY - minY;
  const scale = (width - pad * 2) / spanX;
  const height = Math.round(spanY * scale + pad * 2);
  const project = ([lon, lat]) => [pad + (lon - minX) * k * scale, pad + (maxY - lat) * scale];
  return { width, height, project };
}

/** Project polygons to a compact SVG path, dropping points closer than `tol` px. */
export function toPath(polygons, project, tol = 0.6) {
  const parts = [];
  for (const poly of polygons) {
    for (const ring of poly) {
      const pts = [];
      let last = null;
      for (const p of ring) {
        const [x, y] = project(p);
        if (last && Math.abs(x - last[0]) < tol && Math.abs(y - last[1]) < tol) continue;
        pts.push([x, y]);
        last = [x, y];
      }
      if (pts.length < 3) continue;
      parts.push(`M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`);
    }
  }
  return parts.join('');
}

export function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/**
 * SVY21 (Singapore's survey grid, as used by HDB and URA) to WGS84 latitude and longitude: the inverse
 * transverse Mercator projection with SVY21's published origin and false northing and easting.
 */
export function svy21ToWGS84(northing, easting) {
  const a = 6378137;
  const f = 1 / 298.257223563;
  const oLat = 1.366666;
  const oLon = 103.833333;
  const oN = 38744.572;
  const oE = 28001.642;
  const k = 1;
  const rad = Math.PI / 180;
  const b = a * (1 - f);
  const e2 = 2 * f - f * f;
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const A0 = 1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256;
  const A2 = (3 / 8) * (e2 + e4 / 4 + (15 * e6) / 128);
  const A4 = (15 / 256) * (e4 + (3 * e6) / 4);
  const A6 = (35 * e6) / 3072;
  const meridian = (lat) => { const l = lat * rad; return a * (A0 * l - A2 * Math.sin(2 * l) + A4 * Math.sin(4 * l) - A6 * Math.sin(6 * l)); };
  const Mprime = meridian(oLat) + (northing - oN) / k;
  const n = (a - b) / (a + b);
  const n2 = n * n; const n3 = n2 * n; const n4 = n2 * n2;
  const G = a * (1 - n) * (1 - n2) * (1 + (9 * n2) / 4 + (225 * n4) / 64) * rad;
  const sigma = (Mprime * Math.PI) / (180 * G);
  const latP = sigma + ((3 * n) / 2 - (27 * n3) / 32) * Math.sin(2 * sigma) + ((21 * n2) / 16 - (55 * n4) / 32) * Math.sin(4 * sigma)
    + ((151 * n3) / 96) * Math.sin(6 * sigma) + ((1097 * n4) / 512) * Math.sin(8 * sigma);
  const s2 = Math.sin(latP) ** 2;
  const rho = (a * (1 - e2)) / (1 - e2 * s2) ** 1.5;
  const v = a / Math.sqrt(1 - e2 * s2);
  const psi = v / rho; const psi2 = psi * psi; const psi3 = psi2 * psi; const psi4 = psi3 * psi;
  const t = Math.tan(latP); const t2 = t * t; const t4 = t2 * t2; const t6 = t4 * t2;
  const Ep = easting - oE;
  const x = Ep / (k * v); const x3 = x ** 3; const x5 = x ** 5; const x7 = x ** 7;
  const lf = t / (k * rho);
  const lat = latP - lf * ((Ep * x) / 2)
    + lf * ((Ep * x3) / 24) * (-4 * psi2 + 9 * psi * (1 - t2) + 12 * t2)
    - lf * ((Ep * x5) / 720) * (8 * psi4 * (11 - 24 * t2) - 12 * psi3 * (21 - 71 * t2) + 15 * psi2 * (15 - 98 * t2 + 15 * t4) + 180 * psi * (5 * t2 - 3 * t4) + 360 * t4)
    + lf * ((Ep * x7) / 40320) * (1385 - 3633 * t2 + 4095 * t4 + 1575 * t6);
  const sec = 1 / Math.cos(latP);
  const lon = oLon * rad + x * sec
    - ((x3 * sec) / 6) * (psi + 2 * t2)
    + ((x5 * sec) / 120) * (-4 * psi3 * (1 - 6 * t2) + psi2 * (9 - 68 * t2) + 72 * psi * t2 + 24 * t4)
    - ((x7 * sec) / 5040) * (61 + 662 * t2 + 1320 * t4 + 720 * t6);
  return { lat: lat / rad, lon: lon / rad };
}
