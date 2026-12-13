import { describe, expect, it } from 'vitest';
import { colourOf } from '../src/engine/palette';
import { POINT_BARRIERS } from '../src/world/barrier-tags';
import { clipTileData } from '../src/world/clip';
import { enuToLatLon, tileBounds, tileCenter } from '../src/world/geodesy';
import { filterOsmApi } from '../src/world/osm-api';
import { pmtilesToOverpass } from '../src/world/osm-pmtiles';
import type { LonLat, OsmLine } from '../src/world/osm-types';
import { parseOverpass } from '../src/world/overpass';
import { buildRoadBarriers } from '../src/world/road-barriers';
import { buildWalls } from '../src/world/wall-mesher';
import { layer, mvt, square } from './mvt-encoder';

const tile = { z: 14, x: 9517, y: 6398 };
const center = tileCenter(tile);
const at = (x: number, z: number): LonLat => {
  const p = enuToLatLon(center, x, -z, 0);
  return [p.lon, p.lat];
};
const flat = () => 20;
const vehicleWay = (tags: Record<string, string> = {}): OsmLine => ({ points: [at(-12, 0), at(12, 0)], tags: { highway: 'service', ...tags } });
const coord = (vertices: Float32Array, offset: number) => Array.from(vertices).filter((_, i) => i % 6 === offset);

describe('road barriers', () => {
  it.each(POINT_BARRIERS)('renders solid geometry for %s', (barrier) => {
    const mesh = buildRoadBarriers(tile, { points: [{ at: at(0, 0), tags: { barrier } }], areas: [], lines: [] }, flat);
    expect(mesh.vertices.length).toBeGreaterThan(0);
    expect(mesh.vertices.length).toBe(mesh.ramps.length * 6);
    expect(mesh.vertices.every(Number.isFinite)).toBe(true);
    expect(Math.max(...coord(mesh.vertices, 1))).toBeGreaterThan(20);
  });

  it('sets the boom across the road and raises its posts to the bridge deck', () => {
    const points = [{ at: at(0, 0), tags: { barrier: 'lift_gate', width: '5', height: '1.2' } }];
    const mesh = buildRoadBarriers(tile, { points, areas: [], lines: [vehicleWay({ bridge: 'yes' })] }, flat, (_x, _z, layer) => layer === 1 ? 30 : undefined);
    expect(Math.min(...coord(mesh.vertices, 1))).toBeCloseTo(29.88, 3);
    expect(Math.max(...coord(mesh.vertices, 1))).toBeCloseTo(31.2, 3);
    expect(Math.max(...coord(mesh.vertices, 0).map(Math.abs))).toBeLessThan(0.2);
    expect(Math.max(...coord(mesh.vertices, 2).map(Math.abs))).toBeCloseTo(2.62, 2);
    expect(mesh.ramps).toContain(colourOf([190, 52, 43]));
    expect(mesh.ramps).toContain(colourOf([233, 230, 216]));
  });

  it('places a wicket within a fence opening and shows its leaf open when tagged', () => {
    const fence = { points: [at(-8, 0), at(0, 0), at(8, 0)], tags: { barrier: 'fence' } };
    const tags = { barrier: 'wicket_gate', width: '1.4', height: '1.6', open: 'yes' };
    const points = [{ at: at(0, 0), tags }];
    const wall = buildWalls(tile, [fence], flat, undefined, undefined, points);
    expect(coord(wall.vertices, 0).every((x) => Math.abs(x) >= 0.699)).toBe(true);
    const gate = buildRoadBarriers(tile, { points, lines: [fence], areas: [] }, flat);
    expect(Math.max(...coord(gate.vertices, 1))).toBeCloseTo(21.6, 3);
    expect(Math.max(...coord(gate.vertices, 2).map(Math.abs))).toBeGreaterThan(1.1);
    const closed = buildRoadBarriers(tile, { points: [{ at: at(0, 0), tags: { ...tags, open: 'no' } }], lines: [fence], areas: [] }, flat);
    expect(Math.max(...coord(closed.vertices, 2).map(Math.abs))).toBeLessThan(0.12);
  });

  it('uses the exact span of a mapped wicket way without duplicating its routing node', () => {
    const tags = { barrier: 'wicket_gate' };
    const lines = [{ points: [at(-0.9, 0), at(0.9, 0)], tags }];
    const withNode = buildRoadBarriers(tile, { points: [{ at: at(0, 0), tags }], lines, areas: [] }, flat);
    const wayOnly = buildRoadBarriers(tile, { points: [], lines, areas: [] }, flat);
    expect(withNode.vertices).toEqual(wayOnly.vertices);
    expect(Math.max(...coord(wayOnly.vertices, 0))).toBeCloseTo(0.9, 3);
  });

  it('keeps the mapped orientation of a gate way and does not add a second gate at its routing node', () => {
    const tags = { barrier: 'swing_gate', height: '1.4' };
    const lines = [{ points: [at(-3, 0), at(0, 0), at(3, 0)], tags }, vehicleWay()];
    const mesh = buildRoadBarriers(tile, { points: [{ at: at(0, 0), tags }], areas: [], lines }, flat);
    const withoutNode = buildRoadBarriers(tile, { points: [], areas: [], lines }, flat);
    expect(mesh.vertices).toEqual(withoutNode.vertices);
    expect(Math.max(...coord(mesh.vertices, 0))).toBeGreaterThan(3);
    expect(Math.max(...coord(mesh.vertices, 2).map(Math.abs))).toBeLessThan(0.1);
  });

  it('keeps a mapped bollard in a row without doubling it or drawing the row twice at the tile boundary', () => {
    const tags = { barrier: 'bollard' };
    const lines = [{ points: [at(-3, 0), at(3, 0)], tags }];
    const points = [{ at: at(0, 0), tags: { ...tags, height: '1.3', diameter: '0.25' } }];
    const row = buildRoadBarriers(tile, { points, lines, areas: [] }, flat);
    const post = buildRoadBarriers(tile, { points, lines: [], areas: [] }, flat);
    expect(row.ramps.length).toBe(5 * post.ramps.length);
    expect(Math.max(...coord(row.vertices, 1))).toBeCloseTo(21.3, 3);

    const b = tileBounds(tile);
    const edge = [{ at: [b.east, center.lat] as LonLat, tags }];
    expect(buildRoadBarriers(tile, { points: edge, lines: [], areas: [] }, flat).vertices).toHaveLength(0);
    expect(buildRoadBarriers({ ...tile, x: tile.x + 1 }, { points: edge, lines: [], areas: [] }, flat).ramps).toHaveLength(post.ramps.length);
  });

  it('generates joined rail and concrete profiles and their distant lines', () => {
    const lines: OsmLine[] = [
      { points: [at(-6, -3), at(0, -3), at(5, -1)], tags: { barrier: 'guard_rail' } },
      { points: [at(-4, 3), at(5, 3)], tags: { barrier: 'jersey_barrier', height: '1.4' } },
    ];
    const mesh = buildRoadBarriers(tile, { points: [], lines, areas: [] }, flat);
    expect(Math.max(...coord(mesh.vertices, 1))).toBeCloseTo(21.4, 4);
    expect(mesh.lines.length).toBeGreaterThanOrEqual(7 * 8);
    expect(mesh.vertices.every(Number.isFinite)).toBe(true);
  });

  it('retains nodes and ways from the OSM API and skips underground barriers', () => {
    const data = parseOverpass(filterOsmApi({ elements: [
      { type: 'node', id: 1, lon: at(-2, 0)[0], lat: center.lat, tags: { barrier: 'block', location: 'underground' } },
      { type: 'node', id: 2, lon: at(2, 0)[0], lat: center.lat },
      { type: 'way', id: 1, nodes: [1, 2], tags: { barrier: 'chain', tunnel: 'yes' } },
    ] }, 'full'));
    expect(data.points[0].tags.barrier).toBe('block');
    expect(data.lines[0].tags.barrier).toBe('chain');
    expect(buildRoadBarriers(tile, data, flat).vertices).toHaveLength(0);
  });

  it('renders PMTiles point, linear and area barriers in their native geometry', () => {
    const vectorTile = mvt(
      layer('points', [{ type: 1, props: { barrier: 'bollard' }, parts: [[[2000, 2000]]] }]),
      layer('lines', [{ type: 2, props: { barrier: 'guard_rail' }, parts: [[[2010, 2000], [2030, 2000]]] }]),
      layer('areas', [{ type: 3, props: { barrier: 'block', height: '2' }, parts: [square(2000, 2010, 5)] }]),
    );
    const data = clipTileData(parseOverpass(pmtilesToOverpass(vectorTile, tile, { aerodromes: [], runways: [] })), tile);
    expect(data.points[0].tags.barrier).toBe('bollard');
    expect(data.lines[0].tags.barrier).toBe('guard_rail');
    expect(data.areas[0].tags.barrier).toBe('block');
    const mesh = buildRoadBarriers(tile, data, flat);
    expect(Math.max(...coord(mesh.vertices, 1))).toBeCloseTo(22, 4);
    expect(mesh.lines.length).toBeGreaterThan(0);
  });

  it('orients a stile at a fence corner perpendicular to the angle median even with a nearby road', () => {
    const corner = at(0, 0);
    const fence: OsmLine = { points: [at(-10, 0), corner, at(0, 10)], tags: { barrier: 'fence', material: 'wood' } };
    const road: OsmLine = { points: [at(2, -10), at(2, 10)], tags: { highway: 'path' } };
    const mesh = buildRoadBarriers(tile, { points: [{ at: corner, tags: { barrier: 'stile', stile: 'stepover' } }], lines: [fence, road], areas: [] }, flat);
    const xs = coord(mesh.vertices, 0);
    const zs = coord(mesh.vertices, 2);
    // Corner rays are (-1, 0) and (0, 1); tangent is (1, 1)/sqrt(2), so high posts/steps spread equally in x and z, not x-only or z-only.
    let diagCount = 0;
    for (let i = 0; i < xs.length; i++) {
      if (Math.hypot(xs[i], zs[i]) > 0.35 && Math.abs(xs[i] - zs[i]) < 0.25) diagCount++;
    }
    expect(diagCount).toBeGreaterThan(10);
  });

  it('gives identical corner orientation when two separate fence ways meet with opposing directions', () => {
    const corner = at(0, 0);
    const pt = { at: corner, tags: { barrier: 'stile', stile: 'stepover' } };
    const continuous = buildRoadBarriers(tile, { points: [pt], lines: [{ points: [at(-10, 0), corner, at(0, 10)], tags: { barrier: 'fence' } }], areas: [] }, flat);
    const reversed = buildRoadBarriers(tile, {
      points: [pt],
      lines: [
        { points: [at(-10, 0), corner], tags: { barrier: 'fence' } },
        { points: [at(0, 10), corner], tags: { barrier: 'fence' } },
      ],
      areas: [],
    }, flat);
    expect(reversed.vertices).toEqual(continuous.vertices);
  });

  it('keeps an unshared roadside barrier 0.6 m from a parallel fence oriented across its road', () => {
    const fence: OsmLine = { points: [at(-12, 0.6), at(12, 0.6)], tags: { barrier: 'fence' } };
    const road: OsmLine = { points: [at(-12, 0), at(12, 0)], tags: { highway: 'cycleway' } };
    const mesh = buildRoadBarriers(tile, {
      points: [{ at: at(0, 0), tags: { barrier: 'cycle_barrier' } }],
      lines: [fence, road],
      areas: [],
    }, flat);
    // Road runs east-west, so cycle_barrier spans across the road along z, not along the parallel fence in x.
    expect(Math.max(...coord(mesh.vertices, 2).map(Math.abs))).toBeGreaterThan(0.8);
    expect(Math.max(...coord(mesh.vertices, 0).map(Math.abs))).toBeLessThan(0.2);
  });

  it('grounds lower stile step supports down to sloped terrain instead of floating', () => {
    const slope = (_lon: number, lat: number) => {
      const north = (lat - center.lat) * 111320;
      return 20 + north * 0.6;
    };
    const stile = { at: at(0, 0), tags: { barrier: 'stile', stile: 'stepover', material: 'wood' } };
    const mesh = buildRoadBarriers(tile, { points: [stile], lines: [], areas: [] }, slope);
    // Stile spans z from -0.675 to +0.675; offset step supports reach down into the ground below 20 m on the downhill side (+z).
    const minY = Math.min(...coord(mesh.vertices, 1));
    const zs = coord(mesh.vertices, 2);
    const downhillLow = zs.some((z, i) => z > 0.25 && coord(mesh.vertices, 1)[i] < 19.75);
    expect(minY).toBeLessThan(19.75);
    expect(downhillLow).toBe(true);
  });
});
