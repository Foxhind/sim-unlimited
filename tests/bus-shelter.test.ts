import { expect, it } from 'vitest';
import { buildBusShelters } from '../src/world/bus-shelter';
import { enuToLatLon, tileCenter } from '../src/world/geodesy';
import { filterOsmApi } from '../src/world/osm-api';
import { pmtilesToOverpass } from '../src/world/osm-pmtiles';
import type { LonLat } from '../src/world/osm-types';
import { parseOverpass } from '../src/world/overpass';
import { layer, mvt, square } from './mvt-encoder';

const tile = { z: 14, x: 9517, y: 6398 };
const center = tileCenter(tile);
const at = (x: number, z: number): LonLat => {
  const ll = enuToLatLon(center, x, -z, 0);
  return [ll.lon, ll.lat];
};
const stop = { highway: 'bus_stop', shelter: 'yes' };
const explicit = { amenity: 'shelter', shelter_type: 'public_transport' };
const lines = [{ points: [at(-30, 0), at(30, 0)], tags: { highway: 'residential', width: '6' } }];
const ground = () => 20;

it('reads tagged bus stops, platforms and mapped shelter footprints from both data sources', () => {
  const bytes = mvt(
    layer('points', [
      { type: 1, props: stop, parts: [[[1950, 2000]]] },
      { type: 1, props: { ...stop, shelter: 'no' }, parts: [[[1960, 2000]]] },
      { type: 1, props: { ...stop, public_transport: 'stop_position' }, parts: [[[1970, 2000]]] },
    ]),
    layer('lines', [{ type: 2, props: { public_transport: 'platform', bus: 'yes', shelter: 'yes' },
      parts: [[[2000, 2000], [2030, 2000]]] }]),
    layer('areas', [{ type: 3, props: { ...explicit, height: '3.1' }, parts: [square(2100, 2000, 8)] }]),
  );
  const raw = pmtilesToOverpass(bytes, tile, { aerodromes: [], runways: [] });
  for (const data of [parseOverpass(raw), parseOverpass(filterOsmApi(raw, 'full'))]) {
    expect(data.points).toHaveLength(3);
    const mapped = data.points.find(({ tags }) => tags.amenity === 'shelter');
    expect(mapped?.tags.height).toBe('3.1');
    expect(Number(mapped?.tags.width)).toBeGreaterThan(3);
    expect(buildBusShelters(tile, data, ground).ramps.length).toBeGreaterThan(0);
  }
});

it('keeps the mapped shelter and does not duplicate it at a nearby stop or platform', () => {
  const shelter = { at: at(1, 5), tags: explicit };
  const points = [
    { at: at(0, 4), tags: stop },
    { at: at(2, 4), tags: { bus: 'yes', public_transport: 'platform', shelter: 'yes' } },
    shelter,
  ];
  const built = buildBusShelters(tile, { points, lines, buildings: [] }, ground);
  const single = buildBusShelters(tile, { points: [shelter], lines, buildings: [] }, ground);
  expect(built.vertices).toEqual(single.vertices);
  expect(Math.max(...built.vertices.filter((_, i) => i % 6 === 1))).toBeCloseTo(22.45);
  const rings = [[at(-1, 4), at(3, 4), at(3, 6), at(-1, 6), at(-1, 4)]];
  const buildings = [{ rings, tags: { ...explicit, building: 'roof' } }];
  expect(buildBusShelters(tile, { points: points.slice(0, 2), lines, buildings }, ground).ramps).toHaveLength(0);
});

it('orients inferred shelters toward the road and keeps both opposite stops outside the carriageway', () => {
  const south = { at: at(0, 2), tags: stop };
  const north = { at: at(0, -2), tags: stop };
  const data = { points: [south, north], lines, buildings: [] };
  const both = buildBusShelters(tile, data, ground);
  const single = buildBusShelters(tile, { ...data, points: [south] }, ground);
  expect(single.ramps.length).toBeGreaterThan(0);
  expect(both.ramps.length).toBe(2 * single.ramps.length);
  const z = both.vertices.filter((_, i) => i % 6 === 2);
  expect(z.every((value) => Math.abs(value) > 3)).toBe(true);
});
