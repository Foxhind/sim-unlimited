import { latLonToEnu } from './geodesy';
import type { LonLat } from './osm-types';

/** Convex hull (monotone chain), counter-clockwise, no repeated point. */
export function convexHull(pts: LonLat[]): LonLat[] {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: LonLat, a: LonLat, b: LonLat) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: LonLat[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: LonLat[] = [];
  for (let k = p.length - 1; k >= 0; k--) {
    const q = p[k];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Negative inside the footprint, positive outside it or in a hole. Rings are closed. */
export function signedOutlineDistance(rings: LonLat[][], x: number, y: number): number {
  let inside = false;
  let nearest = Infinity;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1];
      const [bx, by] = ring[i];
      const dx = bx - ax, dy = by - ay;
      const length2 = dx * dx + dy * dy;
      if (!length2) continue;
      if ((ay > y) !== (by > y) && x < ax + dx * (y - ay) / dy) inside = !inside;
      const fraction = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length2));
      nearest = Math.min(nearest, (x - ax - dx * fraction) ** 2 + (y - ay - dy * fraction) ** 2);
    }
  }
  return (inside ? -1 : 1) * Math.sqrt(nearest);
}

export function projectOutline(rings: LonLat[][], anchor?: { lon: number; lat: number }) {
  // The vector parser may reorder rings. Anchor the fit independently of vertex order.
  let lon = Infinity, lat = Infinity;
  for (const [x, y] of rings[0]) { lon = Math.min(lon, x); lat = Math.min(lat, y); }
  const origin = anchor ?? { lon, lat };
  const local = rings.map((ring) => ring.map(([lo, la]) => {
    const [east, north] = latLonToEnu(origin, la, lo, 0);
    return [east, north] as LonLat;
  }));
  return { origin, polygon: { rings, local } };
}
