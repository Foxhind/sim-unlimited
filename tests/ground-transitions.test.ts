import { describe, expect, it } from 'vitest';
import { material, PAVING_STONES_ID, RAMP, snowy, withGlow } from '../src/engine/palette';
import { VEGETATION } from '../src/engine/grass';
import { BEACH_EDGE, COAST_EDGE, DUNE_EDGE, SAND_LEFT, groundEdgeTexture, GROUND_EDGE_GRID, GROUND_EDGE_INDEX_MASK, GROUND_EDGE_WIDTH_SHIFT, PAVING_EDGE_REF_CM, TAGGED_ASPHALT_ID, groundEdges, type GroundEdgeSurface } from '../src/world/ground-transitions';
import { buildTerrainMesh, fillBeachGaps } from '../src/world/terrain-mesher';
import { areaOf, data, GRID, lattice, osmMeshOf, road, square, TILE, townMesh } from './roads-helpers';
import { pavingSegment, surfaceMaterial } from '../src/world/surface-materials';
import { classifyLine, SHOULDER_RAMP } from '../src/world/way-styles';

const triangles = [{ a: 0, b: 1, c: 2 }, { a: 1, b: 0, c: 3 }];
const x = [-4, 4, 0, 0];
const z = [0, 0, 5, -5];
const grass: GroundEdgeSurface = { shape: 0, kind: 'area', ramp: RAMP.GRASS, plants: VEGETATION.grass, water: false };
const field: GroundEdgeSurface = { shape: 1, kind: 'area', ramp: RAMP.FIELD, plants: VEGETATION.crop, water: false };

describe('ground cover transitions', () => {
  it('keeps the bank and water under a bridge out of the approach surface', () => {
    const approach: GroundEdgeSurface = { ...field, kind: 'path', ramp: surfaceMaterial('compacted')!, plants: VEGETATION.none };
    expect(groundEdges(triangles, [approach, grass], x, z, 24)).toBeDefined();
    for (const water of [false, true]) {
      expect(groundEdges(triangles, [{ ...approach, bridge: true }, { ...grass, water }], x, z, 24)).toBeUndefined();
    }
  });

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

  it('distinguishes beach, natural bank and inland water even with glow and snow flags', () => {
    const sea = { ...field, water: true, ramp: withGlow(RAMP.SEA, 2) };
    const sand = { ...grass, ramp: snowy(RAMP.SAND), plants: VEGETATION.none };
    for (const [land, code] of [[grass, COAST_EDGE], [sand, BEACH_EDGE], [{ ...sand, ramp: surfaceMaterial('sand')! }, BEACH_EDGE]] as const) {
      const packed = groundEdges(triangles, [sea, land], x, z, 24)!;
      expect(packed[3]).toBe(1);
      expect(packed[packed[1] * 4] >>> GROUND_EDGE_WIDTH_SHIFT).toBe(code);
    }
    expect(groundEdges(triangles, [sea, sea], x, z, 24)).toBeUndefined();
    expect(groundEdges(triangles, [sea, { ...grass, ramp: RAMP.CONCRETE }], x, z, 24)).toBeUndefined();
    expect(groundEdges(triangles, [sea, { ...sand, kind: 'path' }], x, z, 24)).toBeUndefined();
    expect(groundEdges(triangles, [sand, { ...sea, ramp: RAMP.WATER }], x, z, 24)).toBeUndefined();
  });

  it('preserves the sand side of filtered beach edges against grass and woodland', () => {
    const beach = areaOf({ natural: 'beach' }, square(32, 32, 8));
    const grassland = areaOf({ natural: 'grassland' }, square(16, 32, 8));
    const forest = areaOf({ natural: 'wood' }, square(48, 32, 8));
    const { opts } = townMesh(data([], [beach, grassland, forest]), () => 10);
    const packed = buildTerrainMesh(opts).groundEdges!;
    const neighbours = new Set<number>();
    for (const ref of packed.subarray(packed[1] * 4)) {
      if ((ref >>> GROUND_EDGE_WIDTH_SHIFT) !== DUNE_EDGE) continue;
      const sides = packed[4 * ((ref & GROUND_EDGE_INDEX_MASK) + 1) + 2];
      const left = (sides & SAND_LEFT) !== 0;
      expect((sides >> (left ? 2 : 4)) & 3).toBe(VEGETATION.none);
      neighbours.add((sides >> (left ? 4 : 2)) & 3);
    }
    expect(neighbours).toContain(VEGETATION.grass);
    expect(neighbours).toContain(VEGETATION.woodland);
  });

  it('fills only narrow untagged sea-level gaps between the beach and coastline', () => {
    const sea = { ...field, ramp: RAMP.SEA, water: true };
    const sand = { ...field, ramp: snowy(RAMP.SAND), sand: true, plants: VEGETATION.none };
    const strip = [{ a: 0, b: 1, c: 2 }, { a: 1, b: 0, c: 3 }, { a: 0, b: 4, c: 3 }, { a: 3, b: 4, c: 5 }];
    function fill(width: number, height = 0, shape = -1) {
      const gap = { ...grass, shape, kind: undefined };
      const faces = [sea, { ...gap }, { ...gap }, sand];
      fillBeachGaps(strip, faces, [0, 10, 0, 10, 0, 10], [0, 0, 0, height, height, 1], [0, 0, -10, width, width, width + 10]);
      return faces.slice(1, 3);
    }
    for (const face of fill(2)) expect(face).toMatchObject({ ramp: sand.ramp, sand: true, plants: VEGETATION.none });
    for (const pair of [fill(12), fill(2, 3), fill(2, 0, 7)]) {
      for (const face of pair) expect(face.ramp).toBe(grass.ramp);
    }
  });

  it('keeps wide bands in distant subcells when splitting a dense edge list', () => {
    const sand = { ...field, ramp: RAMP.SAND, plants: VEGETATION.none };
    const lines = Array.from({ length: 8 }, (_, i) => ({
      a: [0, 0.1 * i] as [number, number], b: [32, 0.1 * i] as [number, number],
      left: sand, right: grass, inside: 1 as const,
    }));
    const packed = groundEdges([], [], [], [], GROUND_EDGE_GRID * 16, lines)!;
    const tex = new Uint32Array(groundEdgeTexture(packed.buffer));
    const h = 4 * (1 + GROUND_EDGE_GRID / 2 * (GROUND_EDGE_GRID + 1));
    const table = tex[1] * 4 + tex[h];
    expect(tex[h + 1]).toBe(0);
    // Four metres per subcell. The fifth row starts 16 m away.
    expect(tex[table + 33] - tex[table + 32]).toBe(8);
    expect(tex[table + 57] - tex[table + 56]).toBe(0);
  });

  it('leaves both default and tagged asphalt sharp while blending the outer verge', () => {
    const shoulder = { ...field, kind: 'shoulder' } as const;
    expect(groundEdges(triangles, [grass, shoulder], x, z, 24)).toBeDefined();
    for (const ramp of [RAMP.ASPHALT, withGlow(snowy(material(TAGGED_ASPHALT_ID)), 2)]) {
      const road = { ...grass, kind: 'carriageway' as const, ramp };
      expect(groundEdges(triangles, [road, shoulder], x, z, 24)).toBeUndefined();
    }
  });

  it('keeps hard paths sharp against every neighbouring surface, including with a tagged colour', () => {
    const neighbours = [grass, { ...field, ramp: surfaceMaterial('earth')! }, { ...field, kind: 'shoulder' as const, ramp: SHOULDER_RAMP }];
    const surfaces = [undefined, 'paved', 'asphalt', 'concrete', 'concrete:lanes', 'concrete:plates', 'paving_stones',
      'sett', 'cobblestone', 'grass_paver', 'wood', 'metal'];
    for (const surface of surfaces) {
      const tags: Record<string, string> = { highway: 'cycleway' };
      if (surface) tags.surface = surface;
      for (const way of [tags, { ...tags, colour: '#93785a' }]) {
        const path = { ...grass, kind: 'path' as const, ramp: classifyLine(way)!.ramp };
        for (const neighbour of neighbours) {
          const packed = groundEdges(triangles, [path, { ...neighbour, shape: 1 }], x, z, 24);
          if (surface === 'paving_stones' && !way.colour) {
            expect(packed).toBeDefined();
            expect(packed![packed![1] * 4] >>> GROUND_EDGE_WIDTH_SHIFT).toBe(PAVING_EDGE_REF_CM);
          } else expect(packed).toBeUndefined();
        }
      }
    }
    const gravel = { ...grass, kind: 'path' as const, ramp: surfaceMaterial('gravel')! };
    expect(groundEdges(triangles, [gravel, field], x, z, 24)).toBeDefined();
  });

  it.each([undefined, 0])('only blends the outer shoulder of a hard carriageway at mesh budget %s', (maxSurfaceVerts) => {
    const lines = [road({ highway: 'residential', surface: 'concrete', color: '#96768c' }, [[8, 20], [56, 20]]),
      road({ highway: 'cycleway', surface: 'sett' }, [[8, 40], [56, 40]])];
    const flat = () => 10;
    const { cover, tin } = osmMeshOf(data(lines), flat, maxSurfaceVerts, false);
    expect(!!tin.loose?.has(lines[0])).toBe(maxSurfaceVerts === 0);
    expect(!!tin.loose?.has(lines[1])).toBe(maxSurfaceVerts === 0);
    const { groundEdges: packed } = buildTerrainMesh({ tile: TILE, grid: GRID, heights: lattice(flat), surface: tin, cover });
    expect(packed).toBeDefined();
    const dataStart = (1 + GROUND_EDGE_GRID ** 2) * 4;
    const sideRamps = [];
    for (let at = dataStart; at < packed![1] * 4; at += 8) {
      sideRamps.push(withGlow(packed![at + 4], 0), withGlow(packed![at + 5], 0));
    }
    expect(sideRamps).toContain(SHOULDER_RAMP);
    for (const line of lines) expect(sideRamps).not.toContain(classifyLine(line.tags)!.ramp);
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
