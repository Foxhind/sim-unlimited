import { describe, expect, it } from 'vitest';
import { tileBounds, tileCenter, type Tile } from '../src/world/geodesy';
import { BARRIER_TEXTURE, CHAIN_LINK_FENCE, colourOf, FENCE_GRID, pointValue, rgbOf, WOOD_FENCE, WOOD_FLAG } from '../src/engine/palette';
import { taggedMaterialRamp, WINDOW_ATTR_FLOATS } from '../src/world/building-mesher';
import { buildWalls, WALL, wallKind } from '../src/world/wall-mesher';
import type { LonLat, OsmLine } from '../src/world/osm-types';
import { overpassQuery, parseOverpass } from '../src/world/overpass';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { ROAD_LAYER_STEP_M } from '../src/world/way-styles';
import { data, M, osmMeshOf, road, TILE as BRIDGE_TILE } from './roads-helpers';
import { pmtilesToOverpass } from '../src/world/osm-pmtiles';
import { layer, mvt } from './mvt-encoder';

const TILE: Tile = { z: 14, x: 9517, y: 6398 };
const c = tileCenter(TILE);
const KX = 111320 * Math.cos((c.lat * Math.PI) / 180), KY = 111320;
const at = (x: number, y: number): LonLat => [c.lon + x / KX, c.lat + y / KY];
const flat = () => 20;

function col(v: Float32Array, k: number): number[] {
  const out: number[] = [];
  for (let i = k; i < v.length; i += 6) out.push(v[i]);
  return out;
}

function windingAgrees(v: Float32Array): void {
  for (let t = 0; t < v.length; t += 18) {
    const a = [v[t], v[t + 1], v[t + 2]], b = [v[t + 6], v[t + 7], v[t + 8]], d = [v[t + 12], v[t + 13], v[t + 14]];
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    if (Math.hypot(n[0], n[1], n[2]) < 1e-9) continue;
    expect(n[0] * v[t + 3] + n[1] * v[t + 4] + n[2] * v[t + 5]).toBeGreaterThan(0);
  }
}

describe('wallKind', () => {
  it('recognizes walls, fences, gates and hedges and skips kerbs', () => {
    expect(wallKind({ barrier: 'wall' })).toBe('wall');
    expect(wallKind({ barrier: 'retaining_wall' })).toBe('retaining_wall');
    expect(wallKind({ barrier: 'city_wall' })).toBe('city_wall');
    expect(wallKind({ barrier: 'fence' })).toBe('fence');
    expect(wallKind({ barrier: 'gate' })).toBe('gate');
    expect(wallKind({ barrier: 'hedge' })).toBe('hedge');
    expect(wallKind({ barrier: 'kerb' })).toBeUndefined();
  });
});

describe('buildWalls', () => {
  it.each([true, false])('replaces the fence over a mapped gate width (shared vertex: %s)', (shared) => {
    const points = shared ? [at(-10, 0), at(0, 0), at(10, 0)] : [at(-10, 0), at(10, 0)];
    const tags = { barrier: 'gate', height: '2.2', width: '6', colour: '#46644f' };
    const mesh = buildWalls(TILE, [{ tags: { barrier: 'fence' }, points }], flat, undefined, undefined, [{ at: at(0, shared ? 0 : 0.25), tags }]);
    const gate = col(mesh.vertices, 0).filter((_, i) => mesh.attrs[i * WINDOW_ATTR_FLOATS + 2] < 0);
    const fence = col(mesh.vertices, 0).filter((_, i) => mesh.attrs[i * WINDOW_ATTR_FLOATS + 2] > 0);
    expect(Math.min(...gate)).toBeCloseTo(-3, 3);
    expect(Math.max(...gate)).toBeCloseTo(3, 3);
    expect(fence.every((x) => Math.abs(x) >= 2.99)).toBe(true);
    expect(Math.max(...col(mesh.vertices, 1))).toBeCloseTo(22.2, 4);
    expect(mesh.ramps).toContain(taggedMaterialRamp(tags, ['colour'], '', 0.5));
    windingAgrees(mesh.vertices);
  });

  it('a garden wall round a corner: on the ground, HEIGHT_M high, THICK_M thick, mitred (no gap at the corner)', () => {
    const l: OsmLine = { tags: { barrier: 'wall' }, points: [at(0, 0), at(20, 0), at(20, 20)] };
    const m = buildWalls(TILE, [l], flat);
    const y = col(m.vertices, 1), x = col(m.vertices, 0);
    expect(Math.min(...y)).toBeCloseTo(20 - WALL.SINK_M, 4);
    expect(Math.max(...y)).toBeCloseTo(20 + WALL.HEIGHT_M.wall, 4);
    // the outer corner reaches out half the thickness on both faces at once (the mitre)
    expect(Math.max(...x)).toBeCloseTo(20 + WALL.THICK_M.wall / 2, 1);
    windingAgrees(m.vertices);
  });

  it('a dry-stone wall lower and thicker; a tagged height wins', () => {
    const dry = buildWalls(TILE, [{ tags: { barrier: 'wall', wall: 'dry_stone' }, points: [at(0, 0), at(20, 0)] }], flat);
    expect(Math.max(...col(dry.vertices, 1))).toBeCloseTo(20 + WALL.DRY.HEIGHT_M, 4);
    const tall = buildWalls(TILE, [{ tags: { barrier: 'wall', height: '3' }, points: [at(0, 0), at(20, 0)] }], flat);
    expect(Math.max(...col(tall.vertices, 1))).toBeCloseTo(23, 4);
  });

  it('a retaining wall: from the lower ground on its right up over the higher on its left', () => {
    // the line runs east; its left is north, where the ground is 4 m higher
    const step = (_lon: number, lat: number) => (lat > c.lat ? 24 : 20);
    const m = buildWalls(TILE, [{ tags: { barrier: 'retaining_wall' }, points: [at(0, 0), at(20, 0)] }], step);
    const y = col(m.vertices, 1);
    expect(Math.min(...y)).toBeCloseTo(20 - WALL.SINK_M, 4);
    expect(Math.max(...y)).toBeCloseTo(24 + WALL.RETAIN_OVER_M, 4);
  });

  it('leaves underground walls and fences out of the surface geometry', () => {
    const points = [at(0, 0), at(20, 0)];
    const m = buildWalls(TILE, [
      { tags: { barrier: 'retaining_wall', location: 'underground', layer: '-1' }, points },
      { tags: { barrier: 'fence', tunnel: 'yes' }, points },
    ], flat);
    expect(m.vertices).toHaveLength(0);
    expect(m.lines).toHaveLength(0);
  });

  it('a town wall crenellated: merlons over its walk', () => {
    const m = buildWalls(TILE, [{ tags: { barrier: 'city_wall' }, points: [at(0, 0), at(40, 0)] }], flat);
    const y = col(m.vertices, 1);
    expect(Math.max(...y)).toBeCloseTo(20 + WALL.HEIGHT_M.city_wall + WALL.MERLON.HIGH_M, 4);
    const merlons = new Set(col(m.vertices, 0).filter((_, i) => y[i] > 20 + WALL.HEIGHT_M.city_wall + 0.5).map((x) => Math.floor(x / WALL.MERLON.EVERY_M)));
    expect(merlons.size).toBeGreaterThanOrEqual(14);
    windingAgrees(m.vertices);
  });

  it('clips a crossing barrier to each tile on its own terrain and owns a border-collinear wall once', () => {
    const b = tileBounds(TILE);
    const eastTile: Tile = { ...TILE, x: TILE.x + 1 };
    const eb = tileBounds(eastTile);
    // Clamped per-tile samplers like tinSampler: each tile only knows heights inside its own bounds.
    const trueGround = (lon: number) => 100 + (lon - b.east) * 50000;
    const tileGround = (tb: typeof b) => (lon: number) => trueGround(Math.max(tb.west, Math.min(tb.east, lon)));
    const across: OsmLine = { tags: { barrier: 'fence' }, points: [[b.east - 0.002, c.lat], [b.east + 0.003, c.lat]] };
    const here = buildWalls(TILE, [across], tileGround(b));
    const east = buildWalls(eastTile, [across], tileGround(eb));
    expect(here.ramps.length).toBeGreaterThan(0);
    expect(east.ramps.length).toBeGreaterThan(0);
    // Each tile must place the far end on its true ground (not clamped to the border ~100 m higher/lower).
    expect(Math.min(...col(here.vertices, 1))).toBeCloseTo(trueGround(b.east - 0.002) - WALL.SINK_M, 1);
    expect(Math.max(...col(east.vertices, 1))).toBeCloseTo(trueGround(b.east + 0.003) + WALL.HEIGHT_M.fence, 1);
    // Original segment length and continuous UV across the tile border, without internal end caps.
    const hereLen = here.attrs[2], eastLen = east.attrs[2];
    expect(hereLen).toBeCloseTo(eastLen, 0);
    const hereMaxU = Math.max(...Array.from({ length: here.ramps.length }, (_, i) => here.attrs[i * WINDOW_ATTR_FLOATS]));
    const eastMinU = Math.min(...Array.from({ length: east.ramps.length }, (_, i) => east.attrs[i * WINDOW_ATTR_FLOATS]));
    expect(hereMaxU).toBeCloseTo(eastMinU, 1);
    windingAgrees(here.vertices);
    windingAgrees(east.vertices);
    // A wall lying exactly on the shared border belongs to one tile only.
    const onBorder: OsmLine = { tags: { barrier: 'wall' }, points: [[b.east, c.lat - 0.0002], [b.east, c.lat + 0.0002]] };
    const borderHere = buildWalls(TILE, [onBorder], flat).ramps.length;
    const borderEast = buildWalls(eastTile, [onBorder], flat).ramps.length;
    expect(borderHere === 0).not.toBe(borderEast === 0);
  });

  it('drapes overlapping shrubs, respects tagged dimensions and leaves openings and gates clear', () => {
    const ground = (lon: number) => 20 + (lon - c.lon) * KX / 10;
    const hedge = { tags: { barrier: 'hedge', width: '2', height: '1.9' }, points: [at(-12, 0), at(0, 0), at(12, 0)] };
    const opening = { at: at(0, 0), tags: { barrier: 'entrance', width: '2' } };
    const build = (node: typeof opening) => buildWalls(TILE, [hedge], ground, undefined, undefined, [node]);
    const mesh = build(opening);
    expect(mesh.vertices).toHaveLength(0);
    expect(mesh.lines).toHaveLength(0);
    const gate = build({ ...opening, tags: { ...opening.tags, barrier: 'gate' } });
    expect(col(gate.vertices, 0).some((v, i) => Math.abs(v) < 1.01 && gate.attrs[i * WINDOW_ATTR_FLOATS + 2] < 0)).toBe(true);
    for (const { hedges } of [mesh, gate]) {
      expect(hedges.length).toBeGreaterThan(18);
      for (const { at: [lon], radius, base, height } of hedges) {
        const x = Math.abs((lon - c.lon) * KX);
        expect(x - radius).toBeGreaterThan(0.99);
        expect(x + radius).toBeLessThan(12.01);
        expect(radius).toBeGreaterThan(0.94);
        expect(radius).toBeLessThanOrEqual(1);
        expect(base).toBeCloseTo(ground(lon), 5);
        expect(height).toBeGreaterThan(1.7);
        expect(height).toBeLessThanOrEqual(1.9);
      }
    }
  });

  it('keeps a continuous row on the earth bank at a tile boundary', () => {
    const b = tileBounds(TILE);
    const hedge: OsmLine = { tags: { barrier: 'hedge', hedge: 'hedge_bank' }, points: [[b.east - 0.001, c.lat], [b.east + 0.002, c.lat + 0.0003]] };
    const west = buildWalls(TILE, [hedge], flat), east = buildWalls({ ...TILE, x: TILE.x + 1 }, [hedge], flat);
    expect(west.vertices.length).toBeGreaterThan(0);
    windingAgrees(west.vertices);
    const row = [...west.hedges, ...east.hedges];
    expect(west.hedges.at(-1)!.at[0]).toBeLessThan(b.east);
    expect(east.hedges[0].at[0]).toBeGreaterThanOrEqual(b.east);
    expect(Math.max(...col(west.vertices, 1))).toBeCloseTo(row[0].base, 4);
    expect(row[0].base).toBeGreaterThan(flat());
    const step = row[1].at[0] - row[0].at[0];
    for (let i = 1; i < row.length; i++) {
      expect(row[i].at[0] - row[i - 1].at[0]).toBeCloseTo(step, 10);
      expect(step * KX).toBeLessThan(row[i].radius + row[i - 1].radius);
    }
  });

  it('plants a short elevated hedge on its own deck and omits underground hedges', () => {
    const points = [at(0, 0), at(0.8, 0)];
    const tags = { barrier: 'hedge', layer: '1', min_height: '0.3', height: '1.5' };
    const walls = buildWalls(TILE, [{ points, tags }, { points, tags: { ...tags, tunnel: 'yes' } }], flat, undefined, () => 35);
    expect(walls.hedges).toHaveLength(1);
    expect(walls.hedges[0].base).toBeCloseTo(35.3);
    expect(walls.hedges[0].height).toBeLessThanOrEqual(1.2);
    expect(walls.hedges[0].radius).toBeLessThanOrEqual(0.4);
  });

  it('subdivides a long ground fence over undulating terrain so it does not float over a dip', () => {
    const dip = (lon: number) => {
      const x = (lon - c.lon) * KX;
      return 20 - 4 * Math.exp(-((x / 12) ** 2));
    };
    const mesh = buildWalls(TILE, [{ tags: { barrier: 'fence' }, points: [at(-40, 0), at(40, 0)] }], dip);
    // Over the 4 m dip at x = 0, the fence bottom must drop down to ~16 m instead of bridging straight at 20 m.
    expect(Math.min(...col(mesh.vertices, 1))).toBeLessThan(16.5);
    expect(mesh.lines.length / 8).toBeGreaterThan(2);
    // Every vertex still carries the full 80 m original fence segment length for picket continuity.
    for (let i = 0; i < mesh.ramps.length; i++) {
      expect(mesh.attrs[i * WINDOW_ATTR_FLOATS + 2]).toBeCloseTo(80, 0);
    }
    windingAgrees(mesh.vertices);
  });

  it('uses a fence type as a material fallback and accepts tagged heights above four metres', () => {
    const fence = (tags: Record<string, string>) => buildWalls(TILE, [{ tags: { barrier: 'fence', ...tags }, points: [at(0, 0), at(20, 0)] }], flat);
    const plain = fence({});
    expect(Math.max(...col(plain.vertices, 1))).toBeCloseTo(20 + WALL.HEIGHT_M.fence, 4);
    expect(Math.max(...col(plain.vertices, 2).map(Math.abs))).toBeCloseTo(WALL.THICK_M.fence / 2, 3);
    expect(plain.ramps[0]).toBe(colourOf(WALL.FENCE));
    expect(Math.max(...col(fence({ height: '9,9 m' }).vertices, 1))).toBeCloseTo(29.9, 4);
    expect(fence({ fence_type: 'wood' }).ramps[12] & WOOD_FLAG).toBe(WOOD_FLAG);
    expect(fence({ fence_type: 'wood' }).ramps.length).toBe(36);
    expect(plain.ramps.length).toBe(24); // T-section: 1 vertical web + 1 top-rail flange + 2 end-post faces
    expect(fence({ fence_type: 'chain_link' }).ramps.length).toBe(24);
    expect(fence({ fence_type: 'chain_link' }).ramps[12]).toBe(colourOf(WALL.COLOURS.chain_link!));
    expect(fence({ fence_type: 'chain_link' }).attrs[12 * WINDOW_ATTR_FLOATS + 4]).toBe(CHAIN_LINK_FENCE.SURFACE);
    expect(fence({ fence_type: 'wire_mesh' }).attrs[12 * WINDOW_ATTR_FLOATS + 4]).toBe(CHAIN_LINK_FENCE.SURFACE);
    expect(fence({ fence_type: 'wooden' }).attrs[12 * WINDOW_ATTR_FLOATS + 4]).toBe(WOOD_FENCE.SURFACE);
    // Solid panel fences (concrete, brick, stone, corrugated metal) omit picket cutouts and keep their barrier texture.
    const concrete = fence({ material: 'concrete' });
    expect(concrete.attrs[12 * WINDOW_ATTR_FLOATS + 2]).toBe(0);
    expect(concrete.attrs[12 * WINDOW_ATTR_FLOATS + 3]).toBe(0);
    expect(concrete.attrs[12 * WINDOW_ATTR_FLOATS + 4]).toBe(-BARRIER_TEXTURE.CONCRETE);
    const corrugated = fence({ fence_type: 'corrugated_metal' });
    expect(corrugated.attrs[12 * WINDOW_ATTR_FLOATS + 2]).toBe(0);
    expect(corrugated.attrs[12 * WINDOW_ATTR_FLOATS + 4]).toBe(-BARRIER_TEXTURE.METAL);
    // The distant line coincides with the upper rail.
    expect(plain.lines.length).toBe(8);
    expect(plain.lines[1]).toBeCloseTo(20 + WALL.HEIGHT_M.fence * FENCE_GRID.RAIL_HEIGHTS[2], 4);
    expect(plain.lines[5]).toBeCloseTo(plain.lines[1], 4);
    expect(plain.lines[3]).toBe(pointValue(colourOf(WALL.FENCE.map((v) => Math.round(v * WALL.LINE_SHADE)) as [number, number, number])));
    const stone = fence({ fence_type: 'stone' });
    expect(Math.max(...col(stone.vertices, 1))).toBeCloseTo(20 + WALL.DRY.HEIGHT_M, 4);
    expect(stone.ramps[12]).toBe(colourOf(WALL.COLOURS.dry_stone!));
  });

  it('uses a paint colour on the chosen material and carries it to the line along the cap', () => {
    const fence = (tags: Record<string, string>) => buildWalls(TILE, [{ tags: { barrier: 'fence', fence_type: 'wood', ...tags }, points: [at(0, 0), at(20, 0)] }], flat);
    const attrs = (mesh: ReturnType<typeof fence>) => mesh.attrs.slice(12 * WINDOW_ATTR_FLOATS, 13 * WINDOW_ATTR_FLOATS);
    const steel = fence({ material: 'steel' });
    expect(steel.ramps[12]).toBe(taggedMaterialRamp({}, [], 'steel', 0.5));
    expect(attrs(steel)[4]).toBe(-BARRIER_TEXTURE.METAL);
    const painted = fence({ material: 'steel', colour: 'invalid', color: '#46644f' });
    expect(rgbOf(painted.ramps[12])).toEqual([70, 100, 79]);
    expect(attrs(painted)).toEqual(attrs(steel));
    expect(painted.lines[3]).toBe(pointValue(colourOf([32, 45, 36])));
    expect(painted.ramps[0]).toBe(colourOf([70, 100, 79]));
    const paintedWood = fence({ material: ' timber ', colour: '#46644f' });
    expect(rgbOf(paintedWood.ramps[12])).toEqual([70, 100, 79]);
    expect(paintedWood.ramps[12] & WOOD_FLAG).toBe(WOOD_FLAG);
    expect(paintedWood.attrs.length).toBe(paintedWood.ramps.length * WINDOW_ATTR_FLOATS);
    const wall = buildWalls(TILE, [{ tags: { barrier: 'wall', wall: 'dry_stone', material: 'brick', colour: '#46644f' }, points: [at(0, 0), at(20, 0)] }], flat);
    expect(attrs(wall)[4]).toBe(-BARRIER_TEXTURE.BRICK);
    expect(wall.lines[1]).toBeCloseTo(20 + WALL.HEIGHT_M.wall, 4);
  });

  it('uses metal siding on the faces of a default metal wall', () => {
    const mesh = buildWalls(TILE, [{ tags: { barrier: 'wall', material: 'metal' }, points: [at(0, 0), at(10, 0)] }], flat);
    expect(mesh.attrs[4]).toBe(0);
    expect(mesh.attrs[12 * WINDOW_ATTR_FLOATS + 4]).toBe(-BARRIER_TEXTURE.METAL);
  });

  it('uses explicit heights for retaining walls and city walls', () => {
    const points = [at(0, 0), at(20, 0)];
    const step = (_lon: number, lat: number) => lat > c.lat ? 24 : 20;
    const retaining = buildWalls(TILE, [{ tags: { barrier: 'retaining_wall', height: '3 m' }, points }], step);
    expect(retaining.lines[1]).toBeCloseTo(23, 4);
    const city = buildWalls(TILE, [{ tags: { barrier: 'city_wall', height: '8 m' }, points }], flat);
    expect(Math.max(...col(city.vertices, 1))).toBeCloseTo(28, 4);
  });

  it('uses the original fence endpoints for posts across subdivisions of the raised grade', () => {
    const fence: OsmLine = { tags: { barrier: 'fence', layer: '1', height: '2' }, points: [at(0, 0), at(18, 0), at(18, 11)] };
    const mesh = buildWalls(TILE, [fence], flat, undefined, () => 30);
    const lengths = new Set<number>();
    let caps = 0;
    for (let i = 0; i < mesh.ramps.length; i++) {
      const [u, v, length, height] = mesh.attrs.subarray(i * WINDOW_ATTR_FLOATS);
      lengths.add(length);
      expect(height).toBe(-2);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThanOrEqual(length);
      expect(v).toBeCloseTo(mesh.vertices[i * 6 + 1] - 30, 4);
      const yNormal = mesh.vertices[i * 6 + 4];
      if (Math.abs(yNormal) < 0.01 && (u === 0 || u === length)) caps++;
    }
    expect([...lengths].map(Math.round)).toEqual([18, 11]);
    expect(caps).toBeGreaterThan(24);
    const pieces = mesh.lines.length / 8;
    expect(pieces).toBeGreaterThan(2);
    expect(mesh.ramps.length).toBe(12 * pieces + 24);
  });

  it('places barriers on the deck of their own layer and follows the grade between mapped vertices', () => {
    const deck = (layer: string) => road({ highway: 'primary', bridge: 'yes', layer, width: '12' }, [[29, 31], [32, 31], [35, 31]]);
    const points: [number, number][] = [[30, 31 + 7 * M], [34, 31 + 7 * M]];
    const fence = (layer: string) => road({ barrier: 'fence', layer }, points);
    const wall = road({ barrier: 'retaining_wall', layer: '2' }, points);
    const distant = road({ barrier: 'fence', layer: '2' }, [[30, 32], [34, 32]]);
    const kerb = road({ barrier: 'kerb', layer: '2' }, points);
    const terrain = () => 100;
    const lower = deck('1'), upper = deck('2');
    const { opts } = osmMeshOf(data([lower, upper, fence('1'), fence('2'), wall, distant, kerb]), terrain);
    const roads = opts.roads!;
    const bases = new Map([[lower, 107], [upper, 116]]);
    roads.net.samples.forEach((s, i) => {
      const w = roads.net.ways[s.way], base = bases.get(w.line)!;
      const length = roads.net.samples[w.first + w.count - 1].d;
      roads.z[i] = base + 4 * (1 - Math.abs(2 * s.d / length - 1));
    });
    const mesh = buildOsmMesh({ ...opts, sampleHeight: terrain });
    const barrier = (line: OsmLine) => buildWalls(BRIDGE_TILE, [line], terrain, roads, mesh.deckHeight);
    const lowerFence = barrier(fence('1')), upperFence = barrier(fence('2'));
    expect(lowerFence.lines[1]).toBeGreaterThan(109);
    expect(upperFence.lines[1] - lowerFence.lines[1]).toBeCloseTo(9 + ROAD_LAYER_STEP_M, 4);
    expect(Math.max(...col(upperFence.vertices, 1))).toBeGreaterThan(upperFence.lines[1] + 2);
    expect(barrier(wall).lines[1]).toBeCloseTo(upperFence.lines[1] + 0.15, 4);
    expect(barrier(fence('0')).lines[1]).toBeCloseTo(101.35, 4);
    expect(barrier(distant).lines[1]).toBeCloseTo(101.35, 4);
    expect(barrier(kerb).vertices).toHaveLength(0);
    expect(barrier(kerb).lines).toHaveLength(0);
  });
});

describe('fetching the walls', () => {
  it('fetches walls, fences and hedges in near tiles', () => {
    const q = overpassQuery(TILE, 'full');
    expect(q).toContain('way["barrier"~"^(wall|retaining_wall|city_wall|fence)$"];');
    expect(q).toContain('way["barrier"="hedge"];');
    expect(q).toContain('node["barrier"~"^(gate|entrance)$"]');
    expect(overpassQuery(TILE, 'large')).not.toContain('barrier');
  });

  it('a wall closed round a garden is a line, not an area', () => {
    const nodes = [[0, 0], [0, 0.001], [0.001, 0.001], [0.001, 0]].map(([lat, lon], i) => ({ type: 'node' as const, id: i + 1, lat, lon }));
    const d = parseOverpass({ elements: [...nodes, { type: 'way', id: 10, nodes: [1, 2, 3, 4, 1], tags: { barrier: 'wall' } }] });
    expect(d.lines.map((l) => l.tags.barrier)).toEqual(['wall']);
    expect(d.areas).toHaveLength(0);
  });

  it('retains the finish and height of a barrier read from PMTiles', () => {
    const tags = { barrier: 'fence', material: 'wood', colour: '#46644f', height: '7.5' };
    const tileData = mvt(layer('lines', [{ type: 2, props: tags, parts: [[[2000, 2000], [2100, 2000]]] }]));
    const osm = parseOverpass(pmtilesToOverpass(tileData, TILE, { aerodromes: [], runways: [] }));
    expect(osm.lines[0].tags).toEqual(tags);
    const mesh = buildWalls(TILE, osm.lines, flat);
    expect(Math.max(...col(mesh.vertices, 1))).toBeCloseTo(27.5, 4);
    expect(mesh.ramps[12] & WOOD_FLAG).toBe(WOOD_FLAG);
    expect(mesh.attrs.filter((_, i) => i % WINDOW_ATTR_FLOATS === 4).every((surface) => surface === WOOD_FENCE.SURFACE)).toBe(true);
  });

  it('draws the Ostankino railing only between its mapped elevations', () => {
    const tags = { barrier: 'fence', material: 'metal', min_height: '340.8', height: '344.5' };
    const tileData = mvt(layer('lines', [{ type: 2, props: tags, parts: [[[2000, 2000], [2100, 2000]]] }]));
    const osm = parseOverpass(pmtilesToOverpass(tileData, TILE, { aerodromes: [], runways: [] }));
    const mesh = buildWalls(TILE, osm.lines, flat);
    expect(Math.min(...col(mesh.vertices, 1))).toBeCloseTo(360.8, 4);
    expect(Math.max(...col(mesh.vertices, 1))).toBeCloseTo(364.5, 4);
    expect(mesh.attrs[3]).toBeCloseTo(-3.7, 4);
    expect(mesh.lines[1]).toBeCloseTo(360.8 + 3.7 * FENCE_GRID.RAIL_HEIGHTS[2], 4);
  });

  it('reads a linear gate and a separate gate node from PMTiles', () => {
    const tags = { barrier: 'gate', height: '2.5', width: '6' };
    const tileData = mvt(
      layer('lines', [{ type: 2, props: tags, parts: [[[2000, 2000], [2010, 2000]]] }]),
      layer('points', [{ type: 1, props: tags, parts: [[[2005, 2000]]] }]),
    );
    const osm = parseOverpass(pmtilesToOverpass(tileData, TILE, { aerodromes: [], runways: [] }));
    expect(osm.lines[0].tags).toEqual(tags);
    expect(osm.points[0].tags).toEqual(tags);
    const mesh = buildWalls(TILE, osm.lines, flat, undefined, undefined, osm.points);
    expect(mesh.lines).toHaveLength(8);
    expect(mesh.attrs[2]).toBeLessThan(0);
    expect(Math.max(...col(mesh.vertices, 2)) - Math.min(...col(mesh.vertices, 2))).toBeCloseTo(WALL.THICK_M.gate, 3);
    expect(Math.max(...col(mesh.vertices, 1))).toBeCloseTo(22.5, 4);
  });

  it.each([
    { barrier: 'stile', width: 0.8 },
    { barrier: 'swing_gate', width: 4 },
  ])('cuts a corner fence for $barrier and attaches both ends to its posts along the angle-median tangent', ({ barrier, width }) => {
    const corner = at(0, 0);
    const lines: OsmLine[] = [{ tags: { barrier: 'fence', material: 'wood' }, points: [at(-10, 0), corner, at(0, 10)] }];
    const mesh = buildWalls(TILE, lines, flat, undefined, undefined, [{ at: corner, tags: { barrier } }]);
    const xs = col(mesh.vertices, 0);
    const zs = col(mesh.vertices, 2);
    // Tangent at 90-deg bend ([-1,0] & [0,-1] -> z south: (-1,0) & (0,-1)) has tangent (1,-1)/sqrt(2).
    // Note at(0, 10) is +10m north -> z = -10 in ENU (x east, z south).
    const half = width / 2;
    const expectedAttach = half / Math.SQRT2;
    const attachedLeft = xs.some((x, i) => Math.abs(x + expectedAttach) < 0.08 && Math.abs(zs[i] - expectedAttach) < 0.08);
    const attachedRight = xs.some((x, i) => Math.abs(x - expectedAttach) < 0.08 && Math.abs(zs[i] + expectedAttach) < 0.08);
    expect(attachedLeft).toBe(true);
    expect(attachedRight).toBe(true);
    // No fence vertex lies inside the barrier opening around (0, 0).
    for (let i = 0; i < xs.length; i++) {
      expect(Math.hypot(xs[i], zs[i])).toBeGreaterThan(expectedAttach - 0.06);
    }
    windingAgrees(mesh.vertices);
  });

  it('cuts an interior fence or wall span for a slightly offset kissing_gate', () => {
    const tags = { barrier: 'kissing_gate', width: '1.6' };
    for (const kind of ['fence', 'wall'] as const) {
      const mesh = buildWalls(
        TILE,
        [{ tags: { barrier: kind }, points: [at(-10, 0), at(10, 0)] }],
        flat,
        undefined,
        undefined,
        [{ at: at(0, 0.25), tags }],
      );
      const xs = col(mesh.vertices, 0);
      expect(xs.some((x) => Math.abs(x + 0.8) < 0.02)).toBe(true);
      expect(xs.some((x) => Math.abs(x - 0.8) < 0.02)).toBe(true);
      expect(xs.every((x) => Math.abs(x) >= 0.79)).toBe(true);
      windingAgrees(mesh.vertices);
    }
  });

  it('does not cut a fence for an unshared bollard or a parallel-road cycle_barrier', () => {
    const fence: OsmLine = { tags: { barrier: 'fence' }, points: [at(-10, 0.5), at(10, 0.5)] };
    const road: OsmLine = { tags: { highway: 'cycleway' }, points: [at(-10, 0), at(10, 0)] };
    const plain = buildWalls(TILE, [fence, road], flat);
    const withBollardAndRoadBarrier = buildWalls(TILE, [fence, road], flat, undefined, undefined, [
      { at: at(-2, 0.2), tags: { barrier: 'bollard' } },
      { at: at(2, 0), tags: { barrier: 'cycle_barrier' } },
    ]);
    expect(withBollardAndRoadBarrier.vertices).toEqual(plain.vertices);
  });

  it('clips a fence with a barrier cutout cleanly across a tile boundary without border caps', () => {
    const b = tileBounds(TILE);
    const eastTile: Tile = { ...TILE, x: TILE.x + 1 };
    const across: OsmLine = { tags: { barrier: 'fence' }, points: [[b.east - 0.0004, c.lat], [b.east + 0.0004, c.lat]] };
    const stile = [{ at: [b.east - 0.00015, c.lat] as LonLat, tags: { barrier: 'stile' } }];
    const here = buildWalls(TILE, [across], flat, undefined, undefined, stile);
    const east = buildWalls(eastTile, [across], flat, undefined, undefined, stile);
    expect(here.ramps.length).toBeGreaterThan(0);
    expect(east.ramps.length).toBeGreaterThan(0);
    // East edge fence starts cleanly at the shared border (x = -(b.east - eastCenter.lon)*KX), no border end cap.
    const hereBorderCaps = col(here.vertices, 3).filter((nx, idx) => Math.abs(nx) > 0.99 && Math.abs(col(here.vertices, 0)[idx] - (b.east - c.lon) * KX) < 0.05);
    const eastBorderCaps = col(east.vertices, 3).filter((nx, idx) => Math.abs(nx) > 0.99 && Math.abs(col(east.vertices, 0)[idx] - (b.east - tileCenter(eastTile).lon) * KX) < 0.05);
    expect(hereBorderCaps).toHaveLength(0);
    expect(eastBorderCaps).toHaveLength(0);
    windingAgrees(here.vertices);
    windingAgrees(east.vertices);
  });
});
