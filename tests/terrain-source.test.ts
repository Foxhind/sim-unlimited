import { afterEach, expect, it, vi } from 'vitest';
import { DEM_MAX_Z, demTileElev, MAPTERHORN_URL } from '../src/world/terrain-source';

const SIZE = 256;
const TILE = { z: DEM_MAX_Z, x: 2478, y: 1280 };

function mockDem(heightAt: (x: number) => number, status = 200) {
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
            data[i * 4 + 1] = heightAt(i % SIZE);
          }
          return { data, width: SIZE, height: SIZE };
        },
      };
    }
  });
  return fetchTile;
}

afterEach(() => vi.unstubAllGlobals());

it('scales the default DEM around the z12 mean before cropping, with a transition to the original edge', async () => {
  const fetchTile = mockDem((x) => 100 + Math.floor(x / 4));
  const child = { z: 14, x: 4 * TILE.x + 1, y: 4 * TILE.y + 1 };
  const detail = await demTileElev(child);
  const tile = await demTileElev(TILE);
  const row = 64 * SIZE;
  expect(tile[row]).toBe(100);
  expect(tile[row + 12]).toBeCloseTo(103 + (131.5 - 103) * 0.45, 4);
  expect(tile[row + 255]).toBe(163);
  expect(detail[0]).toBeCloseTo(131.5 + (116 - 131.5) * 0.1, 4);
  expect(detail[0]).toBe(tile[row + 64]);
  expect(fetchTile.mock.calls).toEqual([[MAPTERHORN_URL(TILE)]]);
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
