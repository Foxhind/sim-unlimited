import { describe, expect, it } from 'vitest';
import { material, PAVING_STONES_ID, RAMP, snowy, withGlow } from '../src/engine/palette';
import { VEGETATION } from '../src/engine/grass';
import { COAST_WIDTH_M, GROUND_BLEND_REACH, BEACH_EDGE, COAST_EDGE, DUNE_EDGE, FLOW_EDGE, SAND_LEFT, WATER_EDGE_GRID, GROUND_EDGE_GRID, GROUND_EDGE_INDEX_MASK, GROUND_EDGE_WIDTH_SHIFT, PAVING_EDGE_REF_CM, TAGGED_ASPHALT_ID, surfaceEdges, type GroundEdgeSurface } from '../src/world/ground-transitions';
import { groundVertexTransitions } from '../src/world/ground-vertices';
import { enuToLatLon, tileCenter } from '../src/world/geodesy';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { ShoreSegments } from '../src/world/shore-distance';
import { BANK_SAND, BANK_WIDTH_SHIFT, LAND_DISTANCE_EXTRA, waterDistanceBaker } from '../src/world/water-vertices';
import { flowRamp } from '../src/world/water-flow';
import { buildTerrainMesh, fillBeachGaps } from '../src/world/terrain-mesher';
import { areaOf, data, GRID, lattice, osmMeshOf, road, square, TILE, townMesh } from './roads-helpers';
import { pavingSegment, surfaceMaterial } from '../src/world/surface-materials';
import { classifyLine, SHOULDER_RAMP } from '../src/world/way-styles';

const triangles = [{ a: 0, b: 1, c: 2 }, { a: 1, b: 0, c: 3 }];
const x = [-4, 4, 0, 0];
const z = [0, 0, 5, -5];
const grass: GroundEdgeSurface = { shape: 0, kind: 'area', ramp: RAMP.GRASS, plants: VEGETATION.grass, water: false };
const field: GroundEdgeSurface = { shape: 1, kind: 'area', ramp: RAMP.FIELD, plants: VEGETATION.crop, water: false };

function landSample(edges: Uint32Array<ArrayBuffer>, x: number, z: number, height = 0, ramp = RAMP.GRASS) {
  const vertices = new Float32Array([x, height, z, 0, 1, 0, x + 1, height, z, 0, 1, 0, x, height, z + 1, 0, 1, 0]);
  const buffer = waterDistanceBaker(edges.buffer)({ vertices: vertices.buffer, ramps: new Uint32Array(3).fill(ramp).buffer });
  if (!buffer) return;
  const data = new Uint16Array(buffer);
  const step = COAST_WIDTH_M * GROUND_BLEND_REACH / 255;
  const material = data[2] | (data[3] << 16);
  return {
    bank: (255 - (data[0] & 255)) * step + (data[1] >>> 8) * LAND_DISTANCE_EXTRA / 255, sea: (255 - (data[0] >>> 8)) * step,
    rise: (data[1] & 255) * step / 4, sandy: !!(material & BANK_SAND), width: (material >>> BANK_WIDTH_SHIFT) / 2,
  };
}

describe('ground cover transitions', () => {
  it('keeps the bank and water under a bridge out of the approach surface', () => {
    const approach: GroundEdgeSurface = { ...field, kind: 'path', ramp: surfaceMaterial('compacted')!, plants: VEGETATION.none };
    expect(surfaceEdges(triangles, [approach, grass], x, z, 24).groundEdges).toBeDefined();
    for (const water of [false, true]) {
      expect(surfaceEdges(triangles, [{ ...approach, bridge: true }, { ...grass, water }], x, z, 24)).toEqual({ groundEdges: undefined, waterEdges: undefined });
    }
  });

  it('indexes one shared boundary with the material and vegetation of each side', () => {
    const data = surfaceEdges(triangles, [grass, field], x, z, 24).groundEdges!;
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
    expect(data[across + 1]).toBeGreaterThan(data[across]);
  });

  it('keeps continuous ground, non-water ramps and surface markings out of the blend table', () => {
    expect(surfaceEdges(triangles, [grass, grass], x, z, 24)).toEqual({ groundEdges: undefined, waterEdges: undefined });
    expect(surfaceEdges(triangles, [grass, { ...field, water: true }], x, z, 24)).toEqual({ groundEdges: undefined, waterEdges: undefined });
    expect(surfaceEdges(triangles, [grass, { ...field, kind: 'pitchPaint' }], x, z, 24)).toEqual({ groundEdges: undefined, waterEdges: undefined });
  });

  it('distinguishes beaches and natural banks even with glow and snow flags', () => {
    const sea = { ...field, water: true, ramp: withGlow(RAMP.SEA, 2) };
    const sand = { ...grass, ramp: snowy(RAMP.SAND), plants: VEGETATION.none };
    for (const [land, code] of [[grass, COAST_EDGE], [sand, BEACH_EDGE], [{ ...sand, ramp: surfaceMaterial('sand')! }, BEACH_EDGE]] as const) {
      const result = surfaceEdges(triangles, [sea, land], x, z, 24);
      const packed = result.waterEdges!;
      expect(packed[3]).toBe(1);
      expect(packed[packed[1] * 4] >>> GROUND_EDGE_WIDTH_SHIFT).toBe(code);
      expect(result.groundEdges).toBeUndefined();
      expect(landSample(packed, 0, 0, 0, land.ramp)).toMatchObject({ bank: 0, sea: 0, sandy: code === BEACH_EDGE });
      expect(packed[packed[1] * 4] >>> GROUND_EDGE_WIDTH_SHIFT).toBe(code);
    }
    expect(surfaceEdges(triangles, [sea, sea], x, z, 24)).toEqual({ groundEdges: undefined, waterEdges: undefined });
    expect(surfaceEdges(triangles, [sea, { ...grass, ramp: RAMP.CONCRETE }], x, z, 24)).toEqual({ groundEdges: undefined, waterEdges: undefined });
    expect(surfaceEdges(triangles, [sea, { ...sand, kind: 'path' }], x, z, 24)).toEqual({ groundEdges: undefined, waterEdges: undefined });
    expect(surfaceEdges(triangles, [sand, { ...sea, ramp: RAMP.POOL }], x, z, 24)).toEqual({ groundEdges: undefined, waterEdges: undefined });
  });

  it('packs local bank heights in edge order for both standing and flowing water', () => {
    for (const ramp of [RAMP.WATER, flowRamp(-1, 2)]) {
      const banks = new ShoreSegments(24);
      const wet = { ...field, water: true, ramp: withGlow(ramp, 3) };
      const result = surfaceEdges(triangles, [grass, wet], x, z, 24, undefined, banks, undefined, [820, 817, 830, 810]);
      const packed = result.waterEdges!;
      expect(result.groundEdges).toBeUndefined();
      expect(landSample(packed, -4, 1, 820)?.rise).toBe(0);
      expect(landSample(packed, 0, 1, 819.5)?.rise).toBeCloseTo(1, 2);
      expect(landSample(packed, 4, 1, 819)?.rise).toBeCloseTo(2, 2);
      expect(packed[2]).toBeGreaterThan(0);
      expect(packed[1] - packed[2]).toBe(1);
    }
  });

  it.each([undefined, 0])('keeps narrow stream banks at their mapped width with mesh budget %s', (budget) => {
    const stream = road({ waterway: 'stream', width: '2.5' }, [[15, 32], [49, 32]]);
    const flat = () => 137;
    const { cover, tin, opts } = osmMeshOf(data([stream]), flat, budget, false);
    const mesh = buildTerrainMesh({ tile: TILE, grid: GRID, surface: tin, heights: lattice(flat), cover });
    const edges = mesh.waterEdges!;
    expect(edges[2]).toBeGreaterThan(1 + WATER_EDGE_GRID ** 2);
    const floats = new Float32Array(edges.buffer);
    const refs = new Set(edges.subarray(4 * edges[1]));
    const banks = [...refs].filter(ref => (ref >>> GROUND_EDGE_WIDTH_SHIFT) >= COAST_EDGE);
    expect(banks.length).toBeGreaterThan(1);
    for (const ref of banks) {
      const at = 4 * (ref & GROUND_EDGE_INDEX_MASK);
      expect(floats[at + 5]).toBe(2.5);
      for (const j of [0, 1]) {
        const p = enuToLatLon(tileCenter(TILE), floats[at + 2 * j], -floats[at + 2 * j + 1], 0);
        expect(floats[at + 6 + j]).toBeCloseTo(opts.sampleHeight(p.lon, p.lat), 2);
      }
    }
  });

  it('keeps a river cap on the sea in the separate water draw', () => {
    const river = areaOf({ natural: 'water', water: 'river' }, square(32, 32, 6));
    const { opts, tin, cover } = osmMeshOf(data([], [river]), () => -10);
    const { water } = buildOsmMesh({ ...opts, tin, cover });
    expect(water.vertexCount).toBeGreaterThan(0);
    expect(new Set(water.ramps.subarray(0, water.vertexCount))).toEqual(new Set([RAMP.SEA]));
  });

  it('fades flow without a beach or shallow stripe across a river mouth or lake inlet', () => {
    const river = { ...field, water: true, ramp: flowRamp(-1, 1) };
    const banks = new ShoreSegments(24);
    for (const ramp of [RAMP.SEA, RAMP.WATER]) {
      const result = surfaceEdges(triangles, [river, { ...river, ramp }], x, z, 24, undefined, banks);
      const packed = result.waterEdges!;
      expect(packed[packed[1] * 4] >>> GROUND_EDGE_WIDTH_SHIFT).toBe(FLOW_EDGE);
      expect(packed[2]).toBe(0);
      expect(result.groundEdges).toBeUndefined();
      expect(landSample(packed, 0, 0)).toBeUndefined();
      const values = new Uint16Array(waterDistanceBaker(packed.buffer)({
        vertices: new Float32Array([-4, 0, 0, 0, 1, 0, 4, 0, 0, 0, 1, 0, 0, 0, 5, 0, 1, 0]).buffer,
        ramps: new Uint32Array(3).fill(river.ramp).buffer,
      })!);
      expect(values[0]).toBe(0); // No bank or sea proximity at a confluence.
      expect(values[1]).toBe(255); // Current boundary, no shoal.
      expect(values[9]).toBe(170);
    }
    expect(surfaceEdges(triangles, [river, { ...river, ramp: flowRamp(1, 2) }], x, z, 24, undefined, banks)).toEqual({ groundEdges: undefined, waterEdges: undefined });
    expect(banks.lines).toHaveLength(0);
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

  it('bakes land distance through zero and ignores changes of current when tracking the nearest sea', () => {
    const water = { ...field, water: true, ramp: RAMP.WATER };
    const sea = { ...water, ramp: RAMP.SEA };
    const lines = [10, 11, 12, 2.25, 12, 6].map((z, i) => ({
      a: [0, z] as [number, number], b: [32, z] as [number, number],
      left: i === 4 ? sea : i === 5 ? { ...water, ramp: flowRamp(1, 0) } : water,
      right: i === 5 ? sea : grass, inside: 1 as const,
    }));
    const result = surfaceEdges([], [], [], [], WATER_EDGE_GRID * 16, lines);
    const packed = result.waterEdges!;
    expect(result.groundEdges).toBeUndefined();
    for (const z of [0, 1, 2.25, 3.5]) {
      const sample = landSample(packed, 2, z)!;
      expect(sample.bank).toBeCloseTo(Math.abs(z - 2.25), 1);
      expect(sample.sea).toBeCloseTo(12 - z, 1);
    }
    expect(landSample(packed, 2, 30)).toBeUndefined();
  });

  it('bakes a dense bank list in constant space, preserving a narrow stream and dry references', () => {
    const water = { ...field, water: true, ramp: RAMP.WATER, channelWidth: 2.5 };
    const lines = [...Array.from({ length: 34 }, (_, i) => 7 + i / 10), 3, 0.5, 0].map((z, i) => ({
      a: [0, z] as [number, number], b: [32, z] as [number, number],
      left: i === 36 ? field : water, right: grass, inside: 1 as const,
    }));
    const result = surfaceEdges([], [], [], [], WATER_EDGE_GRID * 16, lines);
    const packed = result.waterEdges!;
    const index = result.groundEdges!;
    const first = 1 + GROUND_EDGE_GRID ** 2;
    expect(index[1]).toBe(first + 2);
    expect(index[2]).toBe(0);
    expect(index[3]).toBe(0);
    expect(index[index[1] * 4] & GROUND_EDGE_INDEX_MASK).toBe(first);
    expect(index[4 * first + 4]).toBe(field.ramp);
    expect(index[4 * first + 5]).toBe(grass.ramp);
    const dry = surfaceEdges([], [], [], [], WATER_EDGE_GRID * 16, lines.slice(-1)).groundEdges!;
    expect(result.groundEdges).toEqual(dry);
    for (const z of [0.5, 1, 2, 3]) {
      const sample = landSample(packed, 2, z)!;
      expect(sample.bank).toBeCloseTo(Math.min(Math.abs(z - 0.5), Math.abs(z - 3)), 1);
      expect(sample.width).toBe(2.5);
    }
  });

  it('only bakes visible natural land near water, skipping hard surfaces and pools', () => {
    const wet = { ...field, water: true, ramp: RAMP.WATER };
    const packed = surfaceEdges(triangles, [grass, wet], x, z, WATER_EDGE_GRID * 16).waterEdges!;
    expect(landSample(packed, 0, 2)?.bank).toBeCloseTo(2);
    expect(landSample(packed, 0, 2, 0, RAMP.CONCRETE)).toBeUndefined();
    expect(landSample(packed, 0, 2, 0, RAMP.POOL)).toBeUndefined();
    expect(landSample(packed, 0, 20)).toBeUndefined();
  });

  it('extends a long inland triangle even if a dry face visited its far corner first', () => {
    const banks = new ShoreSegments(127.5);
    const wet = { ...grass, water: true, ramp: RAMP.SEA };
    const edges = surfaceEdges([], [], [], [], 127.5, [{
      a: [-20, 0], b: [20, 0], left: grass, right: wet, inside: 1,
    }], banks).waterEdges!;
    const xyz = new Float32Array([
      -10, 0, 0, 0, 1, 0, 10, 0, 0, 0, 1, 0, 0, 0, 60, 0, 1, 0,
      -10, 0, 80, 0, 1, 0, 10, 0, 80, 0, 1, 0,
    ]);
    const baked = new Uint16Array(waterDistanceBaker(edges.buffer)({
      vertices: xyz.buffer, ramps: new Uint32Array(5).fill(RAMP.GRASS).buffer,
      index: new Uint32Array([2, 3, 4, 0, 1, 2]).buffer,
    })!);
    const at = (i: number) => (1 - (baked[4 * i] & 255) / 255) * COAST_WIDTH_M * GROUND_BLEND_REACH
      + (baked[4 * i + 1] >>> 8) * LAND_DISTANCE_EXTRA / 255;
    expect(at(0)).toBe(0);
    expect(at(2) / 10).toBeCloseTo(6, 1);
    expect(baked[4 * 3 + 1]).toBe(0); // Entirely dry, no long-range lookup.
  });

  it('bakes wide dunes beyond the cells containing the actual edges', () => {
    const sand = { ...field, ramp: RAMP.SAND, plants: VEGETATION.none };
    const lines = Array.from({ length: 8 }, (_, i) => ({
      a: [0, 0.1 * i] as [number, number], b: [32, 0.1 * i] as [number, number],
      left: sand, right: grass, inside: 1 as const,
    }));
    const packed = surfaceEdges([], [], [], [], WATER_EDGE_GRID * 16, lines).groundEdges!;
    const bake = (z: number) => groundVertexTransitions(packed, new Float32Array([
      1, 0, z, 0, 1, 0, 2, 0, z, 0, 1, 0, 1, 0, z + 1, 0, 1, 0,
    ]), new Uint32Array(3).fill(sand.ramp), true);
    expect(new Uint16Array(bake(16)!.buffer)[1] & 255).toBe(DUNE_EDGE);
    expect(bake(28)).toBeUndefined();
  });

  it('leaves both default and tagged asphalt sharp while blending the outer verge', () => {
    const shoulder = { ...field, kind: 'shoulder' } as const;
    expect(surfaceEdges(triangles, [grass, shoulder], x, z, 24).groundEdges).toBeDefined();
    for (const ramp of [RAMP.ASPHALT, withGlow(snowy(material(TAGGED_ASPHALT_ID)), 2)]) {
      const road = { ...grass, kind: 'carriageway' as const, ramp };
      expect(surfaceEdges(triangles, [road, shoulder], x, z, 24)).toEqual({ groundEdges: undefined, waterEdges: undefined });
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
          const packed = surfaceEdges(triangles, [path, { ...neighbour, shape: 1 }], x, z, 24).groundEdges;
          if (surface === 'paving_stones' && !way.colour) {
            expect(packed).toBeDefined();
            expect(packed![packed![1] * 4] >>> GROUND_EDGE_WIDTH_SHIFT).toBe(PAVING_EDGE_REF_CM);
          } else expect(packed).toBeUndefined();
        }
      }
    }
    const gravel = { ...grass, kind: 'path' as const, ramp: surfaceMaterial('gravel')! };
    expect(surfaceEdges(triangles, [gravel, field], x, z, 24).groundEdges).toBeDefined();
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
    expect(surfaceEdges(triangles, [paving, paving], x, z, 24)).toEqual({ groundEdges: undefined, waterEdges: undefined });
    const bend = { ...paving, paving: pavingSegment([0, 0], [1, 1]) };
    const edge = 1 + GROUND_EDGE_GRID ** 2;
    for (const [other, sides] of [[bend, 3], [field, 2]] as const) {
      const data = surfaceEdges(triangles, [paving, other], x, z, 24).groundEdges!;
      expect(data[1]).toBe(edge + 2);
      expect(data[4 * (edge + 1) + 3]).toBe(sides);
      expect(data[data[1] * 4] >>> GROUND_EDGE_WIDTH_SHIFT).toBe(PAVING_EDGE_REF_CM);
    }
  });
});
