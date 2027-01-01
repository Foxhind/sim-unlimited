import { describe, expect, it } from 'vitest';
import { RAMP } from '../src/engine/palette';
import { waterDistanceBaker } from '../src/world/water-vertices';
import type { Pad } from '../src/world/aerodrome';
import { enuToLatLon, tileCenter, tileSizeMeters } from '../src/world/geodesy';
import { surfaceEdges } from '../src/world/ground-transitions';
import type { LonLat } from '../src/world/osm-types';
import { shoreDistance, SHORE_REACH_M, ShoreSegments } from '../src/world/shore-distance';

const tile = { z: 14, x: 9516, y: 6397 };
const origin = tileCenter(tile);
const half = tileSizeMeters(tile) / 2;
function point(x: number, z: number): LonLat {
  const { lon, lat } = enuToLatLon(origin, x, -z, 0);
  return [lon, lat];
}

describe('shore distance', () => {
  it('projects each water vertex onto the bank without rasterizing or uploading the line', () => {
    const radius = 1024;
    const banks = new ShoreSegments(radius);
    banks.segment(0.5, -200, 0.5, 200);
    const edges = surfaceEdges([], [], [], [], radius, undefined, banks);
    const packed = edges.waterEdges!;
    expect(packed[1] - packed[2]).toBe(1); // Just the four endpoint coordinates.
    expect(edges.groundEdges).toBeUndefined();
    const vertices = new Float32Array([0.5, 0, 0, 0, 1, 0, 64.5, 0, 0, 0, 1, 0, -radius, 0, radius, 0, 1, 0]);
    const values = new Uint16Array(waterDistanceBaker(packed.buffer)({
      vertices: vertices.buffer, ramps: new Uint32Array(3).fill(RAMP.SEA).buffer,
    })!);
    const distance = (i: number) => 255 - (values[i * 4 + 1] >>> 8);
    expect(distance(0)).toBe(0);
    expect(distance(1)).toBe(Math.round(255 * 64 / SHORE_REACH_M));
    expect(distance(2)).toBe(255);
  });

  it('only traces the exterior buffer, without closing an open coastline or tracing a mouth across the tile', () => {
    const banks = new ShoreSegments(half);
    banks.addBuffer(tile, [[point(-100, 0), point(100, 0)], [point(-half - 200, 0), point(-half - 300, 0)]]);
    expect(banks.lines).toHaveLength(0);
    banks.addBuffer(tile, [[point(-half - 12.5, -200), point(-half - 12.5, 200), point(half + 200, 200)]]);
    const distance = shoreDistance(new Float32Array(banks.lines), half);
    expect(distance(-half, 0)).toBeCloseTo(12.5, 1);
    expect(distance(0, 0)).toBe(SHORE_REACH_M);
    expect(distance(0, 200)).toBe(SHORE_REACH_M);
  });

  it('selects the nearest finite segment including endpoints on coarse tiles', () => {
    const banks = new ShoreSegments(80000);
    banks.segment(-10, 0, 10, 0);
    banks.segment(0, 10, 12, 19);
    banks.segment(13, 4, 13, 4);
    const distance = shoreDistance(new Float32Array(banks.lines), 80000);
    expect(distance(13, 4)).toBe(5);
    expect(distance(7, 9)).toBeCloseTo(5);
    expect(distance(0, 128 + 20)).toBe(SHORE_REACH_M);
  });

  it('omits the shared sea and river edge even on the far side of a tile seam', () => {
    const a = point(half + 1, -30), b = point(half + 15, 30);
    const river: Pad = {
      key: 'river', origin, water: true, hull: [], ring: [], h0: 0, ge: 0, gn: 0,
      polygon: { rings: [[b, a]], local: [] }, profile: [],
    };
    const banks = new ShoreSegments(half);
    banks.addBuffer(tile, [[a, b]], [river]);
    expect(banks.lines).toHaveLength(0);
  });

  it('includes buffered island and river banks but ignores dry pads', () => {
    const ring = [point(half + 8, 0), point(half + 20, 40), point(half + 20, 0), point(half + 8, 0)];
    const lake: Pad = {
      key: 'lake', origin, water: true, hull: [], ring: [], h0: 0, ge: 0, gn: 0,
      polygon: { rings: [[], ring], local: [] },
    };
    for (const pad of [lake, { ...lake, profile: [] }, { ...lake, water: undefined }]) {
      const banks = new ShoreSegments(half);
      banks.addBuffer(tile, [], [pad]);
      if (pad.water) expect(shoreDistance(new Float32Array(banks.lines), half)(half, 0)).toBeCloseTo(8, 1);
      else expect(banks.lines).toHaveLength(0);
    }
  });
});
