import { describe, expect, it } from 'vitest';
import { enuToLatLon, tileBounds, tileCenter, type Tile } from '../src/world/geodesy';
import type { PackedMesh } from '../src/world/mesh-buffers';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { pmtilesToOverpass } from '../src/world/osm-pmtiles';
import type { LonLat, OsmTileData } from '../src/world/osm-types';
import { osmFilter, parseOverpass } from '../src/world/overpass';
import { buildRailSites } from '../src/world/rail-sites';
import { layer, mvt, square } from './mvt-encoder';

const tile: Tile = { z: 14, x: 8710, y: 5744 };
const centre = tileCenter(tile);
const p = (x: number, z: number): LonLat => {
  const { lon, lat } = enuToLatLon(centre, x, -z, 0);
  return [lon, lat];
};
const ring = (x0: number, z0: number, x1: number, z1: number) =>
  [p(x0, z0), p(x1, z0), p(x1, z1), p(x0, z1), p(x0, z0)];
const track = (z = 0, tags: Record<string, string> = {}) => ({
  points: [p(-100, z), p(100, z)], tags: { railway: 'rail', ...tags },
});
const data = (items: Partial<OsmTileData>): OsmTileData => ({ areas: [], points: [], lines: [], buildings: [], ...items });
const build = (items: Partial<OsmTileData>, at = tile) => buildRailSites(at, data(items), () => 100, () => 100)!;
const maxY = (mesh: PackedMesh): number => Math.max(...mesh.vertices.filter((_, i) => i % 6 === 1));
const aboveGround = (mesh: PackedMesh): number => mesh.vertices.filter((y, i) => i % 6 === 1 && y > 100.2).length;

describe('railway site data', () => {
  it('decodes rail site points, platforms as lines or polygons, and crossing equipment tags from the archive', () => {
    const marker = { railway: 'level_crossing', 'crossing:barrier': 'double_half', 'crossing:light': 'yes' };
    const platform = { public_transport: 'platform', train: 'yes', 'platform:height': '0.76' };
    const tileData = mvt(
      layer('points', [
        { type: 1, props: marker, parts: [[[100, 100]]] },
        { type: 1, props: { railway: 'halt' }, parts: [[[300, 500]]] },
      ]),
      layer('lines', [{ type: 2, props: platform, parts: [[[200, 200], [240, 340]]] }]),
      layer('areas', [{ type: 3, props: { railway: 'platform' }, parts: [square(325, 270, 60)] }]),
    );
    const parsed = parseOverpass(pmtilesToOverpass(tileData, tile, { aerodromes: [], runways: [] }));
    expect(parsed.points.map(({ tags }) => tags)).toEqual([marker, { railway: 'halt' }]);
    expect(parsed.lines.map(({ tags }) => tags)).toEqual([platform]);
    expect(parsed.areas).toHaveLength(1);
    expect(osmFilter('full')).toContain('level_crossing');
    expect(osmFilter('full')).toContain('relation["railway"~"^(platform|station|halt)$"]["type"="multipolygon"]');
  });
});

describe('railway station and platform meshes', () => {
  it('renders mapped platform slabs with holes, width, and boarding height', () => {
    const outline = ring(-40, 2, 40, 8), hole = ring(-4, 4, 4, 6);
    const platform = { tags: { railway: 'platform', 'platform:height': '0.76' }, rings: [outline, hole] };
    const side = { tags: { railway: 'platform', 'platform:height': '0.30', width: '3' }, points: [p(-25, -5), p(25, -5)] };
    const mesh = build({ lines: [track(), track(10), side], areas: [platform] }).platforms;
    expect(maxY(mesh)).toBeCloseTo(100.778, 3);
    expect(mesh.ramps.length).toBeGreaterThan(100);
    // Check the summed plan area of the island deck, excluding the warning stripes above it.
    let area = 0;
    for (let i = 0; i + 17 < mesh.vertices.length; i += 18) {
      const [a, b, c] = [i, i + 6, i + 12].map((offset) => mesh.vertices.subarray(offset, offset + 6));
      if (Math.abs(a[1] - 100.76) > 0.001 || a[4] < 0.99) continue;
      area += Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0])) / 2;
    }
    expect(area).toBeCloseTo(464, 1);
  });

  it('clips a point platform across adjacent tiles and samples its boarding height from the track', () => {
    const { east } = tileBounds(tile);
    const other = { ...tile, x: tile.x + 1 };
    const lines = [{ tags: { railway: 'rail' }, points: [[east - 0.0004, centre.lat], [east + 0.0004, centre.lat]] as LonLat[] }];
    const points = [{ at: [east, centre.lat + 0.00003] as LonLat, tags: { railway: 'platform' } }];
    for (const t of [tile, other]) {
      const { platforms } = buildRailSites(t, data({ lines, points }), () => 100, () => 101)!;
      expect(maxY(platforms)).toBeCloseTo(101.568, 2);
    }
  });

  it('builds a house for a station point and a smaller shelter for a halt, and reuses mapped station footprints', () => {
    const lines = [track()];
    const station = { at: p(0, 12), tags: { railway: 'station' } };
    const halt = { at: p(0, 12), tags: { railway: 'halt' } };
    expect(maxY(build({ lines, points: [station] }).stations)).toBeCloseTo(104.98, 2);
    expect(maxY(build({ lines, points: [halt] }).stations)).toBeCloseTo(102.44, 2);
    expect(build({ lines, points: [station], buildings: [{ rings: [ring(-9, 9, 9, 15)], tags: { building: 'train_station' } }] }).stations.ramps).toHaveLength(0);
    expect(build({ lines, points: [{ ...station, tags: { railway: 'station', station: 'subway' } }] }).stations.ramps).toHaveLength(0);
  });
});

describe('level crossings', () => {
  const road = { tags: { highway: 'residential' }, points: [p(0, -80), p(0, 80)] };
  const marker = (tags: Record<string, string> = {}, z = 0) => ({ at: p(0, z), tags: { railway: 'level_crossing', ...tags } });
  it('draws passive, light-only, half-width, full-width, four-quadrant and swing gates', () => {
    const draw = (tags: Record<string, string>) => build({ lines: [track(), road], points: [marker(tags)] }).crossings;
    const passive = draw({});
    const lights = draw({ 'crossing:light': 'yes', 'crossing:barrier': 'no' });
    const half = draw({ 'crossing:light': 'yes', 'crossing:barrier': 'half' });
    const full = draw({ 'crossing:light': 'yes', 'crossing:barrier': 'full' });
    const both = draw({ 'crossing:light': 'yes', 'crossing:barrier': 'double_half' });
    const gate = draw({ 'crossing:barrier': 'gate' });
    expect(aboveGround(passive)).toBeGreaterThan(0);
    expect(aboveGround(lights)).toBeGreaterThan(aboveGround(passive));
    expect(maxY(full)).toBeGreaterThan(maxY(half));
    expect(aboveGround(both)).toBeGreaterThan(aboveGround(half));
    expect(aboveGround(gate)).toBeGreaterThan(aboveGround(passive));
    expect(aboveGround(draw({ 'crossing:saltire': 'no' }))).toBe(0);
  });

  it('uses only two sets of approaches across parallel tracks and leaves bridges clear', () => {
    const single = build({ lines: [track(), road], points: [marker()] }).crossings;
    const multiple = build({ lines: [track(), track(5), road], points: [marker(), marker({}, 5)] }).crossings;
    expect(multiple.ramps.length).toBeGreaterThan(single.ramps.length);
    expect(aboveGround(multiple)).toBe(aboveGround(single));
    expect(build({ lines: [track(0, { bridge: 'yes' }), road], points: [marker()] }).crossings.ramps).toHaveLength(0);
  });

  it('draws a pedestrian deck from the ordinary detailed OSM mesh entry point', () => {
    const footway = { ...road, tags: { highway: 'footway' } };
    const items = data({ lines: [track(), footway], points: [marker({ railway: 'crossing' })] });
    const mesh = buildOsmMesh({ tile, data: items, sampleHeight: () => 100, detail: 'full' }).railSites!.crossings;
    expect(mesh.ramps.length).toBeGreaterThan(0);
    expect(maxY(mesh)).toBeLessThan(101.5);
  });
});
