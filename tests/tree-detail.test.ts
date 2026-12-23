import { describe, expect, it } from 'vitest';
import { collectTrees } from '../src/engine/tree-batch';
import { detailedTree, SPRAY_LAYER, TREE_DETAIL } from '../src/engine/tree-detail';
import { TREE, TREE_RADII, TREE_STRIDE, TREE_THIN, TREE_TYPES } from '../src/world/props-mesher';

describe('close tree geometry', () => {
  it('stays inside the placement envelope and the full-density range', () => {
    expect(SPRAY_LAYER).toHaveLength(TREE_TYPES);
    expect(TREE_DETAIL.full).toBeLessThan(TREE_DETAIL.end);
    expect(TREE_DETAIL.end).toBeLessThan(TREE_THIN.NEAR_M);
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
      expect(parts).toEqual(new Set([0, 1]));
      expect([minUV, maxUV]).toEqual([0, 1]);
      expect(radius).toBeLessThanOrEqual(TREE_RADII[type] + 1e-6);
      expect(height).toBe(1);
      expect(error).toBeLessThan(1e-6);
    }
  });

  it('retains original thinning ranks, slope and clearance in a rotated mountain tile', () => {
    const row = (x: number, y: number) => [x, y, 12, 11, 17, TREE.PINE, 8, 0.25, 0.75];
    const rows = new Float32Array([...row(-600, 30), ...row(600, 30), ...row(600, 300), ...row(600, 30)]);
    const run = { rows, type: TREE.PINE, slopes: new Int8Array([0, -64, 127, 0]) };
    const out = new Float32Array(4 * (TREE_STRIDE + 1));
    const count = collectTrees(run, 3, [100, 2000, 20, Math.PI / 2], [88, 2030, 620], out);
    expect(count).toBe(1);
    expect([...out.slice(0, TREE_STRIDE)]).toEqual([600, 30, 12, 11, 17, 1, 8, 0.25, 0.75]);
    expect(out[TREE_STRIDE]).toBeCloseTo(-64 / 127);
    expect(rows[TREE_STRIDE + 5]).toBe(TREE.PINE);
  });
});
