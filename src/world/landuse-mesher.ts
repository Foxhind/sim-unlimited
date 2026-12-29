import { colourOf, snowy } from '../engine/palette';
import { clipSegment } from './clip';
import { ringFrame } from './ring-frame';
import { tileBounds, type Tile } from './geodesy';
import type { LonLat, OsmArea } from './osm-types';
import type { HeightSampler } from './terrain-source';

export const VINE = { span: 4.5, halfWidth: 0.55, height: 1.95, minSpan: 2.4, wirePart: 1.5 } as const;
const VINE_LEAVES = [snowy(colourOf([91, 118, 55])), snowy(colourOf([98, 124, 59])), snowy(colourOf([86, 113, 52]))];

/** Intersections of a row with the outer and inner rings, in alternating entry/exit order. */
function rowLimits(rings: LonLat[][], v: number): number[] {
  const limits: number[] = [];
  for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    if ((ay > v) !== (by > v)) limits.push(ax + (bx - ax) * (v - ay) / (by - ay));
  }
  return limits.sort((a, b) => a - b);
}

/** Lay out rows in the whole plot's frame, then cut them at tile edges and pavement. */
export function plantVines(
  tile: Tile, area: OsmArea, ground: HeightSampler,
  enu: (lon: number, lat: number) => LonLat, clearance: (x: number, z: number) => number,
  emit: (x: number, y: number, z: number, stretch: number, colour: number, yaw: number, rise: number) => void,
): void {
  const { rings } = area;
  if (!rings[0] || rings[0].length < 3) return;
  const bounds = tileBounds(tile);
  const [lon0, lat0] = rings[0][0];
  const kx = 111320 * Math.cos(lat0 * Math.PI / 180);
  const projected = rings.map(ring => ring.map(([lon, lat]): LonLat => [(lon - lon0) * kx, (lat0 - lat) * 111320]));
  const f = ringFrame(projected[0]);
  const uv = projected.map(ring => ring.map(([x, z]): LonLat => [
    (x - f.c[0]) * f.u[0] + (z - f.c[1]) * f.u[1],
    (x - f.c[0]) * f.v[0] + (z - f.c[1]) * f.v[1],
  ]));
  const spacing = 3 * Math.max(1, Math.sqrt((f.u1 - f.u0) * (f.v1 - f.v0) / 33000));
  for (let i = Math.ceil(f.v0 / spacing); i * spacing < f.v1; i++) {
    const row = i * spacing;
    const at = (u: number): LonLat => [
      lon0 + (f.c[0] + u * f.u[0] + row * f.v[0]) / kx,
      lat0 - (f.c[1] + u * f.u[1] + row * f.v[1]) / 111320,
    ];
    const plant = (start: number, end: number) => {
      if (end - start < VINE.minSpan) return;
      const count = Math.max(1, Math.round((end - start) / VINE.span));
      const a = at(start);
      let [x, z] = enu(...a);
      let y = ground(...a);
      for (let k = 1; k <= count; k++) {
        const b = at(start + (end - start) * k / count);
        const [bx, bz] = enu(...b);
        const by = ground(...b);
        const length = Math.hypot(bx - x, bz - z);
        const shade = VINE_LEAVES[Math.abs(i * 131 + k * 13) % VINE_LEAVES.length];
        // Turn some bays around to vary the foliage without moving the wires.
        const sign = (i * 13 + k * 7) % 3 === 0 ? -1 : 1;
        const yaw = Math.atan2(sign * (bz - z), sign * (bx - x));
        emit((x + bx) / 2, (y + by) / 2, (z + bz) / 2, length / VINE.span, shade, yaw, sign * (by - y));
        x = bx;
        z = bz;
        y = by;
      }
    };
    const limits = rowLimits(uv, row);
    for (let j = 0; j + 1 < limits.length; j += 2) {
      const left = limits[j] + VINE.halfWidth, right = limits[j + 1] - VINE.halfWidth;
      if (right <= left) continue;
      const clip = clipSegment(at(left), at(right), bounds);
      if (!clip) continue;
      const start = left + clip[0] * (right - left), end = left + clip[1] * (right - left);
      if (end - start < VINE.minSpan) continue;
      // Each test disk encloses the entire strip between samples, including its corners.
      const steps = Math.ceil((end - start) / 0.9);
      const step = (end - start) / steps;
      const radius = Math.hypot(VINE.halfWidth, step / 2);
      let free = start;
      for (let k = 0; k < steps; k++) {
        const u = start + k * step;
        if (clearance(...enu(...at(u + step / 2))) < radius) {
          plant(free, u);
          free = u + step;
        }
      }
      plant(free, end);
    }
  }
}
