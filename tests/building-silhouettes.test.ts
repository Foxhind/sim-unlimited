import { describe, expect, it } from 'vitest';
import { pointValue } from '../src/engine/palette';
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
