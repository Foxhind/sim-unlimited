import { afterEach, expect, it, vi } from 'vitest';
import { RetryableError } from '../src/engine/queue';
import { DEM_MAX_Z, demTileElev, loadTileDem, MAPTERHORN_URL } from '../src/world/terrain-source';

const SIZE = 256;
const TILE = { z: DEM_MAX_Z, x: 2478, y: 1280 };

function mockDem(heightAt: (x: number, y: number) => number, statusFor: (url: string) => number = () => 200, size = SIZE) {
  const fetchTile = vi.fn(async (url: string) => new Response(null, { status: statusFor(url) }));
  vi.stubGlobal('fetch', fetchTile);
  vi.stubGlobal('caches', {
    open: async () => ({ match: async () => undefined, put: async () => {} }),
  });
  vi.stubGlobal('createImageBitmap', async () => ({ width: size, height: size, close() {} }));
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return {
        drawImage() {},
        getImageData: () => {
          const data = new Uint8Array(size ** 2 * 4);
          for (let i = 0; i < size ** 2; i++) {
            data[i * 4] = 128;
            data[i * 4 + 1] = heightAt(i % size, Math.floor(i / size));
          }
          return { data, width: size, height: size };
        },
      };
    }
  });
  return fetchTile;
}

afterEach(() => vi.unstubAllGlobals());

it('damps short-scale roughness on a plain before cropping and keeps the source edges', async () => {
  const fetchTile = mockDem((x) => x % 2 ? 120 : 100);
  const child = { z: 14, x: 4 * TILE.x + 1, y: 4 * TILE.y + 1 };
  const detail = await demTileElev(child);
  const tile = await demTileElev(TILE);
  const row = 64 * SIZE;
  expect(tile[row]).toBe(100);
  expect(tile[row + 12]).toBeCloseTo(104.5, 4);
  expect(tile[row + 255]).toBe(120);
  expect(detail[0]).toBeCloseTo(109, 4);
  expect(detail[1]).toBeCloseTo(111, 4);
  expect(detail[0]).toBe(tile[row + 64]);
  expect(fetchTile.mock.calls).toEqual([[MAPTERHORN_URL(TILE)]]);
});

it('keeps a river level to the tile edge and preserves its hillside below 100 m of relief', async () => {
  const heightAt = (x: number, y: number) => 120 + Math.min(90, Math.max(0, 120 - x, y - 128));
  mockDem(heightAt);
  const parent = { ...TILE, x: TILE.x + 3 };
  for (const j of [1, 2]) {
    const child = await demTileElev({ z: 14, x: 4 * parent.x + 2, y: 4 * parent.y + j });
    expect(child).toEqual(Float32Array.from({ length: 64 ** 2 }, (_, i) =>
      heightAt(128 + i % 64, j * 64 + Math.floor(i / 64))));
  }
  const heights = await demTileElev(parent);
  expect(heights[160]).toBe(120);
  expect(heights[32 * SIZE + 160]).toBe(120);
});

it('fully damps a forest rise when distant extrema on the plain are over 25 m apart', async () => {
  const heightAt = (x: number, y: number) => 130 + Math.floor(x / 8) + (y >= SIZE / 2 ? 15 : 0);
  mockDem(heightAt);
  const heights = await demTileElev({ ...TILE, x: TILE.x + 4 });
  expect(heights[160 * SIZE + 64] - heights[96 * SIZE + 64]).toBeCloseTo(1.5, 4);
});

it('partially damps a local 30 m rise', async () => {
  mockDem((_x, y) => y >= SIZE / 2 ? 130 : 100);
  const heights = await demTileElev({ ...TILE, x: TILE.x + 5 });
  expect(heights[160 * SIZE + 64] - heights[96 * SIZE + 64]).toBeCloseTo(12, 4);
});

it('preserves a steep local bank even when the full tile spans only 45 m', async () => {
  mockDem((x, y) => x >= 80 && y >= 80 && x < 160 && y < 160 ? 145 : 100);
  const heights = await demTileElev({ ...TILE, x: TILE.x + 6 });
  expect(heights[128 * SIZE + 128]).toBe(145);
  expect(heights[160 * SIZE + 128]).toBe(100);
});

it('preserves a long slope even when neighbouring block means differ by less than 25 m', async () => {
  mockDem((x) => 120 + Math.floor(x * 95 / SIZE));
  const heights = await demTileElev({ ...TILE, x: TILE.x + 7 });
  expect(heights[128 * SIZE + 64]).toBe(143);
});

it('preserves a z12 tile with exactly 100 m of relief and uses native samples below z12', async () => {
  mockDem((x) => x === 0 ? 200 : 100);
  const steep = await demTileElev({ ...TILE, x: TILE.x + 1 });
  expect(steep[SIZE]).toBe(200);
  expect(steep[SIZE + 128]).toBe(100);

  mockDem((x) => 100 + Math.floor(x / 4));
  const coarse = await demTileElev({ z: 11, x: TILE.x >> 1, y: TILE.y >> 1 });
  expect(coarse[SIZE + 64]).toBe(116);
});

it('builds a sea-level raster for an absent ocean tile and shares its coastal seam', async () => {
  const ocean = { z: 8, x: 151, y: 56 };
  const coast = { ...ocean, y: ocean.y + 1 };
  const url = MAPTERHORN_URL(ocean);
  const fetchTile = mockDem(() => 100, (request) => request === url ? 404 : 200, 512);
  const raster = await demTileElev(ocean);
  expect(raster).toHaveLength(512 ** 2);
  expect(raster.every((height) => height === 0)).toBe(true);
  expect(fetchTile.mock.calls).toEqual([[url]]);

  const [sea, land] = await Promise.all([loadTileDem(ocean, 64), loadTileDem(coast, 64)]);
  expect(sea.heights[32 * 65 + 32]).toBe(0);
  expect(sea.borders.s[32]).toBe(50);
  expect(sea.borders.s).toEqual(land.borders.n);
  expect(fetchTile.mock.calls.filter(([request]) => request === url)).toHaveLength(1);
});

it('crops missing z12 coverage to the native size of a z14 DEM', async () => {
  const parent = { ...TILE, x: TILE.x + 8 };
  const fetchTile = mockDem(() => 100, () => 404);
  const raster = await demTileElev({ z: 14, x: 4 * parent.x + 2, y: 4 * parent.y });
  expect(raster).toHaveLength(128 ** 2);
  expect(raster.every((height) => height === 0)).toBe(true);
  expect(fetchTile.mock.calls).toEqual([[MAPTERHORN_URL(parent)]]);
});

it('retries temporary Mapterhorn failures without caching them as sea level', async () => {
  const tile = { ...TILE, x: TILE.x + 9 };
  let status = 503;
  const fetchTile = mockDem(() => 100, () => status);
  await expect(demTileElev(tile)).rejects.toBeInstanceOf(RetryableError);
  status = 200;
  expect((await demTileElev(tile))[0]).toBe(100);
  expect(fetchTile.mock.calls).toEqual([[MAPTERHORN_URL(tile)], [MAPTERHORN_URL(tile)]]);
});

it('decodes DEM tiles with zero storage quota or unavailable Cache Storage', async () => {
  const fetchTile = mockDem(() => 100);
  const quotaError = new DOMException('Cache is full', 'QuotaExceededError');
  const cache = { match: async () => undefined, put: vi.fn().mockRejectedValue(quotaError) };
  vi.stubGlobal('caches', { open: vi.fn().mockResolvedValueOnce(cache).mockRejectedValueOnce(quotaError) });
  const withoutWrites = { ...TILE, x: TILE.x + 10 };
  const withoutCache = { ...TILE, x: TILE.x + 11 };
  expect((await demTileElev(withoutWrites))[0]).toBe(100);
  expect((await demTileElev(withoutCache))[0]).toBe(100);
  expect(cache.put).toHaveBeenCalledOnce();
  expect(fetchTile.mock.calls).toEqual([[MAPTERHORN_URL(withoutWrites)], [MAPTERHORN_URL(withoutCache)]]);
});
