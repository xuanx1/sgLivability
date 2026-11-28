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
