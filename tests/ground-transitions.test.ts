import { describe, expect, it } from 'vitest';
import { material, PAVING_STONES_ID, RAMP, snowy, withGlow } from '../src/engine/palette';
import { VEGETATION } from '../src/engine/grass';
import { GROUND_EDGE_GRID, GROUND_EDGE_INDEX_MASK, GROUND_EDGE_WIDTH_SHIFT, PAVING_EDGE_REF_CM, TAGGED_ASPHALT_ID, groundEdges, type GroundEdgeSurface } from '../src/world/ground-transitions';
import { pavingSegment } from '../src/world/surface-materials';

const triangles = [{ a: 0, b: 1, c: 2 }, { a: 1, b: 0, c: 3 }];
const x = [-4, 4, 0, 0];
const z = [0, 0, 5, -5];
const grass: GroundEdgeSurface = { shape: 0, kind: 'area', ramp: RAMP.GRASS, plants: VEGETATION.grass, water: false };
const field: GroundEdgeSurface = { shape: 1, kind: 'area', ramp: RAMP.FIELD, plants: VEGETATION.crop, water: false };

describe('ground cover transitions', () => {
  it('indexes one shared boundary with the material and vegetation of each side', () => {
    const data = groundEdges(triangles, [grass, field], x, z, 24)!;
    const floats = new Float32Array(data.buffer);
    const edge = 1 + GROUND_EDGE_GRID ** 2;
    expect(data[1]).toBe(edge + 2);
    expect(Array.from(floats.slice(4 * edge, 4 * edge + 4))).toEqual([4, 0, -4, 0]);
    const at = 4 * (edge + 1);
    expect(Array.from(data.slice(at, at + 2))).toEqual([field.ramp, grass.ramp]);
    expect(data[at + 2]).toBe((field.plants << 2) | (grass.plants << 4));
    const ref = data[data[1] * 4];
    expect(ref & GROUND_EDGE_INDEX_MASK).toBe(edge);
    expect(ref >>> GROUND_EDGE_WIDTH_SHIFT).toBe(210);
    const across = (1 + (GROUND_EDGE_GRID / 2) * (GROUND_EDGE_GRID + 1)) * 4;
    expect(data[across + 2] & 1).toBe(1);
  });

  it('keeps continuous ground, water outlines and surface markings out of the blend table', () => {
    expect(groundEdges(triangles, [grass, grass], x, z, 24)).toBeUndefined();
    expect(groundEdges(triangles, [grass, { ...field, water: true }], x, z, 24)).toBeUndefined();
    expect(groundEdges(triangles, [grass, { ...field, kind: 'pitchPaint' }], x, z, 24)).toBeUndefined();
  });

  it('leaves both default and tagged asphalt sharp while blending the outer verge', () => {
    const shoulder = { ...field, kind: 'shoulder' } as const;
    expect(groundEdges(triangles, [grass, shoulder], x, z, 24)).toBeDefined();
    for (const ramp of [RAMP.ASPHALT, withGlow(snowy(material(TAGGED_ASPHALT_ID)), 2)]) {
      const road = { ...grass, kind: 'carriageway' as const, ramp };
      expect(groundEdges(triangles, [road, shoulder], x, z, 24)).toBeUndefined();
    }
  });

  it('records one shared paving joint and a one-sided perimeter, with no blend or triangulation seams', () => {
    const paving: GroundEdgeSurface = {
      ...grass, kind: 'path', ramp: material(PAVING_STONES_ID), paving: pavingSegment([0, 0], [1, 0]),
    };
    expect(groundEdges(triangles, [paving, paving], x, z, 24)).toBeUndefined();
    const bend = { ...paving, paving: pavingSegment([0, 0], [1, 1]) };
    const edge = 1 + GROUND_EDGE_GRID ** 2;
    for (const [other, sides] of [[bend, 3], [field, 2]] as const) {
      const data = groundEdges(triangles, [paving, other], x, z, 24)!;
      expect(data[1]).toBe(edge + 2);
      expect(data[4 * (edge + 1) + 3]).toBe(sides);
      expect(data[data[1] * 4] >>> GROUND_EDGE_WIDTH_SHIFT).toBe(PAVING_EDGE_REF_CM);
    }
  });
});
