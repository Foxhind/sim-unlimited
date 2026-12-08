import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { buildLUT, material, paletteAt, rampIndex, snowy, TULIP_MATERIALS, tulipBloomOf } from '../src/engine/palette';
import { gridLatLon, tileForLatLon } from '../src/world/geodesy';
import { buildGroundCover } from '../src/world/ground-cover';
import type { LonLat, OsmArea } from '../src/world/osm-types';
import { buildSurfaceTin } from '../src/world/surface-tin';
import { buildTerrainMesh } from '../src/world/terrain-mesher';
import { isSeaFace } from '../src/world/terrain-tin';
import { tulipBands } from '../src/world/tulip-fields';

describe('Dutch tulip fields', () => {
  it('keeps the same whole bands on both sides of a tile edge and at the coarse zoom', async () => {
    const file = await readFile(new URL('../public/tulip-fields-2025.bin', import.meta.url));
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(new Uint8Array(file)));
    try {
      const west = tileForLatLon(52.27488, 4.51538, 14);
      const [a, b, coarse] = await Promise.all([
        tulipBands(west),
        tulipBands({ ...west, x: west.x + 1 }),
        tulipBands({ z: 13, x: west.x >> 1, y: west.y >> 1 }),
      ]);
      const crossing = a.filter((band) => b.includes(band));
      expect(crossing.length).toBeGreaterThan(0);
      expect(crossing.every((band) => coarse.includes(band))).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      fetch.mockRestore();
    }
  });

  it('renders planted strips on polder land while mapped water stays above them', () => {
    const tile = tileForLatLon(52.64, 5.7, 14);
    const grid = 16;
    const square = (start: number, end: number): LonLat[] =>
      [[start, start], [end, start], [end, end], [start, end]].map(([x, y]) => {
        const { lon, lat } = gridLatLon(tile, x, y, grid);
        return [lon, lat];
      });
    const farmland: OsmArea = { rings: [square(2, 14)], tags: { landuse: 'farmland' } };
    const pond: OsmArea = { rings: [square(7, 9)], tags: { natural: 'water' } };
    const ramp = snowy(material(TULIP_MATERIALS[0]));
    const band = { source: { rings: [square(4, 12)], tags: {} }, ramp };
    const cover = buildGroundCover(tile, grid, { lines: [], points: [], areas: [farmland, pond] }, undefined, false, [band]);
    expect(cover.shapes[cover.locate(6, 6)].kind).toBe('tulips');
    expect(cover.shapes[cover.locate(8, 8)].kind).toBe('water');
    expect(cover.shapes[cover.locate(3, 3)].kind).toBe('area');
    const heights = new Float32Array((grid + 1) ** 2).fill(-3);
    const surface = buildSurfaceTin(tile, grid, heights, { cover, coast: [] });
    expect(surface.tris.some((_, i) => isSeaFace(surface, i))).toBe(false);
    expect(buildTerrainMesh({ tile, grid, heights, cover, surface }).ramps).toContain(ramp);
  });

  it('uses a distinct spring palette and returns to a neutral field outside bloom', () => {
    const spring = tulipBloomOf(new Date('2025-04-21T12:00:00Z'));
    const winter = tulipBloomOf(new Date('2025-12-08T12:00:00Z'));
    expect(spring).toBe(1);
    expect(winter).toBe(0);
    const colours = (tulipBloom: number) => {
      const lut = buildLUT({ ...paletteAt(60, 1), tulipBloom });
      return TULIP_MATERIALS.map((id) => {
        const offset = rampIndex(id, 11) * 4;
        return String(lut.slice(offset, offset + 3));
      });
    };
    expect(new Set(colours(spring)).size).toBe(TULIP_MATERIALS.length);
    expect(new Set(colours(winter)).size).toBe(1);
  });
});
