import { describe, expect, it } from 'vitest';
import { buildBuildingMesh } from '../src/world/building-mesher';
import { enuToLatLon, tileBounds, tileCenter, type Tile } from '../src/world/geodesy';
import { filterOsmApi } from '../src/world/osm-api';
import { pmtilesToOverpass } from '../src/world/osm-pmtiles';
import type { LonLat, OsmLine, OsmPoint } from '../src/world/osm-types';
import { parseOverpass } from '../src/world/overpass';
import { buildTollBooths } from '../src/world/toll-booths';
import { layer, mvt } from './mvt-encoder';

const tile: Tile = { z: 14, x: 8800, y: 5500 };
const centre = tileCenter(tile);
const point = (x: number, z: number): LonLat => {
  const { lon, lat } = enuToLatLon(centre, x, -z, 0);
  return [lon, lat];
};
const road = (x: number, tags: Record<string, string> = {}): OsmLine => ({
  points: [point(x, 25), point(x, -25)], tags: { highway: 'service', oneway: 'yes', width: '3.35', ...tags },
});
const toll = (x: number, tags: Record<string, string> = {}): OsmPoint => ({
  at: point(x, 0), tags: { barrier: 'toll_booth', ...tags },
});
const elevations = (vertices: Float32Array) => vertices.filter((_, i) => i % 6 === 1);

describe('toll booths', () => {
  it('keeps OSM and PMTiles toll-booth nodes and wicket measurements', () => {
    const booth = { barrier: 'toll_booth', lanes: '3' }, legacy = { highway: 'toll_booth' };
    const gate = { barrier: 'wicket_gate', height: '1.6', open: 'yes' };
    const expected = [booth, legacy, gate];
    const nodes = expected.map((tags, i) => ({ type: 'node' as const, id: i + 1, lat: centre.lat, lon: point(i, 0)[0], tags }));
    expect(parseOverpass(filterOsmApi({ elements: nodes }, 'full')).points.map(({ tags }) => tags)).toEqual(expected);
    const bytes = mvt(layer('points', expected.map((props, i) => ({ type: 1, props, parts: [[[2000 + i, 2000]]] }))));
    expect(parseOverpass(pmtilesToOverpass(bytes, tile, { aerodromes: [], runways: [] })).points.map(({ tags }) => tags)).toEqual(expected);
  });

  it('uses one high canopy for adjacent mapped lanes and keeps the cabins off the travel centrelines', () => {
    const points = [toll(-2.15), toll(2.15)], lines = [road(-2.15), road(2.15)];
    const mesh = buildTollBooths(tile, { points, lines, buildings: [] }, () => 20);
    const y = elevations(mesh.vertices);
    expect(Math.max(...y)).toBeCloseTo(25.55, 3);
    let roofs = 0;
    for (let i = 0; i < mesh.vertices.length; i += 18) {
      const [x, top, , , ny] = mesh.vertices.subarray(i, i + 6);
      if (ny > 0.99 && Math.abs(top - 25.55) < 0.005) roofs++;
      if (Math.abs(top - 22.52) < 0.005) {
        expect(Math.min(Math.abs(x - 2.15), Math.abs(x + 2.15))).toBeGreaterThan(0.85);
      }
    }
    expect(roofs).toBe(2);
  });

  it('puts cabins along mapped lane separators, honours deck height, and keeps existing roofs', () => {
    const lines = [road(0, { highway: 'motorway', lanes: '3', width: '10.05', bridge: 'yes' })];
    const points = [toll(0)];
    const outline = [point(-8, -5), point(8, -5), point(8, 5), point(-8, 5), point(-8, -5)];
    const three = buildTollBooths(tile, { points, lines, buildings: [{ rings: [outline], tags: { building: 'roof' } }] },
      () => 20, (_x, _z, layer) => layer === 1 ? 35 : undefined);
    expect(Math.max(...elevations(three.vertices))).toBeCloseTo(37.52, 3);
    expect(Math.min(...elevations(three.vertices))).toBeGreaterThan(34.5);
    const one = buildTollBooths(tile, { points: [toll(0, { lanes: '1' })], lines,
      buildings: [{ rings: [outline], tags: { building: 'roof' } }] }, () => 20);
    expect(three.ramps.length).toBe(3 * one.ramps.length);
  });

  it('builds a single canopy even when a plaza is shared by two tiles', () => {
    const b = tileBounds(tile);
    const offset = 0.000035;
    const points = [-offset, offset].map((dx) => ({ at: [b.east + dx, centre.lat] as LonLat, tags: { barrier: 'toll_booth', direction: 'north' } }));
    const input = { points, lines: [], buildings: [] };
    const west = buildTollBooths(tile, input, () => 20);
    const east = buildTollBooths({ ...tile, x: tile.x + 1 }, input, () => 20);
    expect(Math.max(...elevations(west.vertices))).toBeCloseTo(25.55, 3);
    expect(Math.max(...elevations(east.vertices))).toBeCloseTo(22.52, 3);
  });

  it('keeps inferred posts of an OSM toll canopy off the carriageway', () => {
    const outline = [point(-12, -7), point(12, -7), point(12, 7), point(-12, 7), point(-12, -7)];
    const opts = { tile, buildings: [{ rings: [outline], tags: { building: 'roof', height: '6' } }],
      coveredRoads: [road(0, { width: '8' })], sampleHeight: () => 20 };
    const feet = (vertices: Float32Array) => Array.from(vertices).filter((_, i) => i % 6 === 0 && vertices[i + 1] < 20.01);
    expect(feet(buildBuildingMesh(opts).vertices).some((x) => Math.abs(x) < 4)).toBe(true);
    const tollFeet = feet(buildBuildingMesh({ ...opts, points: [toll(0)] }).vertices);
    expect(tollFeet.length).toBeGreaterThan(0);
    expect(tollFeet.every((x) => Math.abs(x) > 4)).toBe(true);
  });
});
