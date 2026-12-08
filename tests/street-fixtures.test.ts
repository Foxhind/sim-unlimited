import { expect, it } from 'vitest';
import { tileBounds, tileCenter } from '../src/world/geodesy';
import { filterOsmApi } from '../src/world/osm-api';
import { pmtilesToOverpass } from '../src/world/osm-pmtiles';
import type { LonLat } from '../src/world/osm-types';
import { parseOverpass } from '../src/world/overpass';
import { buildStreetFixtures } from '../src/world/street-fixtures';
import { layer, mvt, square } from './mvt-encoder';

const tile = { z: 14, x: 9517, y: 6398 };
const { lat, lon } = tileCenter(tile);
const at: LonLat = [lon, lat];
const ground = () => 20;
const widths = (vertices: Float32Array, axis: number) => vertices.filter((_, i) => i % 6 === axis);

it('keeps fixture nodes, lines and footprints across the vector tile and API filters', () => {
  const sign = { advertising: 'billboard', size: '7*3', height: '8', sides: '1', direction: 'E' };
  const dumpster = { amenity: 'waste_disposal' };
  const recycling = { amenity: 'recycling', recycling_type: 'container' };
  const raw = pmtilesToOverpass(mvt(
    layer('points', [
      { type: 1, props: sign, parts: [[[2000, 2000]]] },
      { type: 1, props: { amenity: 'recycling', recycling_type: 'centre' }, parts: [[[2010, 2000]]] },
      { type: 1, props: dumpster, parts: [[[2050, 2000]]] },
    ]),
    layer('lines', [{ type: 2, props: { advertising: 'billboard' }, parts: [[[2000, 2100], [2010, 2100]]] }]),
    layer('areas', [{ type: 3, props: recycling, parts: [square(2100, 2000, 10)] }]),
  ), tile, { aerodromes: [], runways: [] });
  for (const data of [parseOverpass(raw), parseOverpass(filterOsmApi(raw, 'full'))]) {
    expect(data.points).toHaveLength(4);
    expect(data.points[0].tags).toEqual(sign);
    expect(data.points[1].tags).toEqual(dumpster);
    expect(data.points.some(({ tags }) => tags.recycling_type === 'container')).toBe(true);
    const mappedSign = data.points.find(({ tags }) => tags.advertising === 'billboard' && !tags.size);
    expect(Number(mappedSign?.tags.width)).toBeGreaterThan(2);
    expect(mappedSign?.tags.direction).toBe('0');
    const meshes = buildStreetFixtures(tile, data.points, ground);
    expect(meshes.billboards.ramps.length).toBeGreaterThan(0);
    expect(meshes.containers.ramps.length).toBeGreaterThan(0);
  }
  expect(filterOsmApi(raw, 'large').elements).toHaveLength(0);
});

it('sizes and orients a billboard by the mapped tags', () => {
  const { billboards } = buildStreetFixtures(tile, [{ at, tags: { advertising: 'billboard', size: '7*3', height: '8', direction: 'E', support: 'wall' } }], ground);
  const { vertices } = billboards;
  expect(Math.min(...widths(vertices, 1))).toBeCloseTo(25);
  expect(Math.max(...widths(vertices, 1))).toBeCloseTo(28);
  expect(Math.max(...widths(vertices, 2))).toBeCloseTo(3.5);
  expect(Math.max(...widths(vertices, 0))).toBeLessThan(0.13);
});

it('draws a dumpster only in its owning tile and leaves indoor bins and recycling centres out', () => {
  const east = tileBounds(tile).east;
  const dumpster = { at: [east, lat] as LonLat, tags: { amenity: 'waste_disposal' } };
  expect(buildStreetFixtures(tile, [dumpster], ground).containers.ramps).toHaveLength(0);
  const adjacent = { ...tile, x: tile.x + 1 };
  const centre = { at: dumpster.at, tags: { amenity: 'recycling', recycling_type: 'centre' } };
  const indoor = { at: dumpster.at, tags: { amenity: 'waste_disposal', indoor: 'yes' } };
  const visible = buildStreetFixtures(adjacent, [dumpster, centre, indoor], ground).containers;
  expect(visible.ramps.length).toBeGreaterThan(0);
  expect(visible.vertices).toEqual(buildStreetFixtures(adjacent, [dumpster], ground).containers.vertices);
});
