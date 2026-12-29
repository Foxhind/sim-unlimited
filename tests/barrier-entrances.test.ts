import { describe, expect, it } from 'vitest';
import { cutBarrierEntrances } from '../src/world/barrier-entrances';
import { WAY_BARRIERS } from '../src/world/barrier-tags';
import { enuToLatLon, tileBounds, tileCenter, type Tile } from '../src/world/geodesy';
import type { LonLat, OsmLine, OsmPoint } from '../src/world/osm-types';
import { buildRoadBarriers } from '../src/world/road-barriers';
import { buildWalls } from '../src/world/wall-mesher';

const tile: Tile = { z: 14, x: 9517, y: 6398 };
const centre = tileCenter(tile);
const point = (x: number, z = 0): LonLat => {
  const { lon, lat } = enuToLatLon(centre, x, -z, 0);
  return [lon, lat];
};
const flat = () => 40;
const entrance = (at: LonLat, tags: OsmPoint['tags'] = {}): OsmPoint => ({ at, tags: { barrier: 'entrance', ...tags } });

function expectOpening(mesh: { vertices: Float32Array; lines: Float32Array }, half: number) {
  const x = mesh.vertices.filter((_, i) => i % 6 === 0);
  expect(x.some((n) => n < -half)).toBe(true);
  expect(x.some((n) => n > half)).toBe(true);
  expect(x.every((n) => Math.abs(n) >= half)).toBe(true);
  for (let i = 0; i < mesh.lines.length; i += 8) {
    const a = mesh.lines[i], b = mesh.lines[i + 4];
    expect((a <= -half && b <= -half) || (a >= half && b >= half)).toBe(true);
  }
}

describe('entrances in linear barriers', () => {
  it.each(['wall', 'retaining_wall', 'city_wall', 'fence', 'gate'])('cuts %s in both geometry and top lines', (barrier) => {
    const line = { points: [point(-16), point(16)], tags: { barrier } };
    const mesh = buildWalls(tile, [line], flat, undefined, undefined, [entrance(point(0, 0.2))]);
    expect(mesh.lines.length).toBeGreaterThan(0);
    expectOpening(mesh, 0.62);
  });

  it('keeps hedge foliage outside an entrance snapped to a way', () => {
    const line = { points: [point(-16), point(16)], tags: { barrier: 'hedge' } };
    const { hedges } = buildWalls(tile, [line], flat, undefined, undefined, [entrance(point(0, 0.2))]);
    const x = hedges.map(({ at }) => (at[0] - centre.lon) * 111195 * Math.cos(centre.lat * Math.PI / 180));
    expect(x.some(v => v < 0)).toBe(true);
    expect(x.some(v => v > 0)).toBe(true);
    expect(x.every((v, i) => Math.abs(v) - hedges[i].radius >= 0.62)).toBe(true);
  });

  it.each(WAY_BARRIERS)('cuts linear %s ways at a mapped node', (barrier) => {
    const line = { points: [point(-12), point(0), point(12)], tags: { barrier } };
    const mesh = buildRoadBarriers(tile, { lines: [line], areas: [], points: [entrance(point(0), { width: '4' })] }, flat);
    expectOpening(mesh, 1.86);
    if (barrier === 'guard_rail' || barrier === 'jersey_barrier') expect(mesh.lines.length).toBeGreaterThan(0);
  });

  it('extends across short segments and connected ways at the same level', () => {
    const solid = (x: number[]): OsmLine => ({ points: x.map((u) => [u, 0]), tags: { barrier: 'wall', layer: '1' } });
    const approach = solid([-8, -0.5, 0]);
    const departure = solid([0, 0.5, 8]);
    const otherLayer = { ...approach, tags: { barrier: 'wall', layer: '0' } };
    const parallel: OsmLine = { points: [[-8, 1], [8, 1]], tags: { barrier: 'fence', layer: '1' } };
    const split = cutBarrierEntrances([approach, departure, otherLayer, parallel],
      [entrance([0, 0], { width: '4', layer: '1' })], (p) => p);
    expect(split.map(({ points }) => points)).toEqual([[[-8, 0], [-2, 0]], [[2, 0], [8, 0]], otherLayer.points, parallel.points]);
  });

  it('joins the unaffected ends of a closed barrier and merges overlapping gaps', () => {
    const outline: OsmLine = { points: [[-6, -4], [6, -4], [6, 4], [-6, 4], [-6, -4]], tags: { barrier: 'fence' } };
    const gaps = [entrance([6, -0.5], { width: '2' }), entrance([6, 0.5], { width: '2' })];
    const parts = cutBarrierEntrances([outline], gaps, (p) => p);
    expect(parts).toHaveLength(1);
    expect(parts[0].points[0]).toEqual([6, 1.5]);
    expect(parts[0].points.at(-1)).toEqual([6, -1.5]);
  });

  it('leaves a continuous opening where guard-rail geometry is shared by two tiles', () => {
    const seam = tileBounds(tile).east;
    const on = (d: number): LonLat => [seam + d, centre.lat];
    const input = { lines: [{ points: [on(-0.001), on(0), on(0.001)], tags: { barrier: 'guard_rail' } }],
      points: [entrance(on(0), { width: '6' })], areas: [] };
    const east = { ...tile, x: tile.x + 1 };
    const westMesh = buildRoadBarriers(tile, input, flat), eastMesh = buildRoadBarriers(east, input, flat);
    const last = westMesh.lines.at(-4)!, next = eastMesh.lines[0];
    const westC = tileCenter(tile), eastC = tileCenter(east);
    const westEnd = enuToLatLon(westC, last, 0, 0).lon;
    const eastStart = enuToLatLon(eastC, next, 0, 0).lon;
    const scale = 111320 * Math.cos(centre.lat * Math.PI / 180);
    expect((seam - westEnd) * scale).toBeCloseTo(3, 1);
    expect((eastStart - seam) * scale).toBeCloseTo(3, 1);
  });
});
