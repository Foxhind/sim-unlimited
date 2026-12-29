import { describe, expect, it } from 'vitest';
import { LIGHT, RAMP, rampIndex, snowy } from '../src/engine/palette';
import { enuToLatLon, tileBounds, tileCenter, tileLattice, type Tile } from '../src/world/geodesy';
import { buildGroundCover } from '../src/world/ground-cover';
import { AIRFIELD_LIGHT_TAXI_INSET } from '../src/world/aeroway-lights';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { buildProps, CHRISTMAS_BULBS, CHRISTMAS_TREE, climateLatitude, FOREST, INSTANCE, LONE_TREE, loneTreeType, MARINA, ORCHARD, TREE, TREE_GEOMETRY, TREE_MESHES, TREE_PROXY_MESHES, TREE_STRIDE, TREE_TYPES, TREE_THIN, TREE_VERTEX_FLOATS, treeColour, treeKeep, treeWeights } from '../src/world/props-mesher';
import type { OsmTileData } from '../src/world/osm-types';
import type { HeightSampler } from '../src/world/terrain-source';
import { TURBINE_PART, turbineDimensions, turbineSpin } from '../src/world/wind-turbine';

const TILE: Tile = { z: 14, x: 8800, y: 5500 };

function squareRing(): [number, number][] {
  const b = tileBounds(TILE);
  const dx = (b.east - b.west) * 0.2;
  const dy = (b.north - b.south) * 0.2;
  const w = b.west + dx, e = b.east - dx, s = b.south + dy, n = b.north - dy;
  return [[w, s], [e, s], [e, n], [w, n], [w, s]];
}

function runwayLine(): [number, number][] {
  const c = tileCenter(TILE);
  const b = tileBounds(TILE);
  return [
    [b.west + (b.east - b.west) * 0.2, c.lat],
    [b.west + (b.east - b.west) * 0.8, c.lat],
  ];
}

const flat = () => 100;
const empty: OsmTileData = { areas: [], lines: [], points: [], buildings: [] };

function props(data: OsmTileData, detail: 'full' | 'large' = 'full', sample: HeightSampler = flat) {
  return buildProps({ tile: TILE, detail, data, sampleHeight: sample });
}

describe('tree geometry', () => {
  it('packs one unit-height silhouette per tree type (then the props), with unit normals', () => {
    expect(TREE_MESHES.length).toBe(TREE_TYPES + Object.keys(INSTANCE).length);
    let next = 0;
    for (const m of TREE_MESHES) {
      expect(m.first).toBe(next);
      expect(m.count % 3).toBe(0);
      expect(m.count).toBeGreaterThan(0);
      next += m.count;
    }
    expect(TREE_PROXY_MESHES[INSTANCE.CHRISTMAS_TREE]?.first).toBe(next);
    for (let i = 0; i < next; i++) {
      const v = TREE_GEOMETRY.subarray(i * TREE_VERTEX_FLOATS, (i + 1) * TREE_VERTEX_FLOATS);
      if (v[6] >= 0) expect(Math.hypot(v[3], v[4], v[5])).toBeCloseTo(1, 5);
      if (i >= TREE_MESHES[INSTANCE.TURBINE].first) continue;
      expect(v[1]).toBeGreaterThanOrEqual(0);
      if (i < TREE_MESHES[TREE_TYPES].first) expect(v[1]).toBeLessThanOrEqual(1);
      expect([0, 1]).toContain(v[6]);
    }
  });

  it('reuses four low-poly faces including their positions and normals, and preserves Christmas bulbs', () => {
    for (let type = 0; type < TREE_TYPES; type++) {
      const mesh = TREE_MESHES[type];
      const proxy = TREE_PROXY_MESHES[type] ?? mesh;
      expect(proxy.count).toBe(12);
      expect(proxy.first).toBeGreaterThanOrEqual(mesh.first);
      expect(proxy.first + proxy.count).toBeLessThanOrEqual(mesh.first + mesh.count);
    }
    const proxy = TREE_PROXY_MESHES[INSTANCE.CHRISTMAS_TREE]!;
    expect(proxy.count - CHRISTMAS_BULBS.length / TREE_VERTEX_FLOATS).toBe(12);
    expect((proxy.first + proxy.count) * TREE_VERTEX_FLOATS).toBe(TREE_GEOMETRY.length);
    expect(TREE_GEOMETRY.slice((proxy.first + 12) * TREE_VERTEX_FLOATS)).toEqual(CHRISTMAS_BULBS);
  });

  it('includes a trunk, a unit-height crown and multicoloured bulbs on a Christmas tree', () => {
    const { first, count } = TREE_MESHES[INSTANCE.CHRISTMAS_TREE];
    const parts = new Set<number>();
    let crownTop = 0, bulbTop = 0;
    for (let i = first * TREE_VERTEX_FLOATS; i < (first + count) * TREE_VERTEX_FLOATS; i += TREE_VERTEX_FLOATS) {
      const part = TREE_GEOMETRY[i + 6];
      if (part === 0) crownTop = Math.max(crownTop, TREE_GEOMETRY[i + 1]);
      if (part === CHRISTMAS_TREE.TOPPER_PART) bulbTop = Math.max(bulbTop, TREE_GEOMETRY[i + 1]);
      if (part < 0) {
        const [x, y, z, cx, cy, cz] = TREE_GEOMETRY.subarray(i, i + TREE_VERTEX_FLOATS);
        expect(Math.hypot(x - cx, y - cy, z - cz)).toBeCloseTo(part === CHRISTMAS_TREE.TOPPER_PART ? 0.014 : 0.0065, 6);
      }
      parts.add(part);
    }
    expect(crownTop).toBe(1);
    expect(bulbTop).toBeGreaterThan(crownTop);
    expect(parts.has(1)).toBe(true);
    expect([...parts].filter((part) => part < CHRISTMAS_TREE.TOPPER_PART)).toHaveLength(5);
  });

  it('gives broadleaves, pines and palms a trunk and spruces, cypresses and shrubs none', () => {
    const hasTrunk = (type: number) => {
      const { first, count } = TREE_MESHES[type];
      for (let i = first; i < first + count; i++) if (TREE_GEOMETRY[i * TREE_VERTEX_FLOATS + 6] === 1) return true;
      return false;
    };
    expect([TREE.BROADLEAF, TREE.PINE, TREE.PALM].every(hasTrunk)).toBe(true);
    expect([TREE.SPRUCE, TREE.CYPRESS, TREE.SHRUB].some(hasTrunk)).toBe(false);
  });
});

describe('wind turbines', () => {
  it('uses mapped hub height and rotor diameter, or derives the hub from total height', () => {
    expect(turbineDimensions({ 'height:hub': '80 m', 'rotor:diameter': '70 m' })).toEqual({ hub: 80, radius: 35 });
    expect(turbineDimensions({ height: '115', 'rotor:diameter': '70' })).toEqual({ hub: 80, radius: 35 });
    expect(turbineDimensions({})).toEqual({ hub: 80, radius: 45 });
  });

  it('has three blade tips a third of a turn apart', () => {
    const { first, count } = TREE_MESHES[INSTANCE.TURBINE];
    const sectors = new Set<number>();
    for (let i = first; i < first + count; i++) {
      const j = i * TREE_VERTEX_FLOATS;
      if (TREE_GEOMETRY[j + 6] !== TURBINE_PART.ROTOR) continue;
      const y = TREE_GEOMETRY[j + 1], z = TREE_GEOMETRY[j + 2];
      if (Math.hypot(y, z) > 0.99) sectors.add(Math.round(Math.atan2(z, y) / (2 * Math.PI / 3)));
    }
    expect([...sectors].sort()).toEqual([-1, 0, 1]);
  });

  it('spins faster with working wind and stops in calm or storm winds', () => {
    expect(turbineSpin(0)).toBe(0);
    expect(turbineSpin(6)).toBeGreaterThan(0);
    expect(turbineSpin(12)).toBeGreaterThan(turbineSpin(6));
    expect(turbineSpin(25)).toBe(0);
  });
});

describe('tree types by climate', () => {
  const top = (w: number[]) => w.indexOf(Math.max(...w));

  it('runs from palms in the tropics through stone pines to spruce in the north', () => {
    expect(treeWeights(10)[TREE.PALM]).toBeGreaterThan(0.3);
    expect(top(treeWeights(36.6))).toBe(TREE.PINE); // Fethiye
    expect(treeWeights(36.6)[TREE.SPRUCE]).toBeLessThan(0.1);
    expect(treeWeights(36.6)[TREE.PALM]).toBe(0);
    expect(top(treeWeights(45))).toBe(TREE.BROADLEAF);
    expect(top(treeWeights(65))).toBe(TREE.SPRUCE);
    for (const lat of [0, 20, 30, 40, 50, 60, 80]) {
      expect(treeWeights(lat).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    }
  });

  it('climbs toward spruce with elevation, both hemispheres alike', () => {
    expect(climateLatitude(-36.6, 0)).toBe(36.6);
    expect(climateLatitude(47.3, 1500)).toBeCloseTo(57.3, 5); // Innsbruck mountainside
    expect(climateLatitude(10, -20)).toBe(10);
    expect(top(treeWeights(climateLatitude(47.3, 1500)))).toBe(TREE.SPRUCE);
  });

  it('follows the leaf type of the wood', () => {
    const needle = treeWeights(36.6, { leaf_type: 'needleleaved' });
    expect(needle[TREE.BROADLEAF] + needle[TREE.PALM]).toBe(0);
    const broad = treeWeights(60, { leaf_type: 'broadleaved' });
    expect(broad[TREE.SPRUCE] + broad[TREE.PINE] + broad[TREE.CYPRESS]).toBe(0);
    expect(treeWeights(36.6, { wood: 'deciduous' })[TREE.PINE]).toBe(0);
    // no needle tree in the band: a pine in the south, a spruce in the north
    expect(top(treeWeights(10, { leaf_type: 'needleleaved' }))).toBe(TREE.PINE);
    expect(treeWeights(36.6, { leaf_type: 'mixed' })).toEqual(treeWeights(36.6));
  });
});

describe('buildProps trees (Q36)', () => {
  it('scatters deterministic trees inside forest areas', () => {
    const data: OsmTileData = { ...empty, areas: [{ rings: [squareRing()], tags: { landuse: 'forest' } }] };
    const a = props(data);
    const b = props(data);
    expect(a.trees.length).toBeGreaterThan(0);
    expect(a.trees.length % TREE_STRIDE).toBe(0);
    expect(Array.from(a.trees)).toEqual(Array.from(b.trees));
    const count = a.trees.length / TREE_STRIDE;
    let prevType = -1;
    for (let i = 0; i < count; i++) {
      const t = a.trees.subarray(i * TREE_STRIDE, (i + 1) * TREE_STRIDE);
      expect(t[1]).toBe(100);
      const [minHeight, maxHeight] = t[5] === TREE.SPRUCE ? [7.5, 15] : [8, 20];
      expect(t[3]).toBeGreaterThanOrEqual(minHeight);
      expect(t[3]).toBeLessThanOrEqual(maxHeight);
      expect(treeColour(a.trees, i * TREE_STRIDE)).toBe(snowy(RAMP.FOREST));
      expect(Number.isInteger(t[5]) && t[5] >= 0 && t[5] < TREE_TYPES).toBe(true);
      expect(t[5]).toBeGreaterThanOrEqual(prevType); // sorted by type: one draw per type
      prevType = t[5];
    }
  });

  it('plants a forest at FOREST\'s density, scaled by treeDensity; orchards keep their rows', () => {
    const forest: OsmTileData = { ...empty, areas: [{ rings: [squareRing()], tags: { landuse: 'forest' } }] };
    const count = (density?: number) =>
      buildProps({ tile: TILE, detail: 'full', data: forest, sampleHeight: flat, treeDensity: density }).trees.length / TREE_STRIDE;
    // a 0.86 km² forest: one tree to M2_PER_TREE, under the cap
    const base = count();
    expect(base).toBeGreaterThan(1500);
    expect(base).toBeLessThan(FOREST.MAX_TREES);
    expect(count(1)).toBe(base);
    expect(Math.abs(count(0.5) - base / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(count(2) - base * 2)).toBeLessThanOrEqual(1);
    expect(count(0)).toBe(0);
    // the cap scales with the density: four times as dense is not clipped back to the game's cap
    expect(Math.abs(count(4) - base * 4)).toBeLessThanOrEqual(2);
    expect(count(4)).toBeGreaterThan(FOREST.MAX_TREES);
    const orchard: OsmTileData = { ...empty, areas: [{ rings: [squareRing()], tags: { landuse: 'orchard' } }] };
    const rows = (density?: number) =>
      buildProps({ tile: TILE, detail: 'full', data: orchard, sampleHeight: flat, treeDensity: density }).trees.length;
    expect(rows(3)).toBe(rows());
  });

  it('scatters park trees at a third of the forest density', () => {
    const rings = [squareRing()];
    const forest = props({ ...empty, areas: [{ rings, tags: { landuse: 'forest' } }] }).trees;
    const park = props({ ...empty, areas: [{ rings, tags: { leisure: 'park' } }] }).trees;
    expect(park.length).toBeGreaterThan(0);
    expect(Math.abs(park.length - forest.length / 3)).toBeLessThanOrEqual(TREE_STRIDE);
  });

  it('keeps forest density when a park covers the same area', () => {
    const rings = [squareRing()];
    const forest = { rings, tags: { landuse: 'forest' } };
    const park = { rings, tags: { leisure: 'park' } };
    const expected = props({ ...empty, areas: [forest] }).trees;
    expect(props({ ...empty, areas: [park, forest] }).trees).toEqual(expected);
    expect(props({ ...empty, areas: [{ rings, tags: { ...forest.tags, ...park.tags } }] }).trees).toEqual(expected);
  });

  it('keeps sparse park trees outside a partially overlapping wood and in its holes', () => {
    const ring = squareRing();
    const { lon: mid, lat: midLat } = tileCenter(TILE);
    const [[w, s], [e], [, n]] = ring;
    const holeW = w + (e - w) / 8, holeE = w + (e - w) * 3 / 8;
    const holeS = (s + midLat) / 2, holeN = (n + midLat) / 2;
    const hole: [number, number][] = [[holeW, holeS], [holeE, holeS], [holeE, holeN], [holeW, holeN], [holeW, holeS]];
    const park = { rings: [ring], tags: { leisure: 'park' } };
    const wood = { rings: [[[w, s], [mid, s], [mid, n], [w, n], [w, s]], hole], tags: { natural: 'wood' } } satisfies OsmTileData['areas'][number];
    // Encode which part of the park each tree stands in using the terrain height.
    const height = (lon: number, lat: number) => lon >= mid ? 300 :
      lon > holeW && lon < holeE && lat > holeS && lat < holeN ? 200 : 100;
    const countAt = (trees: Float32Array, y: number) => trees.filter((v, i) => i % TREE_STRIDE === 1 && v === y).length;
    const forestTrees = props({ ...empty, areas: [wood] }, 'full', height).trees;
    const mixedTrees = props({ ...empty, areas: [park, wood] }, 'full', height).trees;
    const parkTrees = props({ ...empty, areas: [park] }, 'full', height).trees;
    expect(countAt(mixedTrees, 100)).toBe(countAt(forestTrees, 100));
    expect(countAt(mixedTrees, 200)).toBeGreaterThan(0);
    expect(countAt(mixedTrees, 300)).toBeGreaterThan(0);
    expect(countAt(mixedTrees, 300)).toBeLessThan(countAt(parkTrees, 300) * 1.2);
  });

  it('mixes types in a forest and keeps them to the climate', () => {
    const data: OsmTileData = { ...empty, areas: [{ rings: [squareRing()], tags: { landuse: 'forest' } }] };
    const types = (sample: () => number, tags: Record<string, string> = { landuse: 'forest' }) => {
      const p = buildProps({ tile: TILE, detail: 'full', data: { ...data, areas: [{ ...data.areas[0], tags }] }, sampleHeight: sample });
      const n = new Array(TREE_TYPES).fill(0);
      for (let i = 5; i < p.trees.length; i += TREE_STRIDE) n[p.trees[i]]++;
      return n;
    };
    const lowland = types(flat);
    expect(lowland.filter((v) => v > 0).length).toBeGreaterThan(1);
    expect(lowland[TREE.PALM]).toBe(0); // this tile is at ~42 deg N
    const alpine = types(() => 2500);
    expect(alpine[TREE.SPRUCE]).toBeGreaterThan(alpine.reduce((a, b) => a + b, 0) * 0.6);
    const needle = types(flat, { landuse: 'forest', leaf_type: 'needleleaved' });
    expect(needle[TREE.BROADLEAF] + needle[TREE.PALM]).toBe(0);
  });

  it('caps tree count and skips water-level samples', () => {
    const data: OsmTileData = { ...empty, areas: [{ rings: [squareRing()], tags: { natural: 'wood' } }] };
    const big = props(data);
    expect(big.trees.length / TREE_STRIDE).toBeLessThanOrEqual(2500);
    const wet = props(data, 'full', () => -5);
    expect(wet.trees.length).toBe(0);
  });

  it('plants trees in a forest over its shaded floor', () => {
    const data: OsmTileData = { ...empty, areas: [{ rings: [squareRing()], tags: { landuse: 'forest' } }] };
    expect(props(data).trees.length).toBeGreaterThan(0);
    expect(buildOsmMesh({ tile: TILE, detail: 'full', data, sampleHeight: flat }).vertexCount).toBeGreaterThan(0);
  });

  it('keeps every tree near, a falling share farther, TREE_THIN.KEEP from FAR_M on', () => {
    expect(treeKeep(0)).toBe(1);
    expect(treeKeep(TREE_THIN.NEAR_M)).toBe(1);
    expect(treeKeep((TREE_THIN.NEAR_M + TREE_THIN.FAR_M) / 2)).toBeCloseTo((1 + TREE_THIN.KEEP) / 2, 6);
    expect(treeKeep(TREE_THIN.FAR_M)).toBeCloseTo(TREE_THIN.KEEP, 6);
    expect(treeKeep(50000)).toBeCloseTo(TREE_THIN.KEEP, 6);
  });

  it('the first quarter of a type\u2019s trees is spread over every wood of the tile (far tiles draw only it)', () => {
    // two woods, west and east of the tile's middle: planted one after the other
    const b = tileBounds(TILE);
    const mid = (b.west + b.east) / 2, w = (b.east - b.west) * 0.3, s = b.south + (b.north - b.south) * 0.2, n = b.north - (b.north - b.south) * 0.2;
    const wood = (x0: number, x1: number): [number, number][] => [[x0, s], [x1, s], [x1, n], [x0, n], [x0, s]];
    const tags = { landuse: 'forest', leaf_type: 'needleleaved' };
    const data: OsmTileData = { ...empty, areas: [{ rings: [wood(mid - w, mid - w / 3)], tags }, { rings: [wood(mid + w / 3, mid + w)], tags }] };
    const t = props(data).trees;
    for (let start = 0; start < t.length;) {
      let end = start;
      while (end < t.length && t[end + 5] === t[start + 5]) end += TREE_STRIDE;
      const total = (end - start) / TREE_STRIDE, first = Math.ceil(total * TREE_THIN.KEEP);
      if (total >= 200) {
        let west = 0;
        for (let i = 0; i < first; i++) if (t[start + i * TREE_STRIDE] < 0) west++;
        expect(west / first).toBeGreaterThan(0.35);
        expect(west / first).toBeLessThan(0.65);
      }
      start = end;
    }
  });

  it('plants the same trees in the same order every time', () => {
    const data: OsmTileData = { ...empty, areas: [{ rings: [squareRing()], tags: { landuse: 'forest' } }] };
    expect(Array.from(props(data).trees)).toEqual(Array.from(props(data).trees));
  });

  it('foliage takes the ramp given for the ground under each tree', () => {
    const data: OsmTileData = { ...empty, areas: [{ rings: [squareRing()], tags: { landuse: 'forest' } }] };
    const p = buildProps({ tile: TILE, detail: 'full', data, sampleHeight: flat, treeRamp: () => 77 });
    expect(p.trees.length).toBeGreaterThan(0);
    for (let i = 0; i < p.trees.length; i += TREE_STRIDE) expect(treeColour(p.trees, i)).toBe(snowy(77));
  });

  it('ignores residential areas and the large detail layer', () => {
    const data: OsmTileData = { ...empty, areas: [{ rings: [squareRing()], tags: { landuse: 'residential' } }] };
    expect(props(data).trees.length).toBe(0);
    const forest: OsmTileData = { ...empty, areas: [{ rings: [squareRing()], tags: { landuse: 'forest' } }] };
    expect(props(forest, 'large').trees.length).toBe(0);
    expect(props(forest, 'large').lights.length).toBe(0);
  });
});

describe('tree clearance at roads and sports pitches', () => {
  const center = tileCenter(TILE);
  const lonMetre = 1 / (111320 * Math.cos(center.lat * Math.PI / 180));
  const at = (x: number, n: number): [number, number] => [center.lon + x * lonMetre, center.lat + n / 111320];
  const road = { points: [at(-100, 0), at(100, 0)], tags: { highway: 'residential', width: '12' } };
  const spruce = (x: number, n: number) => ({ at: at(x, n), tags: { natural: 'tree', genus: 'Picea', height: '20' } });
  const instances = (t: Float32Array) => Array.from({ length: t.length / TREE_STRIDE }, (_, i) =>
    t.subarray(i * TREE_STRIDE, (i + 1) * TREE_STRIDE));

  function maxCrownRadius(tree: Float32Array): number {
    const { first, count } = TREE_MESHES[tree[5]];
    let radius = 0;
    for (let i = first; i < first + count; i++) {
      const k = i * TREE_VERTEX_FLOATS;
      radius = Math.max(radius, Math.hypot(TREE_GEOMETRY[k], TREE_GEOMETRY[k + 2]));
    }
    return radius * tree[3] * tree[8];
  }

  it('fits a mapped hedge up to the road shoulder without leaving a tree margin or planting on the road', () => {
    const hedges = [0, 6.4, 7, 10].map(n => ({ at: at(0, n), base: 100, height: 1.5, radius: 0.6, raised: false }));
    const data = { ...empty, lines: [road] };
    const result = buildProps({ tile: TILE, detail: 'full', data, sampleHeight: flat, hedges, treeRamp: () => 77 });
    const row = instances(result.hedges);
    expect(row).toHaveLength(2);
    expect(Math.abs(row[0][2]) - maxCrownRadius(row[0])).toBeCloseTo(6.5, 2);
    expect(maxCrownRadius(row[1])).toBeCloseTo(0.6);
    expect(treeColour(result.hedges, 0)).toBe(snowy(77));
  });

  it('scatters low shrubs on scrub, respecting holes, road clearance and forest density settings', () => {
    const outer = [at(-40, -30), at(40, -30), at(40, 30), at(-40, 30), at(-40, -30)];
    const hole = [at(-10, 10), at(10, 10), at(10, 20), at(-10, 20), at(-10, 10)];
    const scrub = { rings: [outer, hole], tags: { natural: 'scrub' } };
    const data = { ...empty, lines: [road], areas: [scrub, { rings: [outer, hole], tags: { leisure: 'park' } }] };
    const shrubs = (treeDensity: number) => buildProps({ tile: TILE, detail: 'full', data, sampleHeight: flat, treeDensity }).trees;
    const all = shrubs(1);
    expect(all).toEqual(shrubs(1));
    expect(all.length).toBeGreaterThan(100 * TREE_STRIDE);
    expect(shrubs(0)).toHaveLength(0);
    expect(Math.abs(shrubs(0.5).length - all.length / 2)).toBeLessThanOrEqual(TREE_STRIDE);
    for (const shrub of instances(all)) {
      expect(shrub[5]).toBe(TREE.SHRUB);
      expect(shrub[3]).toBeGreaterThanOrEqual(0.8);
      expect(shrub[3]).toBeLessThanOrEqual(2.2);
      expect(Math.abs(shrub[2]) - maxCrownRadius(shrub)).toBeGreaterThan(6.45);
      expect(Math.abs(shrub[0]) < 9.9 && shrub[2] < -10.1 && shrub[2] > -19.9).toBe(false);
    }
  });

  it('leaves an elevated lake clear of trees while keeping them on its island and shore', () => {
    const rectangle = (w: number, e: number, s: number, n: number) => [at(w, s), at(e, s), at(e, n), at(w, n), at(w, s)];
    const lake = { rings: [rectangle(-100, 100, -100, 100), rectangle(-30, 30, -30, 30)], tags: { natural: 'water' } };
    const land = [rectangle(-160, 160, -160, 160)];
    const height: HeightSampler = (lon, lat) => {
      const [[west, south], , [east, north]] = lake.rings[0];
      const [[islandWest, islandSouth], , [islandEast, islandNorth]] = lake.rings[1];
      const inLake = lon > west && lon < east && lat > south && lat < north;
      const onIsland = lon > islandWest && lon < islandEast && lat > islandSouth && lat < islandNorth;
      return inLake && !onIsland ? 150 : 100;
    };
    const positions = (trees: Float32Array[]) => trees.map((tree) => [tree[0], tree[2]].join(',')).sort();
    const treeTags: Record<string, string>[] = [{ landuse: 'forest' }, { leisure: 'park' }, { landuse: 'orchard' }, { natural: 'scrub' }];
    for (const tags of treeTags) {
      const data = { ...empty, areas: [{ rings: land, tags }] };
      const before = props(data, 'full', height).trees;
      const dryTrees = instances(before).filter((tree) => tree[1] === 100);
      expect(dryTrees.length).toBeLessThan(before.length / TREE_STRIDE);
      const trees = instances(props({ ...data, areas: [...data.areas, lake] }, 'full', height).trees);
      expect(positions(trees)).toEqual(positions(dryTrees));
    }
    const points = [spruce(0, 0), spruce(50, 0), spruce(120, 0)];
    const row = { points: [at(-85, 0), at(-45, 0)], tags: { natural: 'tree_row' } };
    const trees = instances(props({ ...empty, areas: [lake], lines: [row], points }).trees);
    expect(trees.map((tree) => Math.round(tree[0])).sort((a, b) => a - b)).toEqual([0, 120]);
  });

  it('keeps a pitch inside a park clear of scattered trees, mapped trees and their crowns', () => {
    const ring = [at(-100, -20), at(100, -20), at(100, 20), at(-100, 20), at(-100, -20)];
    const pitch = { rings: [ring], tags: { leisure: 'pitch', sport: 'basketball' } };
    const park = { rings: [ring], tags: { leisure: 'park' } };
    const points = [spruce(0, 0), spruce(0, 23), spruce(0, 30), spruce(0, 50)];
    expect(props({ ...empty, areas: [park] }).trees.length).toBeGreaterThan(0);
    const trees = instances(props({ ...empty, areas: [park, pitch], points }).trees).sort((a, b) => b[2] - a[2]);
    expect(trees).toHaveLength(2);
    expect(trees[0][2]).toBeCloseTo(-30, 1);
    expect(trees[0][8]).toBeLessThan(2);
    expect(trees[1][8]).toBe(2);
    for (const tree of trees) expect(Math.abs(tree[2]) - maxCrownRadius(tree)).toBeGreaterThan(19.9);
  });

  it('rejects spruces on the road, narrows nearby mapped ones and caps distant widening', () => {
    const points = [spruce(0, 0), spruce(0, 6.3), spruce(0, 12), spruce(0, 18), spruce(0, 35)];
    const t = instances(props({ ...empty, lines: [road], points }).trees).sort((a, b) => b[2] - a[2]);
    expect(t).toHaveLength(3);
    expect(t[0][2]).toBeCloseTo(-12, 1);
    expect(t[0][3]).toBe(15);
    expect(t[0][8]).toBeGreaterThan(0.5);
    expect(t[0][8]).toBeLessThan(1);
    expect(t[1][8]).toBeGreaterThan(1);
    expect(t[1][8]).toBeLessThan(2);
    expect(t[2][8]).toBe(2);
    for (const tree of t) expect(Math.abs(tree[2]) - maxCrownRadius(tree)).toBeGreaterThan(6.5);
  });

  it('filters rows, orchards and forests where their full crowns would reach the road', () => {
    const rings = [[at(-70, -60), at(70, -60), at(70, 60), at(-70, 60), at(-70, -60)]];
    const row = { points: [at(-70, 0), at(70, 0)], tags: { natural: 'tree_row', genus: 'Picea' } };
    expect(props({ ...empty, lines: [road, row] }).trees).toHaveLength(0);
    for (const landuse of ['forest', 'orchard']) {
      const trees = instances(props({ ...empty, lines: [road], areas: [{ tags: { landuse }, rings }] }).trees);
      expect(trees.length).toBeGreaterThan(20);
      for (const tree of trees) {
        expect(tree[8]).toBeGreaterThanOrEqual(1);
        expect(Math.abs(tree[2]) - maxCrownRadius(tree)).toBeGreaterThan(6.45);
      }
    }
  });

  it('retains trees over tunnels and checks footways outside the tile edge', () => {
    const points = [spruce(0, 0)];
    const tunnel = { ...road, tags: { ...road.tags, tunnel: 'yes' } };
    expect(props({ ...empty, lines: [tunnel], points }).trees).toEqual(props({ ...empty, points }).trees);

    const { east } = tileBounds(TILE);
    const line = { points: [at(0, -30), at(0, 30)].map(([, n]): [number, number] => [east + lonMetre * 0.4, n]), tags: { highway: 'footway' } };
    const trees = [spruce(0, 0), spruce(0, 0)];
    trees[0].at[0] = east - lonMetre * 0.3;
    trees[1].at[0] = east - lonMetre * 15;
    const kept = instances(props({ ...empty, lines: [line], points: trees }).trees);
    expect(kept).toHaveLength(1);
    expect(kept[0][0]).toBeLessThan((east - center.lon) / lonMetre - 14);
  });

  it('clears paved junction corners outside the individual road strips', () => {
    const grid = 64;
    const lattice = tileLattice(TILE, grid);
    const data = { ...empty, lines: [road], points: [spruce(0, 20)] };
    expect(props(data).trees).toHaveLength(TREE_STRIDE);
    const shape = {
      source: road, kind: 'carriageway' as const, prio: 0, outline: [], junction: {},
      tris: new Float64Array([at(-15, 14), at(15, 14), at(0, 28)].flatMap(lattice)),
    };
    expect(buildProps({ tile: TILE, detail: 'full', data, sampleHeight: flat, roadCover: { grid, shapes: [shape] } }).trees).toHaveLength(0);
  });
});

describe('buildProps lights (Q7)', () => {
  it('emits edge, centerline and threshold lights along a runway', () => {
    const data: OsmTileData = { ...empty, lines: [{ points: runwayLine(), tags: { aeroway: 'runway' } }] };
    const p = props(data);
    expect(p.lights.length).toBeGreaterThan(0);
    expect(p.lights.length % 4).toBe(0);
    const indices = new Set<number>();
    for (let i = 0; i < p.lights.length / 4; i++) {
      const index = p.lights[i * 4 + 3];
      const inset = index === rampIndex(RAMP.EMISSIVE, 10) || index === rampIndex(RAMP.HUD_GREEN, 13);
      expect(p.lights[i * 4 + 1]).toBeCloseTo(inset ? 100.06 : 100.5, 3);
      indices.add(index);
    }
    expect(indices.has(rampIndex(RAMP.EMISSIVE, 13))).toBe(true); // edge
    expect(indices.has(rampIndex(RAMP.EMISSIVE, 10))).toBe(true); // centerline
    expect(indices.has(rampIndex(RAMP.HUD_GREEN, 13))).toBe(true); // threshold
    // edge lights straddle the centerline in z (east-west runway at constant lat)
    let minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < p.lights.length / 4; i++) {
      if (p.lights[i * 4 + 3] !== rampIndex(RAMP.EMISSIVE, 13)) continue;
      minZ = Math.min(minZ, p.lights[i * 4 + 2]);
      maxZ = Math.max(maxZ, p.lights[i * 4 + 2]);
    }
    expect(maxZ - minZ).toBeGreaterThan(40); // default 45 m runway width
  });

  it('emits blue taxiway edge lights only', () => {
    const data: OsmTileData = { ...empty, lines: [{ points: runwayLine(), tags: { aeroway: 'taxiway', width: '20' } }] };
    const p = props(data);
    expect(p.lights.length).toBeGreaterThan(0);
    for (let i = 0; i < p.lights.length / 4; i++) {
      expect(p.lights[i * 4 + 3]).toBe(LIGHT.TAXI_BLUE);
    }
  });

  it('keeps raised taxiway lights outside intersecting pavement and aprons', () => {
    const center = tileCenter(TILE);
    const at = (x: number, z: number): [number, number] => {
      const { lon, lat } = enuToLatLon(center, x, -z, 0);
      return [lon, lat];
    };
    const tags = { aeroway: 'taxiway', width: '20' };
    const data = {
      ...empty,
      lines: [{ tags, points: [at(-120, 0), at(120, 0)] }, { tags, points: [at(0, -120), at(0, 120)] }],
      areas: [{ tags: { aeroway: 'apron' }, rings: [[at(100, -25), at(145, -25), at(145, 25), at(100, 25), at(100, -25)]] }],
    };
    const grid = 64, cover = buildGroundCover(TILE, grid, data);
    const { lights } = buildProps({ tile: TILE, detail: 'full', data, sampleHeight: flat, roadCover: { ...cover, grid } });
    expect(lights.length / 4).toBe(8);
    expect(lights.filter((index, i) => i % 4 === 3 && index === AIRFIELD_LIGHT_TAXI_INSET)).toHaveLength(2);
    const lattice = tileLattice(TILE, grid);
    for (let i = 0; i < lights.length; i += 4) {
      const pavement = cover.shapes[cover.locate(...lattice(at(lights[i], lights[i + 2])))];
      if (lights[i + 3] === AIRFIELD_LIGHT_TAXI_INSET) {
        expect(pavement?.source.tags.aeroway).toBe('apron');
        expect(lights[i + 1]).toBeCloseTo(100.06, 3);
      } else {
        expect(pavement).toBeUndefined();
      }
    }
  });

  it('ignores non-aeroway lines', () => {
    const data: OsmTileData = { ...empty, lines: [{ points: runwayLine(), tags: { highway: 'primary' } }] };
    expect(props(data).lights.length).toBe(0);
  });
});

describe('orchards (landuse=orchard)', () => {
  const center = tileCenter(TILE);
  const M = 111320;
  const cos = Math.cos((center.lat * Math.PI) / 180);
  /** a w × h m rectangle about (dx, dy) m from the tile centre, its long side turned by `turn` radians */
  function plot(w: number, h: number, turn = 0, dx = 0, dy = 0): [number, number][] {
    const c = Math.cos(turn), s = Math.sin(turn);
    const pts = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2], [-w / 2, -h / 2]];
    return pts.map(([x, y]) => [center.lon + (dx + x * c - y * s) / (M * cos), center.lat + (dy + x * s + y * c) / M]);
  }
  const orchard = (ring: [number, number][], tags: Record<string, string> = {}): OsmTileData => ({
    ...empty, areas: [{ rings: [ring], tags: { landuse: 'orchard', ...tags } }],
  });
  /** every tree: [x, z, height, type] */
  function trees(t: Float32Array): [number, number, number, number][] {
    const out: [number, number, number, number][] = [];
    for (let i = 0; i < t.length; i += TREE_STRIDE) out.push([t[i], t[i + 2], t[i + 3], t[i + 5]]);
    return out;
  }

  it('plants low broadleaves in rows at the orchard spacing', () => {
    const all = trees(props(orchard(plot(120, 60))).trees);
    const expected = (120 * 60) / (ORCHARD.ROW_M * ORCHARD.TREE_M);
    expect(all.length).toBeGreaterThan(expected * 0.8);
    expect(all.length).toBeLessThan(expected * 1.2);
    for (const [, , h, type] of all) {
      expect(type).toBe(TREE.BROADLEAF);
      expect(h).toBeGreaterThanOrEqual(ORCHARD.HEIGHT_M[0]);
      expect(h).toBeLessThanOrEqual(ORCHARD.HEIGHT_M[1]);
    }
  });

  it('lines the rows up with the long side of the plot', () => {
    for (const turn of [0, 0.5, 1.2]) {
      const all = trees(props(orchard(plot(150, 60, turn))).trees);
      // across the rows (the short side) the trees fall into bands ROW_M apart, jitter aside
      const across = all.map(([x, z]) => -x * Math.sin(turn) - z * Math.cos(turn));
      const phase = across.map((v) => ((v % ORCHARD.ROW_M) + ORCHARD.ROW_M) % ORCHARD.ROW_M);
      const ref = phase[0];
      for (const p of phase) {
        const d = Math.min(Math.abs(p - ref), ORCHARD.ROW_M - Math.abs(p - ref));
        // + a few cm: the orchard's flat frame and the tile's ENU differ that much over 150 m
        expect(d).toBeLessThanOrEqual(2 * ORCHARD.JITTER_M + 0.05);
      }
    }
  });

  it('keeps the same trees on both sides of a tile border', () => {
    const b = tileBounds(TILE);
    const next: Tile = { ...TILE, x: TILE.x + 1 };
    // a plot across the east border
    const dx = (b.east - center.lon) * M * cos;
    const data = orchard(plot(200, 80, 0.3, dx, 0));
    const here = props(data).trees;
    const there = buildProps({ tile: next, detail: 'full', data, sampleHeight: flat }).trees;
    expect(here.length).toBeGreaterThan(0);
    expect(there.length).toBeGreaterThan(0);
    const whole = (200 * 80) / (ORCHARD.ROW_M * ORCHARD.TREE_M);
    expect(here.length / TREE_STRIDE + there.length / TREE_STRIDE).toBeGreaterThan(whole * 0.8);
    expect(here.length / TREE_STRIDE + there.length / TREE_STRIDE).toBeLessThan(whole * 1.2);
  });

  it('thins a huge orchard instead of planting without end', () => {
    expect(props(orchard(plot(900, 900))).trees.length / TREE_STRIDE).toBeLessThanOrEqual(ORCHARD.MAX_TREES);
  });

  it('palms for trees=palm_trees, trellises instead of trees on vineyards', () => {
    for (const [, , , type] of trees(props(orchard(plot(60, 40), { trees: 'palm_trees' })).trees)) expect(type).toBe(TREE.PALM);
    const vineyard: OsmTileData = { ...empty, areas: [{ rings: [plot(60, 40)], tags: { landuse: 'vineyard' } }] };
    const planted = props(vineyard);
    expect(planted.trees).toHaveLength(0);
    expect(planted.vines.length).toBeGreaterThan(0);
    expect(props(vineyard, 'large').vines).toHaveLength(0);
  });
});

describe('single trees and tree rows', () => {
  const center = tileCenter(TILE);
  const M = 111320, cos = Math.cos((center.lat * Math.PI) / 180);
  const at = (x: number, y: number): [number, number] => [center.lon + x / (M * cos), center.lat + y / M];
  const trees = (t: Float32Array) => {
    const out: { x: number; z: number; h: number; type: number }[] = [];
    for (let i = 0; i < t.length; i += TREE_STRIDE) out.push({ x: t[i], z: t[i + 2], h: t[i + 3], type: t[i + 5] });
    return out;
  };

  it('a tree at its point, of its tagged height, its type by its genus', () => {
    const t = trees(props({ ...empty, points: [{ at: at(10, 20), tags: { natural: 'tree', genus: 'Phoenix', height: '9' } }] }).trees);
    expect(t).toHaveLength(1);
    expect(t[0].type).toBe(TREE.PALM);
    expect(t[0].h).toBe(9);
    expect(t[0].x).toBeCloseTo(10, 0);
    expect(t[0].z).toBeCloseTo(-20, 0);
    expect(loneTreeType({ species: 'Cupressus sempervirens' }, [1, 0, 0, 0, 0], 0.5)).toBe(TREE.CYPRESS);
    expect(loneTreeType({ species: 'Pinus brutia' }, [1, 0, 0, 0, 0], 0.5)).toBe(TREE.PINE);
    // no genus: by the weights
    expect(loneTreeType({}, [0, 1, 0, 0, 0], 0.5)).toBe(TREE.BROADLEAF);
  });

  it('a row: a tree every ROW_SPACING_M along it, round its bend, the same tree each time', () => {
    const row = { ...empty, lines: [{ points: [at(0, 0), at(40, 0), at(40, 22)], tags: { natural: 'tree_row' } }] };
    const t = trees(props(row).trees);
    // 62 m: trees at 0, 8 … 56
    expect(t).toHaveLength(Math.floor(62 / LONE_TREE.ROW_SPACING_M) + 1);
    const again = trees(props(row).trees);
    expect(again).toEqual(t);
  });

  it('a tree is drawn by the tile it stands in only', () => {
    const b = tileBounds(TILE);
    const outside = { ...empty, points: [{ at: [b.east + 0.001, center.lat] as [number, number], tags: { natural: 'tree' } }] };
    expect(props(outside).trees.length).toBe(0);
  });

  it('places each Christmas tree once at its mapped height or the default, including at sea level', () => {
    const tags = { 'xmas:feature': 'tree' };
    const { east } = tileBounds(TILE);
    const data: OsmTileData = { ...empty, points: [
      { at: at(0, 0), tags: { ...tags, natural: 'tree', height: '60 ft' } },
      { at: at(10, 20), tags },
      { at: [east, center.lat], tags },
    ] };
    const placed = props(data, 'full', () => 0);
    expect(placed.trees).toHaveLength(0);
    expect(placed.christmasTrees).toHaveLength(2 * TREE_STRIDE);
    expect(placed.christmasTrees[1]).toBe(0);
    expect(trees(placed.christmasTrees)).toMatchObject([
      { type: INSTANCE.CHRISTMAS_TREE, h: expect.closeTo(18.288) },
      { type: INSTANCE.CHRISTMAS_TREE, h: 18 },
    ]);
    expect(props(data, 'large').christmasTrees).toHaveLength(0);
  });
});

describe('yachts in a marina', () => {
  const center = tileCenter(TILE);
  const M = 111320;
  const cos = Math.cos((center.lat * Math.PI) / 180);
  const at = (x: number, y: number): [number, number] => [center.lon + x / (M * cos), center.lat + y / M];
  // a pontoon 100 m long running east, over the sea
  const pontoon = { points: [at(-50, 0), at(50, 0)], tags: { man_made: 'pier', width: '3' } };
  const marina = { at: at(0, 80), tags: { leisure: 'marina' } };
  const sea = () => -4;
  const yachts = (data: OsmTileData, sample = sea) => buildProps({ tile: TILE, detail: 'full', data, sampleHeight: sample }).yachts;

  it('moors yachts on both sides of a marina pontoon, stern to it, bow out, on the water', () => {
    const y = yachts({ ...empty, lines: [pontoon], points: [marina] });
    const n = y.length / TREE_STRIDE;
    const slots = 2 * Math.floor(100 / MARINA.SLOT_M);
    expect(n).toBeGreaterThan(slots * MARINA.OCCUPANCY * 0.6);
    expect(n).toBeLessThanOrEqual(slots);
    let north = 0, south = 0;
    for (let i = 0; i < y.length; i += TREE_STRIDE) {
      const [x, h, z, len, , type, , yaw] = [y[i], y[i + 1], y[i + 2], y[i + 3], y[i + 4], y[i + 5], y[i + 6], y[i + 7]];
      expect([INSTANCE.SAILBOAT, INSTANCE.MOTORBOAT]).toContain(type);
      expect(h).toBe(0);
      expect(len).toBeGreaterThanOrEqual(MARINA.LENGTH_M[0]);
      expect(len).toBeLessThanOrEqual(MARINA.LENGTH_M[1]);
      expect(Math.abs(x)).toBeLessThan(50);
      // the stern on the pontoon's edge, the bow straight out (north: −z, south: +z)
      expect(Math.abs(Math.abs(z) - (1.5 + MARINA.GAP_M))).toBeLessThan(0.5);
      expect(Math.abs(Math.cos(yaw))).toBeLessThan(1e-6);
      expect(Math.sign(Math.sin(yaw))).toBe(Math.sign(z));
      if (z < 0) north++; else south++;
    }
    expect(north).toBeGreaterThan(0);
    expect(south).toBeGreaterThan(0);
    // sailing yachts first, then motor yachts: the instances stay sorted by type
    const types = [];
    for (let i = 5; i < y.length; i += TREE_STRIDE) types.push(y[i]);
    expect(types).toEqual([...types].sort((a, b) => a - b));
  });

  it('none without a marina near, none on land, none at a wide quay', () => {
    expect(yachts({ ...empty, lines: [pontoon] }).length).toBe(0);
    expect(yachts({ ...empty, lines: [pontoon], points: [{ ...marina, at: at(0, 900) }] }).length).toBe(0);
    expect(yachts({ ...empty, lines: [pontoon], points: [marina] }, () => 2).length).toBe(0);
    expect(yachts({ ...empty, lines: [{ ...pontoon, tags: { man_made: 'pier', width: '20' } }], points: [marina] }).length).toBe(0);
  });

  it('a marina mapped as an area holds its pontoons', () => {
    const ring = [at(-80, -60), at(80, -60), at(80, 60), at(-80, 60), at(-80, -60)];
    const y = yachts({ ...empty, lines: [pontoon], areas: [{ rings: [ring], tags: { leisure: 'marina' } }] });
    expect(y.length).toBeGreaterThan(0);
  });

  it('the yacht shapes: hull at the waterline, a sailing yacht taller than a motor yacht', () => {
    const top = (t: number) => {
      const { first, count } = TREE_MESHES[t];
      let lo = Infinity, hi = -Infinity;
      for (let i = first; i < first + count; i++) {
        lo = Math.min(lo, TREE_GEOMETRY[i * TREE_VERTEX_FLOATS + 1]);
        hi = Math.max(hi, TREE_GEOMETRY[i * TREE_VERTEX_FLOATS + 1]);
      }
      return [lo, hi];
    };
    expect(top(INSTANCE.SAILBOAT)[0]).toBe(0);
    expect(top(INSTANCE.MOTORBOAT)[0]).toBe(0);
    expect(top(INSTANCE.SAILBOAT)[1]).toBeGreaterThan(1);
    expect(top(INSTANCE.MOTORBOAT)[1]).toBeLessThan(0.4);
  });
});
