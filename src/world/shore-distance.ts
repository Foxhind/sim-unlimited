import { latLonToEnu, tileCenter, type Tile } from './geodesy';
import type { LonLat } from './osm-types';
import type { Pad } from './aerodrome';

// One byte per sample, packed into the ground edge texture. This is distance
// to a mapped bank, not a measurement of the bathymetry.
export const SHORE_GRID = 256;
export const SHORE_REACH_M = 128;

export function shoreDistance(tile: Tile, halfSide: number, coast?: readonly (readonly LonLat[])[], pads?: readonly Pad[]): Uint8Array | undefined {
  const origin = tileCenter(tile);
  const step = 2 * halfSide / (SHORE_GRID - 1);
  const radius = SHORE_REACH_M;
  let field: Uint8Array | undefined;
  function segment(ax: number, az: number, bx: number, bz: number) {
    const x0 = Math.max(0, Math.ceil((Math.min(ax, bx) - radius) / step));
    const x1 = Math.min(SHORE_GRID - 1, Math.floor((Math.max(ax, bx) + radius) / step));
    const z0 = Math.max(0, Math.ceil((Math.min(az, bz) - radius) / step));
    const z1 = Math.min(SHORE_GRID - 1, Math.floor((Math.max(az, bz) + radius) / step));
    const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz;
    if (x0 > x1 || z0 > z1 || len2 <= 1e-6) return;
    field ??= new Uint8Array(SHORE_GRID ** 2).fill(255);
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      const u = x * step - ax, v = z * step - az;
      const t = Math.max(0, Math.min(1, (u * dx + v * dz) / len2));
      const d2 = (u - dx * t) ** 2 + (v - dz * t) ** 2;
      const k = z * SHORE_GRID + x;
      if (d2 < radius * radius) field[k] = Math.min(field[k], Math.round(Math.sqrt(d2) * 255 / radius));
    }
  }

  // Keep the source buffer beyond the tile, so a cove on one side of a seam
  // colours the water on the other side too. Never close a clipped coastline.
  function trace(line: readonly LonLat[]) {
    let ax = 0, az = 0;
    for (let i = 0; i < line.length; i++) {
      const [lon, lat] = line[i];
      const [east, north] = latLonToEnu(origin, lat, lon, 0);
      const bx = east + halfSide, bz = halfSide - north;
      if (i) segment(ax, az, bx, bz);
      ax = bx;
      az = bz;
    }
  }
  for (const line of coast ?? []) trace(line);
  for (const pad of pads ?? []) {
    if (pad.water && !pad.profile && pad.polygon) for (const ring of pad.polygon.rings) trace(ring);
  }
  return field;
}
