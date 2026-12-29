import { describe, expect, it } from 'vitest';
import { collectTrees } from '../src/engine/tree-batch';
import { detailedTree, MIDDLE_SPRAY_LAYER, SPRAY_LAYER, TREE_DETAIL, TREE_TILE, treeTileLevels } from '../src/engine/tree-detail';
import { VINE } from '../src/world/landuse-mesher';
import { detailFor } from '../src/world/detail';
import { CHRISTMAS_BULBS, INSTANCE, TREE, TREE_RADII, TREE_STRIDE, TREE_THIN, TREE_TYPES, TREE_VERTEX_FLOATS } from '../src/world/props-mesher';

describe('textured tree geometry', () => {
  it('stays inside the placement envelope and the full-density range', () => {
    expect(SPRAY_LAYER[INSTANCE.CHRISTMAS_TREE]).toBe(SPRAY_LAYER[TREE.SPRUCE]);
    expect(MIDDLE_SPRAY_LAYER[INSTANCE.CHRISTMAS_TREE]).toBe(MIDDLE_SPRAY_LAYER[TREE.SPRUCE]);
    expect(TREE_DETAIL.full).toBeLessThan(TREE_DETAIL.end);
    expect(TREE_DETAIL.end).toBeLessThan(TREE_DETAIL.middleFull);
    expect(TREE_DETAIL.middleFull).toBeLessThan(TREE_DETAIL.middleEnd);
    expect(TREE_DETAIL.middleEnd).toBeLessThan(TREE_THIN.NEAR_M);
    for (let type = 0; type < TREE_TYPES; type++) {
      const mesh = detailedTree(type);
      const { stride } = TREE_DETAIL;
      expect(mesh.length % (3 * stride)).toBe(0);
      expect(mesh.length / (3 * stride)).toBeLessThan(3500);
      expect(mesh.every(Number.isFinite)).toBe(true);
      expect(Buffer.from(mesh.buffer).equals(Buffer.from(detailedTree(type).buffer))).toBe(true);
      let radius = 0, height = 0, error = 0, minUV = 1, maxUV = 0;
      const parts = new Set<number>();
      for (let i = 0; i < mesh.length; i += stride) {
        radius = Math.max(radius, Math.hypot(mesh[i], mesh[i + 2]));
        height = Math.max(height, mesh[i + 1]);
        error = Math.max(error, Math.abs(1 - Math.hypot(mesh[i + 3], mesh[i + 4], mesh[i + 5])));
        parts.add(mesh[i + 6]);
        if (mesh[i + 6] === 0) {
          minUV = Math.min(minUV, mesh[i + 7], mesh[i + 8]);
          maxUV = Math.max(maxUV, mesh[i + 7], mesh[i + 8]);
        }
      }
      expect(parts).toEqual(new Set(type === TREE.SHRUB ? [0] : [0, 1]));
      expect([minUV, maxUV]).toEqual([0, 1]);
      expect(radius).toBeLessThanOrEqual(TREE_RADII[type] + 1e-6);
      expect(height).toBe(1);
      expect(error).toBeLessThan(1e-6);
    }
  });

  it('keeps vine shoots within the road setback and preserves slope and colour across the LOD fade', () => {
    const nearMesh = detailedTree(INSTANCE.VINE);
    const middleMesh = detailedTree(INSTANCE.VINE, 'middle');
    expect(middleMesh.length).toBeLessThan(nearMesh.length / 3);
    for (const mesh of [nearMesh, middleMesh]) {
      expect(mesh.every(Number.isFinite)).toBe(true);
      let half = 0, width = 0, height = 0;
      const parts = new Set<number>();
      for (let i = 0; i < mesh.length; i += TREE_DETAIL.stride) {
        half = Math.max(half, Math.abs(mesh[i]));
        width = Math.max(width, Math.abs(mesh[i + 2]));
        height = Math.max(height, mesh[i + 1]);
        parts.add(mesh[i + 6]);
      }
      expect(half).toBeCloseTo(VINE.span / 2);
      expect(width).toBeLessThanOrEqual(VINE.halfWidth + 1e-6);
      expect(height).toBeGreaterThanOrEqual(VINE.height);
      expect(parts).toEqual(new Set(mesh === nearMesh ? [0, 1, VINE.wirePart] : [0, 1]));
    }
    const rows = Float32Array.of(51, 0, 0, 1, 1234, INSTANCE.VINE, 8, 0.5, -0.7);
    const near = { data: new Float32Array(TREE_STRIDE + 1), count: 0 };
    const middle = { data: new Float32Array(TREE_STRIDE + 1), count: 0 };
    collectTrees({ type: INSTANCE.VINE, rows }, 1, [0, 0, 0, 0], [0, 0, 0], near, middle);
    expect([near.count, middle.count]).toEqual([1, 1]);
    expect(near.data).toEqual(middle.data);
    expect(near.data[4]).toBe(rows[4]);
    expect(near.data[8]).toBe(rows[8]);
  });

  it('reuses spruce branches and keeps the garlands and topper fixed at every distance', () => {
    for (const level of ['near', 'middle'] as const) {
      const mesh = detailedTree(INSTANCE.CHRISTMAS_TREE, level);
      const body = detailedTree(TREE.SPRUCE, level);
      const bulbs = [];
      for (let i = body.length; i < mesh.length; i += TREE_DETAIL.stride) {
        bulbs.push(...mesh.subarray(i, i + TREE_VERTEX_FLOATS));
      }
      expect(mesh.every(Number.isFinite)).toBe(true);
      expect(mesh[6]).toBe(1);
      expect(bulbs).toEqual(Array.from(CHRISTMAS_BULBS));
    }
  });

  it('fits branchless middle crowns into the same envelope with few triangles', () => {
    const { stride } = TREE_DETAIL;
    for (let type = 0; type < TREE_TYPES; type++) {
      const mesh = detailedTree(type, 'middle');
      expect(mesh.length % (3 * stride)).toBe(0);
      expect(mesh.length / (3 * stride)).toBeLessThanOrEqual(110);
      expect(mesh.length).toBeLessThanOrEqual(detailedTree(type).length / 3);
      expect(mesh.every(Number.isFinite)).toBe(true);
      let woodVertices = 0, crownHeight = 0;
      for (let i = 0; i < mesh.length; i += stride) {
        expect(Math.hypot(mesh[i], mesh[i + 2])).toBeLessThanOrEqual(TREE_RADII[type] + 1e-6);
        if (mesh[i + 6] === 1) woodVertices++;
        else crownHeight = Math.max(crownHeight, mesh[i + 1]);
      }
      expect(woodVertices).toBe(type === TREE.SHRUB ? 0 : 30);
      expect(crownHeight).toBeCloseTo(1, 6);
    }
  });

  it('retains original thinning ranks, slope and clearance in a rotated mountain tile', () => {
    const row = (x: number, y: number) => [x, y, 12, 11, 17, TREE.PINE, 8, 0.25, 0.75];
    const rows = new Float32Array([...row(-600, 30), ...row(600, 30), ...row(600, 220), ...row(600, 300), ...row(600, 496), ...row(600, 30)]);
    const run = { rows, type: TREE.PINE, slopes: new Int8Array([0, -64, 127, 0, 0, 0]) };
    const near = { data: new Float32Array(6 * (TREE_STRIDE + 1)), count: 0 };
    const middle = { data: new Float32Array(near.data.length), count: 0 };
    collectTrees(run, 5, [100, 2000, 20, Math.PI / 2], [88, 2030, 620], near, middle);
    expect(near.count).toBe(2);
    expect(middle.count).toBe(2);
    expect([...near.data.slice(0, TREE_STRIDE)]).toEqual([600, 30, 12, 11, 17, 1, 8, 0.25, 0.75]);
    expect(near.data[TREE_STRIDE]).toBeCloseTo(-64 / 127);
    expect([...middle.data.slice(0, TREE_STRIDE + 1)]).toEqual([600, 220, 12, 11, 17, 2, 8, 0.25, 0.75, 1]);
    expect(middle.data[TREE_STRIDE + 1 + 5]).toBe(3);
    expect(rows[TREE_STRIDE + 5]).toBe(TREE.PINE);
  });

  it('culls rotated trees against each pass while keeping crowns that cross the frame edge', () => {
    const row = (z: number) => [170, 0, z, 10, 17, TREE.BROADLEAF, 8, 0, 1];
    const run = { rows: new Float32Array([...row(40), ...row(1), ...row(-40)]), type: TREE.BROADLEAF };
    const near = { data: new Float32Array(3 * (TREE_STRIDE + 1)), count: 0 };
    const middle = { data: new Float32Array(near.data.length), count: 0 };
    const ranks = (batch: typeof near) => Array.from({ length: batch.count }, (_, i) => batch.data[i * (TREE_STRIDE + 1) + 5]);
    // After a quarter turn, world X is 100 minus local Z. The second trunk
    // is outside the camera but its crown reaches past X = 100.
    collectTrees(run, 3, [100, 300, 0, Math.PI / 2], [100, 300, 0], near, middle, [new Float32Array([1, 0, 0, -100])]);
    expect(ranks(near)).toEqual([1, 2]);
    expect(ranks(middle)).toEqual([1, 2]);
    collectTrees(run, 3, [100, 300, 0, Math.PI / 2], [100, 300, 0], near, middle, [new Float32Array([-1, 0, 0, 100])]);
    expect(ranks(near)).toEqual([0, 1]);
    expect(ranks(middle)).toEqual([0, 1]);
  });

  it('scales both textured distances with quality and keeps the shorter branch distance for small trees', () => {
    const levels = (height: number, distance: number, detailScale = 1) => {
      const rows = new Float32Array([distance, 0, 0, height, 17, TREE.BROADLEAF, 8, 0, 1]);
      const near = { data: new Float32Array(TREE_STRIDE + 1), count: 0 };
      const middle = { data: new Float32Array(TREE_STRIDE + 1), count: 0 };
      collectTrees({ rows, type: TREE.BROADLEAF }, 1, [0, 0, 0, 0], [0, 0, 0], near, middle, undefined, detailScale);
      return [near.count, middle.count];
    };
    expect(levels(3, 70)).toEqual([1, 0]);
    expect(levels(4, 90)).toEqual([1, 1]);
    expect(levels(4, 120)).toEqual([0, 1]);
    expect(levels(10, 120)).toEqual([1, 0]);
    expect(levels(10, 170)).toEqual([1, 1]);
    expect(levels(4, TREE_DETAIL.middleEnd - 1)).toEqual([0, 1]);
    expect(levels(4, TREE_DETAIL.middleEnd + 1)).toEqual([0, 0]);
    const reducedScale = detailFor('reduced', false).treeDetailScale;
    expect(levels(10, 170, reducedScale)).toEqual([0, 1]);
    expect(levels(10, 220, reducedScale)).toEqual([0, 0]);
  });

  it('draws only the four-face mesh on far tiles and overlaps both levels across the transition', () => {
    const reduced = detailFor('reduced', false).treeDetailScale, full = detailFor('full', false).treeDetailScale;
    expect(treeTileLevels(700, 900, reduced)).toBe(TREE_TILE.proxy);
    expect(treeTileLevels(700, 900, full)).toBe(TREE_TILE.low);
    expect(treeTileLevels(560, 680, reduced)).toBe(TREE_TILE.low | TREE_TILE.proxy);
    expect(treeTileLevels(1250, 1500, full)).toBe(TREE_TILE.low | TREE_TILE.proxy);
    expect(treeTileLevels(1501, 1600, full)).toBe(TREE_TILE.proxy);
  });
});
