import { describe, expect, it } from 'vitest';
import { GROUND_SURFACE_NAMES, GROUND_SURFACE_START, MAT, PAVING_DIRECTION_MASK, PAVING_DIRECTION_SHIFT, PAVING_DIRECTION_STEPS, RAMP, withGlow, withoutPavingDirection } from '../src/engine/palette';
import { GeometryBounds, waterBounds } from '../src/world/geometry-bounds';
import { GROUND_EDGE_INDEX_MASK, GROUND_EDGE_WIDTH_SHIFT, POOL_EDGE_REF_CM } from '../src/world/ground-transitions';
import { groundVertexTransitions, POOL_WALL } from '../src/world/ground-vertices';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { buildTerrainMesh } from '../src/world/terrain-mesher';
import { areaOf, data, GRID, lattice, M, osmMeshOf, square, TILE } from './roads-helpers';

const flat = () => 14;
const pool = { leisure: 'swimming_pool' };

function scene(x: number, budget?: number) {
  const area = areaOf(pool, square(x, 32, 9 * M), square(x, 32, 2 * M));
  const { opts, cover, tin } = osmMeshOf(data([], [area]), flat, budget);
  const terrain = buildTerrainMesh({ tile: TILE, grid: GRID, heights: lattice(flat), surface: tin, cover });
  const osm = buildOsmMesh({ ...opts, cover });
  const edges = terrain.groundEdges!;
  const refs = edges.subarray(edges[1] * 4).filter(ref => (ref >>> GROUND_EDGE_WIDTH_SHIFT) === POOL_EDGE_REF_CM);
  const walls = Array.from(new Set(refs.map(ref => ref & GROUND_EDGE_INDEX_MASK)),
    index => new Float32Array(edges.buffer, index * 16, 4));
  return { terrain, osm, walls, loose: tin.looseShapes?.includes(0) ?? false };
}

describe('swimming pool water', () => {
  it.each([undefined, 0])('uses one water surface and only mapped walls at mesh budget %s', budget => {
    const { terrain, osm, walls, loose } = scene(32, budget);
    expect(loose).toBe(budget === 0);
    expect(terrain.ramps.subarray(0, terrain.farCount).map(withoutPavingDirection)).not.toContain(RAMP.POOL);
    expect(osm.ramps.map(withoutPavingDirection)).not.toContain(RAMP.POOL);
    expect(osm.water.vertexCount).toBeGreaterThan(0);
    expect(osm.water.ramps.every(ramp => withoutPavingDirection(ramp) === RAMP.POOL)).toBe(true);
    expect(walls).toHaveLength(8);
    const bands = groundVertexTransitions(terrain.groundEdges, osm.water.vertices, osm.water.ramps, true, osm.water.vertexCount)!;
    expect(new Uint16Array(bands.buffer).some((word, i) => i % 4 === 1 && !!(word & POOL_WALL))).toBe(true);
  });

  it.each([undefined, 0])('aligns every floor face to the longest edge, including the closing segment, at budget %s', budget => {
    const area = areaOf(pool, [[32, 32], [32 + 6 * M, 32 - 2 * M], [32 + 12 * M, 32 + 6 * M]]);
    const { opts, cover } = osmMeshOf(data([], [area]), flat, budget);
    for (const mesh of [buildOsmMesh({ ...opts, cover }), buildOsmMesh(opts)]) {
      const ramps = new Set(mesh.water.ramps);
      expect(ramps.size).toBe(1);
      const heading = ([...ramps][0] & PAVING_DIRECTION_MASK) >>> PAVING_DIRECTION_SHIFT;
      const angle = (heading - 1) * Math.PI / (PAVING_DIRECTION_STEPS - 1);
      expect(angle).toBeCloseTo(Math.atan2(6, 12), 2);
    }
  });

  it('carries a wall past a tile boundary without closing the pool at the seam', () => {
    const { walls } = scene(0);
    expect(walls.every(line => line.every(Number.isFinite))).toBe(true);
    const horizontal = walls.filter(([x, , end]) => Math.abs(end - x) > 1);
    expect(horizontal).toHaveLength(4);
    expect(Math.max(...horizontal.map(([x, , end]) => Math.abs(end - x)))).toBeCloseTo(18, 0);
  });

  it('keeps the pool separate from a nearby lake even with ambient glow', () => {
    expect(MAT.POOL).toBeGreaterThanOrEqual(GROUND_SURFACE_START + GROUND_SURFACE_NAMES.length);
    const vertices = new Float32Array([0, 14, 0, 0, 1, 0, 0, 2, 1, 0, 1, 0]);
    const ramps = new Uint32Array([withGlow(RAMP.POOL | (123 << PAVING_DIRECTION_SHIFT), 3), RAMP.WATER]);
    const pools = new GeometryBounds();
    expect(waterBounds(vertices.buffer, ramps.buffer, pools)?.level).toBe(2);
    expect(pools.maxY).toBe(14);
  });
});
