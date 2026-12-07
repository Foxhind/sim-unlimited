import { clipPolyline } from './clip';
import { enuToLatLon, latLonToEnu, type TileBounds } from './geodesy';
import { projectOutline, signedOutlineDistance } from './level-outline';
import type { LonLat, OsmArea, OsmLine } from './osm-types';

export interface WaterReference {
  anchor?: LonLat;
  /** DEM sample sites shared by every fragment of a standing water body. */
  samples: LonLat[];
  /** Parts of mapped waterways inside this water body, in downstream order. */
  axes: LonLat[][];
  /** Mapped intersections with the sea. */
  mouths: LonLat[];
}

export function waterBounds(ring: LonLat[]): TileBounds {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const [lon, lat] of ring) {
    west = Math.min(west, lon); east = Math.max(east, lon);
    south = Math.min(south, lat); north = Math.max(north, lat);
  }
  return { west, east, south, north };
}

export function interiorWaterSamples(rings: LonLat[][]): LonLat[] {
  const { origin, polygon: { local } } = projectOutline(rings);
  const { west, east, south, north } = waterBounds(local[0]);
  const step = Math.max(12, Math.sqrt((east - west) * (north - south) / 144));
  const cols = Math.max(1, Math.ceil((east - west) / step)), rows = Math.max(1, Math.ceil((north - south) / step));
  const samples: LonLat[] = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const x = west + (i + 0.5) / cols * (east - west), y = south + (j + 0.5) / rows * (north - south);
    if (signedOutlineDistance(local, x, y) > -12) continue;
    const ll = enuToLatLon(origin, x, y, 0);
    samples.push([ll.lon, ll.lat]);
  }
  return samples;
}

export function isWaterAxis(line: OsmLine): boolean {
  const { waterway, tunnel, bridge, area } = line.tags;
  return (waterway === 'river' || waterway === 'canal' || waterway === 'stream') && area !== 'yes' &&
    (!tunnel || tunnel === 'no') && (!bridge || bridge === 'no');
}

/** Cut the centreline at real shore crossings, including islands and segments with both ends on land. */
export function waterAxes(area: OsmArea, lines: OsmLine[], bounds: TileBounds): LonLat[][] {
  const axes: LonLat[][] = [];
  const box = waterBounds(area.rings[0]);
  bounds = { west: Math.max(bounds.west, box.west), east: Math.min(bounds.east, box.east),
    south: Math.max(bounds.south, box.south), north: Math.min(bounds.north, box.north) };
  if (bounds.west >= bounds.east || bounds.south >= bounds.north) return axes;
  for (const line of lines) {
    if (!isWaterAxis(line)) continue;
    for (const piece of clipPolyline(line.points, bounds)) {
      let run: LonLat[] = [];
      for (let i = 1; i < piece.length; i++) {
        const a = piece[i - 1], b = piece[i], dx = b[0] - a[0], dy = b[1] - a[1];
        const cuts = [0, 1];
        for (const ring of area.rings) for (let j = 1; j < ring.length; j++) {
          const c = ring[j - 1], d = ring[j], ux = d[0] - c[0], uy = d[1] - c[1];
          const den = dx * uy - dy * ux;
          if (!den) continue;
          const cx = c[0] - a[0], cy = c[1] - a[1];
          const t = (cx * uy - cy * ux) / den, u = (cx * dy - cy * dx) / den;
          if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
        }
        cuts.sort((p, q) => p - q);
        const point = (t: number): LonLat => t === 0 ? a : t === 1 ? b : [a[0] + t * dx, a[1] + t * dy];
        for (let k = 1; k < cuts.length; k++) {
          const lo = cuts[k - 1], hi = cuts[k];
          if (hi - lo < 1e-8) continue;
          if (signedOutlineDistance(area.rings, ...point((lo + hi) / 2)) >= 0) { run = []; continue; }
          if (!run.length) { run = [point(lo)]; axes.push(run); }
          run.push(point(hi));
        }
      }
    }
  }
  return axes;
}

export function substantialWater(ring: LonLat[]): boolean {
  if (ring.length < 4) return false;
  const { west, east, south, north } = waterBounds(ring);
  const [w, h] = latLonToEnu({ lon: west, lat: south }, north, east, 0);
  return Math.min(w, h) >= 20 && w * h >= 1500;
}

/** Discard runs that cannot be nearest anywhere on a fragment or in its shore blend. */
export function nearbyWaterReference(ref: WaterReference, bounds: TileBounds): WaterReference {
  if (ref.axes.length < 2) return ref;
  const lat = (bounds.north + bounds.south) / 2, lon = (bounds.east + bounds.west) / 2;
  const scale = Math.cos(lat * Math.PI / 180);
  const diameter = Math.hypot((bounds.east - bounds.west) * scale, bounds.north - bounds.south);
  const distances = ref.axes.map((run) => {
    let nearest = Infinity;
    for (let i = 1; i < run.length; i++) {
      const a = run[i - 1], b = run[i];
      const ax = (a[0] - lon) * scale, ay = a[1] - lat;
      const dx = (b[0] - a[0]) * scale, dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      nearest = Math.min(nearest, Math.hypot(ax + t * dx, ay + t * dy));
    }
    return nearest;
  });
  const limit = distances.reduce((a, b) => Math.min(a, b), Infinity) + diameter * 1.02 + 0.001;
  return { ...ref, samples: [], anchor: ref.anchor ?? ref.axes[0][0], axes: ref.axes.filter((_, i) => distances[i] <= limit) };
}

/** A lake needs one interior sample set. A river needs its axis and the outlets on it. */
export function compactWaterReference(ref: WaterReference): WaterReference {
  if (!ref.axes.length) {
    const n = Math.min(25, ref.samples.length);
    const samples = Array.from({ length: n }, (_, i) => ref.samples[Math.floor((i + 0.5) * ref.samples.length / n)]);
    return { samples, axes: [], mouths: ref.mouths.slice(0, 1) };
  }
  const mouths: LonLat[] = [];
  if (ref.mouths.length) {
    const ends = ref.axes.flatMap(run => [run[0], run[run.length - 1]]);
    for (const p of ends) {
      const k = Math.cos(p[1] * Math.PI / 180);
      if (ref.mouths.some(q => Math.hypot((p[0] - q[0]) * k, p[1] - q[1]) < 2 / 111000)) mouths.push(p);
    }
  }
  return { samples: [], axes: ref.axes, mouths };
}
