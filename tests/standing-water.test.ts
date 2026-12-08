import { describe, expect, it, vi } from 'vitest';
import { applyPads, loadPads, type Pad } from '../src/world/aerodrome';
import { mercatorYToLat, type Tile } from '../src/world/geodesy';
import { buildGroundCover } from '../src/world/ground-cover';
import { STANDING_WATER_TAG, type LonLat, type OsmArea } from '../src/world/osm-types';
import { buildSurfaceTin } from '../src/world/surface-tin';
import { parentEdges, type TileBorders } from '../src/world/terrain-source';
import { tinSampler, type TerrainTin } from '../src/world/terrain-tin';

vi.mock('../src/world/terrain-source', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/world/terrain-source')>(),
  demHeights: async (samples: LonLat[]) => Float64Array.from(samples, (_, i) => 137 + (i % 5) - 2),
}));

const GRID = 48;
const CORNER: Tile = { z: 14, x: 8194, y: 8193 };
const point = (x: number, y: number): LonLat => [
  (CORNER.x + x) / 2 ** CORNER.z * 360 - 180,
  mercatorYToLat((CORNER.y + y) / 2 ** CORNER.z),
];
const rectangle = (w: number, n: number, e: number, s: number) => [point(w, n), point(e, n), point(e, s), point(w, s), point(w, n)];
const lake: OsmArea = {
  rings: [rectangle(-0.55, -0.35, 0.3, 0.42), rectangle(-0.06, -0.22, 0.06, -0.1)],
  tags: { natural: 'water', ele: '137.25', [STANDING_WATER_TAG]: 'r1' },
};

function input(tile: Tile): { heights: Float32Array; borders: TileBorders } {
  const scale = 2 ** (CORNER.z - tile.z);
  const height = (x: number, y: number) => 170 + 24 * ((tile.x + x / GRID) * scale - CORNER.x) + 18 * ((tile.y + y / GRID) * scale - CORNER.y);
  const line = (sample: (i: number) => number) => Float32Array.from({ length: GRID + 1 }, (_, i) => sample(i));
  const heights = Float32Array.from({ length: (GRID + 1) ** 2 }, (_, i) => height(i % (GRID + 1), Math.floor(i / (GRID + 1))));
  const borders = {
    n: line((i) => height(i, 0)), s: line((i) => height(i, GRID)),
    w: line((i) => height(0, i)), e: line((i) => height(GRID, i)),
  };
  return { heights, borders };
}

function build(tile: Tile, pads: Pad[]): TerrainTin {
  const dem = input(tile);
  if (tile.z === 14) dem.borders.coarse = parentEdges(tile, input({ z: 13, x: tile.x >> 1, y: tile.y >> 1 }).borders);
  applyPads(dem, tile, GRID, pads);
  const cover = tile.z === 14 ? buildGroundCover(tile, GRID, { areas: [lake], points: [], lines: [] }) : undefined;
  return buildSurfaceTin(tile, GRID, dem.heights, { borders: dem.borders, pads, cover });
}

describe('standing water', () => {
  it('levels a mapped tailings pond and leaves an intermittent one off the water pads', async () => {
    const pond = { ...lake, tags: { man_made: 'tailings_pond', ele: '137.25' } };
    const [pad] = await loadPads({ areas: [pond], lines: [] });
    expect(pad).toMatchObject({ h0: 137.25, water: true });
    expect(await loadPads({ areas: [{ ...pond, tags: { ...pond.tags, intermittent: 'yes' } }], lines: [] })).toHaveLength(0);
  });

  it('uses the interior DEM when the tagged elevation disagrees with it', async () => {
    const area = { ...lake, tags: { ...lake.tags, ele: '400' } };
    const [pad] = await loadPads({ areas: [area], lines: [] });
    const [reversed] = await loadPads({ areas: [{ ...area, rings: area.rings.map((ring) => [...ring].reverse()) }], lines: [] });
    expect(pad.h0).toBe(137);
    expect(reversed.h0).toBe(pad.h0);
  });

  it('fits one level for all four detail tiles and keeps its island dry', async () => {
    const pads = await loadPads({ areas: [lake], lines: [] });
    expect(pads).toHaveLength(1);
    const level = pads[0].h0;
    expect(level).toBe(137.25);
    const north = [];
    for (const dx of [-1, 0]) {
      for (const dy of [-1, 0]) {
        const tile = { ...CORNER, x: CORNER.x + dx, y: CORNER.y + dy };
        const tin = build(tile, pads);
        const sample = tinSampler(tin, tile);
        expect(sample(...point(0, 0))).toBeCloseTo(level, 6);
        expect(sample(...point(dx < 0 ? -0.2 : 0.2, dy < 0 ? -0.28 : 0.2))).toBeCloseTo(level, 6);
        if (dy < 0) {
          expect(sample(...point(dx < 0 ? -0.03 : 0.03, -0.16))).toBeGreaterThan(150);
          north.push(sample);
        }
        const wet = tin.tris.filter((_, i) => tin.standingWater?.[i]);
        expect(wet.length).toBeGreaterThan(0);
        for (const { a, b, c } of wet) {
          const vertices = [a, b, c].map((i) => [tin.vx[i], tin.vy[i], tin.vh[i]]);
          expect([tin.vh[a], tin.vh[b], tin.vh[c]], JSON.stringify({ tile, vertices })).toEqual([level, level, level]);
        }
      }
    }
    for (let i = 0; i <= 100; i++) {
      const at = point(0, -i / 100);
      expect(north[0](...at)).toBeCloseTo(north[1](...at), 4);
    }
  });

  it('joins the z14 edge to z13 through the water, the island and both shore crossings', async () => {
    const pads = await loadPads({ areas: [lake], lines: [] });
    const coarse = { z: 13, x: (CORNER.x >> 1) - 1, y: CORNER.y >> 1 };
    const fine = { ...CORNER, y: CORNER.y - 1 };
    const coarseTin = build(coarse, pads);
    const coarseSample = tinSampler(coarseTin, coarse);
    const tin = build(fine, pads);
    const morphed = { ...tin, vh: tin.vh.map((h, i) => tin.coarse!.edges[i] & 4 ? h + tin.coarse!.dh[i] : h) };
    const fineSample = tinSampler(morphed, fine);
    for (let i = 0; i <= 100; i++) {
      const at = point(0, -i / 100);
      expect(fineSample(...at), `Seam sample ${i}`).toBeCloseTo(coarseSample(...at), 4);
    }
  });
});
