import { describe, expect, it } from 'vitest';
import { PAVED_GROUND_SURFACES, RAMP } from '../src/engine/palette';
import { DEFAULT_AREA_STYLES } from '../src/world/area-styles';
import { FUEL_SITE_TAG } from '../src/world/building-amenities';
import { buildFuelPumps } from '../src/world/fuel-mesher';
import { gridLatLon, latLonToEnu, tileCenter, type Tile } from '../src/world/geodesy';
import { VINE } from '../src/world/landuse-mesher';
import { buildProps, INSTANCE, TREE_STRIDE } from '../src/world/props-mesher';
import { filterOsmApi } from '../src/world/osm-api';
import type { LonLat } from '../src/world/osm-types';
import { parseOverpass, type RawNode, type RawWay } from '../src/world/overpass';
import { buildPower, POWER } from '../src/world/power-mesher';
import { applyQuarryBenches } from '../src/world/quarry-benches';
import { buildRailInfrastructure } from '../src/world/rail-infrastructure';
import { buildRocks } from '../src/world/rock-mesher';
import { surfaceMaterial } from '../src/world/surface-materials';
import { classifyArea, isWaterArea } from '../src/world/way-styles';

const tile: Tile = { z: 14, x: 9517, y: 6397 };
const center = tileCenter(tile);
const at = (x: number, north: number): LonLat => [
  center.lon + x / (111320 * Math.cos(center.lat * Math.PI / 180)),
  center.lat + north / 111320,
];
const ring = (x: number, y: number, w: number, h: number) =>
  [at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h), at(x, y)];
const ground = () => 50;
const heightRange = (vertices: Float32Array): [number, number] => {
  let low = Infinity, high = -Infinity;
  for (let i = 1; i < vertices.length; i += 6) {
    low = Math.min(low, vertices[i]);
    high = Math.max(high, vertices[i]);
  }
  return [low, high];
};

describe('session landmarks', () => {
  it('imports the new point and area tags from the OSM API through the scene parser', () => {
    const points: RawNode[] = ['rock', 'stone', 'tower', 'pole', 'portal', 'catenary_mast'].map((value, i) => ({
      type: 'node', id: 100 + i, lon: at(i, 0)[0], lat: center.lat, tags: { [i < 2 ? 'natural' : 'power']: value },
    }));
    const vertices: RawNode[] = ring(100, 100, 20, 20).slice(0, 4).map(([lon, lat], id) => ({ type: 'node', id, lon, lat }));
    const keys: Record<string, string>[] = [{ natural: 'wetland' }, { natural: 'scree' }, { natural: 'sand' }, { natural: 'rock', height: '200' },
      { natural: 'stone', height: '8' }, { landuse: 'allotments' }, { landuse: 'basin' }, { surface: 'metal' }];
    const ways: RawWay[] = keys.map((tags, i) => ({ type: 'way', id: 10 + i, nodes: [0, 1, 2, 3, 0], tags }));
    const data = parseOverpass(filterOsmApi({ elements: [...points, ...vertices, ...ways] }, 'full'));
    expect(data.areas).toHaveLength(keys.length);
    expect(data.points.map((p) => p.tags)).toEqual(points.map((p) => p.tags));
  });

  it('draws a 200 m rock from the minimum terrain height inside its footprint', async () => {
    const outline = ring(-80, -45, 160, 90);
    const { vertices } = await buildRocks(tile, [{ rings: [outline], tags: { natural: 'rock', height: '200' } }], [], ground, {
      grid: 64, vx: [32, 40], vy: [32, 40], vh: [37, 9], tris: [],
    });
    expect(heightRange(vertices)).toEqual([37, 237]);
    expect(Array.from(vertices).every(Number.isFinite)).toBe(true);
    const point = { at: at(120, 0), tags: { natural: 'stone', height: '7 m', width: '5' } };
    expect(heightRange((await buildRocks(tile, [], [point], ground)).vertices)).toEqual([50, 57]);
  });

  it('forms an interior crest and sloping talus within a tall rock footprint', async () => {
    const outline = ring(-250, -110, 500, 220);
    const { vertices } = await buildRocks(tile, [{ rings: [outline], tags: { natural: 'stone', height: '200' } }], [], ground);
    let peakClearance = 0, minClearance = Infinity, talusFaces = 0;
    for (let i = 0; i < vertices.length; i += 18) {
      const mean = (vertices[i + 1] + vertices[i + 7] + vertices[i + 13]) / 3;
      if (mean > 60 && mean < 95 && vertices[i + 4] > 0.45 && vertices[i + 4] < 0.95) talusFaces++;
      for (let j = i; j < i + 18; j += 6) {
        const clearance = Math.min(250 - Math.abs(vertices[j]), 110 - Math.abs(vertices[j + 2]));
        minClearance = Math.min(minClearance, clearance);
        if (vertices[j + 1] === 250) peakClearance = Math.max(peakClearance, clearance);
      }
    }
    expect(minClearance).toBeGreaterThan(-1);
    expect(peakClearance).toBeGreaterThan(18);
    expect(talusFaces).toBeGreaterThan(20);
  });

  it('uses one tagged surface across area types and leaves an unconfirmed basin dry', () => {
    const surfaces = 'asphalt unpaved concrete paving_stones paved ground gravel dirt grass compacted sand sett fine_gravel wood concrete:plates pebblestone earth cobblestone grass_paver metal'.split(' ');
    const areas: Record<string, string>[] = [{ area: 'yes' }, { leisure: 'pitch' }, { landuse: 'meadow' }];
    const cleared = new Set<string>(['paved', ...PAVED_GROUND_SURFACES]);
    for (const surface of surfaces) {
      const ramp = surfaceMaterial(surface);
      expect(ramp).toBeDefined();
      const runway = surface === 'asphalt' || surface === 'paved' ? RAMP.AIRFIELD_ASPHALT
        : surface === 'concrete' ? RAMP.AIRFIELD_CONCRETE : surfaceMaterial(surface, !cleared.has(surface));
      expect(classifyArea({ aeroway: 'runway', surface }, DEFAULT_AREA_STYLES)?.ramp).toBe(runway);
      for (const tags of areas) {
        expect(classifyArea({ ...tags, surface }, DEFAULT_AREA_STYLES)?.ramp).toBe(ramp);
      }
    }
    expect(isWaterArea({ landuse: 'basin' })).toBe(false);
    expect(isWaterArea({ landuse: 'basin', water: 'pond' })).toBe(true);
    expect(isWaterArea({ landuse: 'basin', water: 'pond', intermittent: 'yes' })).toBe(false);
  });

  it('fits whole vine bays to the slope and splits them around a crossing road and its shoulders', () => {
    const vineyard = { rings: [ring(-60, -15, 120, 30)], tags: { landuse: 'vineyard' } };
    const road = { points: [at(0, -40), at(0, 40)], tags: { highway: 'residential' } };
    const data = { areas: [vineyard], lines: [road], points: [], buildings: [] };
    const sampleHeight = (lon: number, lat: number) => 50 + 0.15 * latLonToEnu(center, lat, lon, 0)[0];
    const { vines } = buildProps({ tile, data, detail: 'full', sampleHeight });
    const sides = new Set<number>();
    for (let i = 0; i < vines.length; i += TREE_STRIDE) {
      const x = vines[i], length = vines[i + 3] * VINE.span;
      sides.add(Math.sign(x));
      expect(vines[i + 5]).toBe(INSTANCE.VINE);
      expect(Math.abs(x) - length / 2).toBeGreaterThan(4);
      expect(vines[i + 1]).toBeCloseTo(50 + 0.15 * x, 4);
      expect(vines[i + 8]).toBeCloseTo(0.15 * Math.cos(vines[i + 7]) * length, 4);
    }
    expect(sides).toEqual(new Set([-1, 1]));
    vineyard.tags.landuse = 'allotments';
    expect(buildProps({ tile, data, detail: 'full', sampleHeight }).vines).toHaveLength(0);
  });

  it('confines quarry terraces to the footprint', () => {
    const grid = 32, side = grid + 1;
    const heights = Float32Array.from({ length: side ** 2 }, (_, i) => 30 + i % side * 23);
    const original = heights.slice();
    const corners = [[3, 3], [29, 3], [29, 29], [3, 29], [3, 3]].map(([x, y]): LonLat => {
      const { lon, lat } = gridLatLon(tile, x, y, grid);
      return [lon, lat];
    });
    applyQuarryBenches(tile, grid, heights, [{ rings: [corners], tags: { landuse: 'quarry' } }], []);
    expect(heights[15 * side + 15]).not.toBe(original[15 * side + 15]);
    expect(heights[15 * side]).toBe(original[15 * side]);
    expect(heights[2 * side + 15]).toBe(original[2 * side + 15]);
  });

  it('restores an intermediate power support and uses it as an endpoint for both spans', () => {
    const line = { tags: { power: 'line' }, points: [at(-120, 0), at(120, 0)] };
    const support = { tags: { power: 'tower', height: '70' }, at: at(0, 0) };
    const { wires, vertices } = buildPower(tile, [line], ground, [support]);
    expect(wires.length).toBe(2 * 7 * POWER.PIECES * 8);
    expect(heightRange(vertices)[1]).toBeCloseTo(120, 0);
    const tips = [];
    for (let i = 0; i < wires.length; i += 4) {
      if (Math.abs(wires[i]) < 0.05 && Math.abs(wires[i + 1] - 120) < 0.01) tips.push(i);
    }
    expect(tips).toHaveLength(2);
  });

  it('draws a portal and a railway mast at their mapped locations', () => {
    const portal = { at: at(10, 30), tags: { power: 'portal', width: '16', height: '16' } };
    const structure = buildPower(tile, [], ground, [portal]);
    expect(structure.lines.length).toBe(3 * 8);
    const track = { points: [at(-90, 0), at(90, 0)], tags: { railway: 'rail', electrified: 'contact_line' } };
    const mast = { at: at(12, 8), tags: { power: 'catenary_mast' } };
    const railway = buildRailInfrastructure(tile, [track], [mast], ground, ground);
    let hasMappedFoot = false;
    for (let i = 0; i < railway.vertices.length; i += 6) {
      const [x, y, z] = railway.vertices.subarray(i, i + 3);
      if (Math.abs(x - 12) < 0.4 && Math.abs(z + 8) < 0.4 && Math.abs(y - 50) < 0.4) hasMappedFoot = true;
    }
    expect(hasMappedFoot).toBe(true);
  });

  it('links a fuel station to its mapped canopy and shop and takes worship details from an interior point', () => {
    const elements: (RawNode | RawWay)[] = [];
    for (const [i, coords, tags] of [
      [0, ring(-45, -8, 20, 16), { building: 'roof' }],
      [10, ring(-15, -5, 12, 11), { building: 'service' }],
      [20, ring(30, -12, 20, 25), { building: 'yes', religion: 'christian' }],
    ] as const) {
      for (const [k, [lon, lat]] of coords.slice(0, 4).entries()) elements.push({ type: 'node', id: i + k, lon, lat });
      elements.push({ type: 'way', id: 100 + i, nodes: [i, i + 1, i + 2, i + 3, i], tags: { ...tags } });
    }
    const [lon, lat] = at(-33, 1);
    elements.push({ type: 'node', id: 50, lon, lat, tags: { amenity: 'fuel' } });
    const [churchLon, churchLat] = at(40, 1);
    elements.push({ type: 'node', id: 51, lon: churchLon, lat: churchLat, tags: { amenity: 'place_of_worship', religion: 'christian', denomination: 'orthodox' } });
    const { buildings } = parseOverpass({ elements });
    expect(buildings.filter((b) => b.tags[FUEL_SITE_TAG]).map((b) => b.tags.building)).toEqual(['roof', 'service']);
    expect(buildings.some((b) => b.tags.religion === 'christian' && b.tags.denomination === 'orthodox')).toBe(true);
    expect(buildFuelPumps(tile, buildings, ground).vertices.length).toBeGreaterThan(0);
  });

  it('turns fuel islands along the drive beneath the roof and keeps both drive lanes clear', () => {
    const roof = { rings: [ring(-18, -11, 36, 22)], tags: { building: 'roof', amenity: 'fuel' } };
    const drives = [-3, 3].map((x) => ({
      points: Array.from({ length: 31 }, (_, i) => at(x, i - 15)),
      tags: { highway: 'service', width: '4' },
    }));
    const centers: LonLat[] = [];
    const { vertices, ramps } = buildFuelPumps(tile, [roof], (lon, lat) => {
      const [x, north] = latLonToEnu(center, lat, lon, 0);
      centers.push([x, -north]);
      return 50;
    }, drives);
    const median = centers.filter(([x]) => Math.abs(x) < 0.57);
    expect(median.length).toBeGreaterThanOrEqual(3);
    for (const [x] of centers) expect(Math.min(Math.abs(x - 3), Math.abs(x + 3))).toBeGreaterThan(2.42);
    expect(Math.abs(median[0][1] - median[median.length - 1][1])).toBeGreaterThan(10);
    const firstIsland = ramps.findIndex((ramp) => ramp !== ramps[0]);
    const xs = Array.from({ length: firstIsland }, (_, i) => vertices[i * 6]);
    const zs = Array.from({ length: firstIsland }, (_, i) => vertices[i * 6 + 2]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(0.85, 2);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(2.2, 2);
  });

  it('uses the width of a long canopy when its drive crosses the short side', () => {
    const canopy = { rings: [ring(8, 16, 31.8, 9.4)], tags: { building: 'roof', amenity: 'fuel' } };
    const drive = {
      points: [at(6.65, 9.36), at(21.73, 12.71), at(22.73, 32.48), at(11, 36.49)],
      tags: { highway: 'service', oneway: 'yes' },
    };
    const centers: number[] = [];
    const { vertices } = buildFuelPumps(tile, [canopy], (lon, lat) => {
      centers.push(latLonToEnu(center, lat, lon, 0)[0]);
      return 50;
    }, [drive]);
    expect(centers).toHaveLength(5);
    expect(Math.min(...centers)).toBeLessThan(18);
    expect(Math.max(...centers)).toBeGreaterThan(30);
    expect(heightRange(vertices)[1]).toBeCloseTo(51.75, 3);
  });

  it('keeps the canopy layout when nearby roads do not pass through it at ground level', () => {
    const roof = { rings: [ring(-15, -7, 30, 14)], tags: { building: 'roof', amenity: 'fuel' } };
    const nearby = { points: [at(-30, 12), at(30, 12)], tags: { highway: 'service' } };
    const underground = { points: [at(0, -12), at(0, 12)], tags: { highway: 'service', tunnel: 'yes', layer: '-1' } };
    const fallback = buildFuelPumps(tile, [roof], ground);
    expect(fallback.vertices.length).toBeGreaterThan(0);
    expect(buildFuelPumps(tile, [roof], ground, [nearby, underground])).toEqual(fallback);
  });
});
