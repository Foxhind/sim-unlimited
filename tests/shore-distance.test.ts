import { describe, expect, it } from 'vitest';
import type { Pad } from '../src/world/aerodrome';
import { enuToLatLon, tileCenter } from '../src/world/geodesy';
import { groundEdges, groundEdgeTexture } from '../src/world/ground-transitions';
import type { LonLat } from '../src/world/osm-types';
import { SHORE_GRID, SHORE_REACH_M, shoreDistance } from '../src/world/shore-distance';

const tile = { z: 14, x: 9516, y: 6397 };
const origin = tileCenter(tile);
const half = (SHORE_GRID - 1) / 2; // One metre per sample.
function point(x: number, z: number): LonLat {
  const { lon, lat } = enuToLatLon(origin, x, -z, 0);
  return [lon, lat];
}

describe('shore distance', () => {
  it('measures distance in metres and keeps the field in the GPU texture even without blend edges', () => {
    const field = shoreDistance(tile, half, [[point(0.5, -200), point(0.5, 200)]])!;
    const packed = groundEdges([], [], [], [], half, undefined, field)!;
    const texture = groundEdgeTexture(packed.buffer);
    const header = new Uint32Array(texture);
    expect(header[2]).toBeGreaterThan(0);
    expect((header[1] - header[2]) * 16).toBe(field.length);
    const row = new Uint8Array(texture, header[2] * 16 + 50 * SHORE_GRID, SHORE_GRID);
    expect(row[128]).toBe(0);
    expect(row[192]).toBeCloseTo(255 * 64 / SHORE_REACH_M, -1);
    expect(row[0]).toBe(255);
  });

  it('includes shores just across the tile edge without closing an open coastline', () => {
    const line = [point(-140, -160), point(-140, 160), point(140, 160)];
    const field = shoreDistance(tile, half, [line])!;
    expect(field[128 * SHORE_GRID]).toBe(25);
    expect(field[128 * SHORE_GRID + 128]).toBe(255);
    expect(shoreDistance(tile, half, [[point(-300, 0), point(-400, 0)]])).toBeUndefined();
  });

  it('includes lake islands but leaves profiled channels and dry pads alone', () => {
    const ring = [point(0.5, 0.5), point(10, 40), point(10, 0), point(0.5, 0.5)];
    const lake: Pad = {
      key: 'lake', origin, water: true, hull: [], ring: [], h0: 0, ge: 0, gn: 0,
      polygon: { rings: [[], ring], local: [] },
    };
    expect(shoreDistance(tile, half, [], [lake])![128 * SHORE_GRID + 128]).toBe(0);
    expect(shoreDistance(tile, half, [], [{ ...lake, profile: [] }, { ...lake, water: undefined }])).toBeUndefined();
  });
});
