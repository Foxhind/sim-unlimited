export const ASPHALT_SIZE = 512;
export const ASPHALT_SPAN_M = 1;

/** One repeating metre of crushed stone. R is tone, GB are height slopes and A is specular strength. */
export function asphaltPixels(): Uint8Array<ArrayBuffer> {
  const size = ASPHALT_SIZE, wrap = size - 1;
  const index = (x: number, y: number) => (y & wrap) * size + (x & wrap);
  let seed = 0xc7155a2d;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const height = new Float32Array(size * size);
  const pixels = new Uint8ClampedArray(4 * height.length);
  // Fine binder and exposed chips have different reflectance even at the same brightness.
  for (let i = 0; i < height.length; i++) {
    const grain = random() - 0.5;
    height[i] = grain * 0.45;
    pixels[4 * i] = 104 + grain * 70;
    pixels[4 * i + 3] = 60 + random() * 62;
  }
  // Scatter several grades of angular aggregate. Wrap the stamps as well as the
  // finite differences below, so even a stone crossing a corner has one normal.
  for (const [count, radius] of [[18000, 1.7], [4300, 3.2], [550, 5.8]]) {
    for (let k = 0; k < count; k++) {
      const cx = random() * size, cy = random() * size;
      const angle = random() * Math.PI, r = radius * (0.55 + 0.65 * random());
      const dx = Math.cos(angle) / r, dy = Math.sin(angle) / r;
      const aspect = 1 + random() * 0.85, cut = 1.05 + random() * 0.65;
      const tone = 104 + 92 * random() ** 2 + (random() < 0.045 ? 70 : 0);
      const lift = 0.36 + 0.48 * random(), polish = 100 + random() * 132;
      const bound = r * 1.4;
      for (let y = Math.ceil(cy - bound); y <= cy + bound; y++) {
        for (let x = Math.ceil(cx - bound); x <= cx + bound; x++) {
          const u = (x - cx) * dx + (y - cy) * dy;
          const v = ((y - cy) * dx - (x - cx) * dy) * aspect;
          const edge = Math.max(Math.abs(u), Math.abs(v), (Math.abs(u) + Math.abs(v)) / cut);
          if (edge >= 1) continue;
          const i = index(x, y), face = Math.min(1, (1 - edge) * r);
          const grit = random() - 0.5;
          height[i] = lift * face + 0.18 * u + 0.24 * grit;
          pixels[4 * i] = 94 + (tone - 94) * face + grit * 50;
          pixels[4 * i + 3] = 70 + (polish - 70) * face + grit * 44;
        }
      }
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = 4 * index(x, y);
      pixels[at + 1] = 127.5 + 110 * (height[index(x - 1, y)] - height[index(x + 1, y)]);
      pixels[at + 2] = 127.5 + 110 * (height[index(x, y - 1)] - height[index(x, y + 1)]);
    }
  }
  return new Uint8Array(pixels.buffer);
}
