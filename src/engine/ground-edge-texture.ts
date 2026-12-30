export const EDGE_NOISE_SIZE = 512;
export const EDGE_NOISE_CELLS = 64;
export const EDGE_NOISE_GRID_M = 16;
export const EDGE_NOISE_UV_SPAN = EDGE_NOISE_CELLS * EDGE_NOISE_GRID_M;

// Sharpen only the landscape channels once, before the GPU builds the mip chain.
// Wrap the neighbourhood at the tile edges and limit overshoot around dark clumps.
function sharpenLandscape(pixels: Uint8Array): void {
  const size = EDGE_NOISE_SIZE;
  const wrap = size - 1;
  const source = pixels.slice();
  const result = new Uint8ClampedArray(pixels.buffer);
  for (let y = 0; y < size; y++) {
    const row = y * size;
    const above = ((y - 1) & wrap) * size;
    const below = ((y + 1) & wrap) * size;
    for (let x = 0; x < size; x++) {
      const left = row + ((x - 1) & wrap);
      const right = row + ((x + 1) & wrap);
      for (let channel = 2; channel < 4; channel++) {
        const at = 4 * (row + x) + channel;
        const blur = 0.25 * (source[4 * left + channel] + source[4 * right + channel]
          + source[4 * (above + x) + channel] + source[4 * (below + x) + channel]);
        const detail = (source[at] - blur) * (channel === 2 ? 0.7 : 1.15);
        result[at] = source[at] + Math.max(-32, Math.min(32, detail));
      }
    }
  }
}

// Red and green store the dry cover and snow masks. Blue and alpha carry
// irregular ground patches and directional grain through the same mip chain.
export function edgeNoisePixels(): Uint8Array<ArrayBuffer> {
  const cells = EDGE_NOISE_CELLS;
  let state = 0x349fc2a5;
  const lattice = Float64Array.from({ length: cells * cells }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  });
  const cell = (x: number, y: number, wrap: number) => lattice[(y & wrap) * cells + (x & wrap)];
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  const noise = (x: number, y: number, period = cells) => {
    const ix = Math.floor(x), iy = Math.floor(y);
    const sx = smooth(x - ix), sy = smooth(y - iy);
    const wrap = period - 1;
    return mix(mix(cell(ix, iy, wrap), cell(ix + 1, iy, wrap), sx),
      mix(cell(ix, iy + 1, wrap), cell(ix + 1, iy + 1, wrap), sx), sy);
  };

  const size = EDGE_NOISE_SIZE;
  const pixels = new Uint8Array(4 * size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5) * cells / size, y = (j + 0.5) * cells / size;
      const base = noise(x, y), detail = noise(2 * (x - y), 2 * (x + y));
      const at = 4 * (j * size + i);
      pixels[at] = Math.round(255 * mix(base, detail, 0.62 / 2.14));
      pixels[at + 1] = Math.round(255 * mix(base, detail, 0.075 / 0.355));

      // Bend the bands over several cells, then break their edges up at texel scale.
      // Each octave wraps on a whole number of lattice periods.
      const u = x + 2.5 * noise(x / 4, y / 4, cells / 4) + 0.48 * detail;
      const v = y + 1.8 * noise(y / 4 + 7, x / 4 + 3, cells / 4) + 0.48 * base;
      const patch = noise((u - v) / 2, (u + v) / 2, cells / 2);
      const streak = noise(u / 2 + 11, 2 * v - u, cells / 2);
      const fleck = noise(3 * u + v, 3 * v - u);
      const cover = 0.59 * patch + 0.23 * streak + 0.18 * fleck;
      const vein = 1 - Math.abs(2 * streak - 1);
      // Bake dark clumps before mip generation so their coverage survives minification.
      const grain = 0.45 * vein + 0.35 * fleck + 0.20 * detail;
      const density = cover - 0.5 + 0.72 * (grain - 0.5);
      const clump = smooth(Math.min(1, Math.max(0, (-density - 0.14) / 0.18)));
      pixels[at + 2] = Math.round(255 * cover);
      pixels[at + 3] = Math.round(255 * Math.max(0, 0.52 + 0.55 * density - 0.22 * clump));
    }
  }
  sharpenLandscape(pixels);
  return pixels;
}
