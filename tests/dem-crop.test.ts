import { describe, expect, it } from 'vitest';
import { cropDem, DEM_MAX_Z, MAPTERHORN_URL } from '../src/world/terrain-source';

/** a 512 px raster whose value names its pixel: y·512 + x */
const raster = (size: number) => Float32Array.from({ length: size * size }, (_, k) => k);

describe('cropDem', () => {
  it("gives a z14 tile its 128 px block of the z12 ancestor's 512 px, unresampled", () => {
    const elev = raster(512);
    // z14 tile (x, y) = (4·100 + 3, 4·200 + 1): column block 3, row block 1
    const out = cropDem(elev, { z: 14, x: 403, y: 801 }, 2);
    expect(out.length).toBe(128 * 128);
    expect(out[0]).toBe(128 * 512 + 384);
    expect(out[127 * 128 + 127]).toBe(255 * 512 + 511);
  });

  it('puts neighbouring descendants side by side: together they are the ancestor', () => {
    const elev = raster(512);
    const k = 4, side = 128;
    const back = new Float32Array(512 * 512);
    for (let by = 0; by < k; by++) {
      for (let bx = 0; bx < k; bx++) {
        const c = cropDem(elev, { z: 14, x: 40 * k + bx, y: 7 * k + by }, 2);
        for (let y = 0; y < side; y++) back.set(c.subarray(y * side, (y + 1) * side), (by * side + y) * 512 + bx * side);
      }
    }
    expect(back).toEqual(elev);
  });

  it('refuses a split finer than a pixel', () => {
    expect(() => cropDem(raster(4), { z: 15, x: 0, y: 0 }, 3)).toThrow();
  });
});

it('reads only the planet zooms of Mapterhorn', () => {
  expect(DEM_MAX_Z).toBe(12);
  expect(MAPTERHORN_URL({ z: 12, x: 2200, y: 1435 })).toBe('https://tiles.mapterhorn.com/12/2200/1435.webp');
});
