export const EDGE_NOISE_SIZE = 512;
export const EDGE_NOISE_CELLS = 64;
export const EDGE_NOISE_GRID_M = 16;
export const EDGE_NOISE_UV_SPAN = EDGE_NOISE_CELLS * EDGE_NOISE_GRID_M;

// Red stores the dry cover mask, green stores the snow mask. Snow is sampled
// at one quarter of the dry frequency, with both channels filtered by the same mip chain.
export function edgeNoisePixels(): Uint8Array<ArrayBuffer> {
  const cells = EDGE_NOISE_CELLS;
  let state = 0x349fc2a5;
  const lattice = Float64Array.from({ length: cells * cells }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  });
  const cell = (x: number, y: number) => lattice[(y & (cells - 1)) * cells + (x & (cells - 1))];
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  const noise = (x: number, y: number) => {
    const ix = Math.floor(x), iy = Math.floor(y);
    const sx = smooth(x - ix), sy = smooth(y - iy);
    return mix(mix(cell(ix, iy), cell(ix + 1, iy), sx), mix(cell(ix, iy + 1), cell(ix + 1, iy + 1), sx), sy);
  };

  const size = EDGE_NOISE_SIZE;
  const pixels = new Uint8Array(2 * size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5) * cells / size, y = (j + 0.5) * cells / size;
      const base = noise(x, y), detail = noise(2 * (x - y), 2 * (x + y));
      const at = 2 * (j * size + i);
      pixels[at] = Math.round(255 * mix(base, detail, 0.62 / 2.14));
      pixels[at + 1] = Math.round(255 * mix(base, detail, 0.075 / 0.355));
    }
  }
  return pixels;
}
