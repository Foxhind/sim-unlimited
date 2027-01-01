import { clipSegment } from './clip';
import { latLonToEnu, tileBounds, tileCenter, type Tile } from './geodesy';
import type { LonLat } from './osm-types';
import type { Pad } from './aerodrome';

export const SHORE_REACH_M = 128;

/** A compact list of actual water/land segments in tile-local metres. */
export class ShoreSegments {
  readonly lines: number[] = [];

  constructor(private readonly halfSide: number) {}

  segment(ax: number, az: number, bx: number, bz: number): void {
    if ((bx - ax) ** 2 + (bz - az) ** 2 > 1e-6) this.lines.push(ax, az, bx, bz);
  }

  // Keep buffered banks beyond the tile for cross-tile shoals. Inside, only
  // face adjacency can distinguish a bank from a line across a river mouth.
  addBuffer(tile: Tile, coast?: readonly (readonly LonLat[])[], pads?: readonly Pad[]): void {
    const origin = tileCenter(tile), bounds = tileBounds(tile);
    // The same mapped segment can close a river against the coastline or
    // another water polygon. Neither winding represents a dry bank there.
    const exterior = new Map<string, { ax: number; az: number; bx: number; bz: number; span?: [number, number] } | null>();
    const reach = this.halfSide + SHORE_REACH_M;
    const trace = (line: readonly LonLat[]) => {
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        const span = clipSegment(a, b, bounds);
        if (span && span[0] === 0 && span[1] === 1) continue;
        const [ax, an] = latLonToEnu(origin, a[1], a[0], 0);
        const [bx, bn] = latLonToEnu(origin, b[1], b[0], 0);
        if (Math.min(ax, bx) > reach || Math.max(ax, bx) < -reach ||
            Math.min(an, bn) > reach || Math.max(an, bn) < -reach) continue;
        const key = a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) ? `${a}/${b}` : `${b}/${a}`;
        exterior.set(key, exterior.has(key) ? null : { ax, az: -an, bx, bz: -bn, span });
      }
    };
    for (const line of coast ?? []) trace(line);
    for (const pad of pads ?? []) {
      if (pad.water && pad.polygon) for (const ring of pad.polygon.rings) trace(ring);
    }
    for (const edge of exterior.values()) {
      if (!edge) continue;
      const { ax, az, bx, bz, span } = edge;
      if (!span) this.segment(ax, az, bx, bz);
      else {
        const dx = bx - ax, dz = bz - az;
        if (span[0] > 0) this.segment(ax, az, ax + dx * span[0], az + dz * span[0]);
        if (span[1] < 1) this.segment(ax + dx * span[1], az + dz * span[1], bx, bz);
      }
    }
  }
}

// Only store indices here. Project the vertex onto candidate segments
// before quantizing, including at tile seams and segment endpoints.
export function shoreDistance(lines: Float32Array, half: number) {
  const radius = SHORE_REACH_M;
  // Bound the index even for the largest, low-zoom terrain tiles.
  const size = Math.max(radius / 2, 2 * half / 64);
  const side = Math.ceil(2 * half / size);
  const cells: (number[] | undefined)[] = new Array(side * side);
  const cell = (v: number) => Math.max(0, Math.min(side - 1, Math.floor((v + half) / size)));
  for (let i = 0; i < lines.length; i += 4) {
    const ax = lines[i], az = lines[i + 1], bx = lines[i + 2], bz = lines[i + 3];
    const x0 = cell(Math.min(ax, bx) - radius), x1 = cell(Math.max(ax, bx) + radius);
    const z0 = cell(Math.min(az, bz) - radius), z1 = cell(Math.max(az, bz) + radius);
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      (cells[z * side + x] ??= []).push(i);
    }
  }
  return (x: number, z: number) => {
    const refs = cells[cell(z) * side + cell(x)];
    if (!refs) return radius;
    let best = radius * radius;
    for (let j = 0; j < refs.length; j++) {
      const i = refs[j], ax = lines[i], az = lines[i + 1];
      const dx = lines[i + 2] - ax, dz = lines[i + 3] - az;
      const u = x - ax, v = z - az;
      const len2 = dx * dx + dz * dz;
      const t = len2 ? Math.max(0, Math.min(1, (u * dx + v * dz) / len2)) : 0;
      best = Math.min(best, (u - t * dx) ** 2 + (v - t * dz) ** 2);
    }
    return Math.sqrt(best);
  };
}
