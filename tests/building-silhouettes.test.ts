import { describe, expect, it } from 'vitest';
import { FACADE_BLIND, pointValue } from '../src/engine/palette';
import { buildingWings } from '../src/world/building-wings';
import type { RoofFrame, XZ } from '../src/world/roof-shapes';
import { buildBuildingMesh, buildingSilhouettes, buildingTags, roofRamp, styleSeed, wallRamp } from '../src/world/building-mesher';
import { BUILDING_SILHOUETTE_STRIDE } from '../src/world/building-silhouettes';
import { enuToLatLon, tileCenter, type Tile } from '../src/world/geodesy';
import { type LonLat, type OsmBuilding } from '../src/world/osm-types';

const TILE: Tile = { z: 14, x: 8800, y: 5500 };

function footprint(width: number, depth: number, angle = 0): LonLat[] {
  const center = tileCenter(TILE);
  const corners = [[-width / 2, -depth / 2], [width / 2, -depth / 2], [width / 2, depth / 2], [-width / 2, depth / 2]];
  return corners.map(([x, z]) => {
    const e = x * Math.cos(angle) - z * Math.sin(angle);
    const n = -(x * Math.sin(angle) + z * Math.cos(angle));
    const { lon, lat } = enuToLatLon(center, e, n, 0);
    return [lon, lat];
  });
}

function mesh(b: OsmBuilding) {
  return buildBuildingMesh({ buildings: [b], tile: TILE, sampleHeight: () => 100, includeSilhouettes: true });
}

describe('building silhouettes', () => {
  it('places the windows between the plinth and the technical floor in both rings', () => {
    const house = { rings: [footprint(24, 16)], tags: { building: 'apartments', 'building:levels': '4', 'roof:shape': 'flat' } };
    for (const data of [mesh(house).silhouettes, buildingSilhouettes([house], TILE, () => 100)]) {
      expect(data[11] & FACADE_BLIND).toBe(0);
      expect(data[12]).toBeCloseTo(101);
      expect(data[13]).toBeCloseTo(12);
      expect(data[12] + data[13]).toBeLessThan(data[8]);
    }
    const shed = { rings: house.rings, tags: { building: 'shed', height: '6' } };
    expect(mesh(shed).silhouettes[11] & FACADE_BLIND).toBe(FACADE_BLIND);
  });

  it('leaves a rotated courtyard open in both the mesh and the far ring', () => {
    const house = {
      rings: [footprint(80, 64, 0.7), footprint(48, 32, 0.7).reverse()],
      tags: { building: 'apartments', height: '18' },
    };
    for (const data of [mesh(house).silhouettes, buildingSilhouettes([house], TILE, () => 100)]) {
      expect(data.length).toBe(4 * BUILDING_SILHOUETTE_STRIDE);
      let area = 0;
      for (let i = 0; i < data.length; i += BUILDING_SILHOUETTE_STRIDE) {
        const [x, , z, , u, v, w, d] = data.subarray(i);
        expect(Math.abs(u * x + v * z) > w || Math.abs(u * z - v * x) > d).toBe(true);
        area += 4 * w * d;
        expect(data[i + 3]).toBeCloseTo(118);
        expect(data[i + 11]).toBe(data[11]);
      }
      expect(area).toBeCloseTo(80 * 64 - 48 * 32, -2);
    }
  });

  it.each<OsmBuilding['tags']>([
    { building: 'house', height: '10', 'roof:shape': 'gabled', 'roof:height': '3' },
    { building: 'house', 'building:levels': '2', 'roof:shape': 'gabled', 'roof:height': '2' },
    { 'building:part': 'yes', min_height: '15', height: '21', 'roof:shape': 'dome' },
    { 'building:part': 'yes', 'building:min_level': '3', 'building:levels': '5' },
    { 'building:part': 'yes', 'building:levels': '3', 'roof:shape': 'hipped', 'roof:angle': '35' },
  ])('matches the mesh vertical span for %j', (tags) => {
    const house = { rings: [footprint(18, 8)], tags };
    const { silhouettes, vertices } = mesh(house);
    const far = buildingSilhouettes([house], TILE, () => 100);
    const y = vertices.filter((_, i) => i % 6 === 1);
    expect(silhouettes).toHaveLength(BUILDING_SILHOUETTE_STRIDE);
    expect(silhouettes[1]).toBeCloseTo(Math.min(...y));
    expect(silhouettes[3]).toBeCloseTo(Math.max(...y));
    expect(far[3]).toBeCloseTo(silhouettes[3]);
    expect(far[8]).toBeCloseTo(silhouettes[8]);
  });

  it('stores the oriented dimensions and the mesh wall and roof colours per building', () => {
    const angle = Math.PI / 6;
    const house: OsmBuilding = {
      rings: [footprint(24, 8, angle)],
      tags: { building: 'house', 'building:colour': '#ffffff', 'roof:colour': '#aa2200' },
    };
    const { silhouettes } = mesh(house);
    expect(Math.abs(silhouettes[4])).toBeCloseTo(Math.cos(angle));
    expect(Math.abs(silhouettes[5])).toBeCloseTo(Math.sin(angle));
    expect(silhouettes[6]).toBeCloseTo(12);
    expect(silhouettes[7]).toBeCloseTo(4);
    expect(silhouettes[9]).toBe(pointValue(wallRamp(buildingTags(house), styleSeed(house))));
    expect(silhouettes[10]).toBe(pointValue(roofRamp(buildingTags(house), styleSeed(house), house.rings[0][0][1])));
    expect(silhouettes[9]).not.toBe(silhouettes[10]);
  });
});

describe('simplified wings', () => {
  const frame: RoofFrame = { origin: [24, 20], u: [1, 0], v: [0, 1], halfU: 24, halfV: 20 };
  it.each<[XZ[], number, number]>([
    [[[0, 0], [48, 0], [48, 12], [12, 12], [12, 40], [0, 40]], 2, 48 * 12 + 12 * 28],
    [[[0, 0], [48, 0], [48, 40], [36, 40], [36, 12], [12, 12], [12, 40], [0, 40]], 3, 48 * 12 + 24 * 28],
  ])('preserves the occupied area of %j', (ring, count, area) => {
    const wings = buildingWings(frame, [ring])!;
    expect(wings).toHaveLength(count);
    expect(wings.reduce((a, w) => a + w.halfU * w.halfV * 4, 0)).toBe(area);
  });

  it('keeps a single instance for plain and small footprints', () => {
    expect(buildingWings(frame, [[[0, 0], [48, 0], [48, 40], [0, 40]]])).toBeUndefined();
    expect(buildingWings({ ...frame, halfU: 5 }, [[[19, 0], [29, 0], [19, 40]]])).toBeUndefined();
  });
});
