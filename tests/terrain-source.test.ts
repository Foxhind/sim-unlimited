import { afterEach, expect, it, vi } from 'vitest';
import { DEM_MAX_Z, demTileElev, MAPTERHORN_URL } from '../src/world/terrain-source';

const SIZE = 256;
const TILE = { z: DEM_MAX_Z, x: 2478, y: 1280 };

function mockDem(heightAt: (x: number, y: number) => number, status = 200) {
  const fetchTile = vi.fn(async () => new Response(null, { status }));
  vi.stubGlobal('fetch', fetchTile);
  vi.stubGlobal('caches', {
    open: async () => ({ match: async () => undefined, put: async () => {} }),
  });
  vi.stubGlobal('createImageBitmap', async () => ({ width: SIZE, height: SIZE, close() {} }));
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return {
        drawImage() {},
        getImageData: () => {
          const data = new Uint8Array(SIZE ** 2 * 4);
          for (let i = 0; i < SIZE ** 2; i++) {
            data[i * 4] = 128;
            data[i * 4 + 1] = heightAt(i % SIZE, Math.floor(i / SIZE));
          }
          return { data, width: SIZE, height: SIZE };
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

it('requests no alternative provider when a Mapterhorn tile is missing', async () => {
  const fetchTile = mockDem(() => 0, 404);
  const tile = { ...TILE, x: TILE.x + 2 };
  await expect(demTileElev(tile)).rejects.toThrow('mapterhorn fetch failed: 404');
  expect(fetchTile.mock.calls).toEqual([[MAPTERHORN_URL(tile)]]);
});
