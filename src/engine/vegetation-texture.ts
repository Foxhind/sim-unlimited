export const VEGETATION_TEXTURE_SIZE = 512;
export const VEGETATION_TEXTURE_PERIOD_M = 16;

/** Tileable blade heights in red and variation in projected blade density in green. */
export function vegetationTexturePixels(): Uint8Array<ArrayBuffer> {
  const size = VEGETATION_TEXTURE_SIZE;
  const texelsPerMetre = size / VEGETATION_TEXTURE_PERIOD_M;
  const pixels = new Uint8Array(2 * size * size);
  let seed = 0x9b1af81d;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const wrap = (x: number, y: number) => (y & (size - 1)) * size + (x & (size - 1));
  const cells = 108;
  for (let cell = 0; cell < cells * cells; cell++) {
    const x = (cell % cells + random()) * size / cells;
    const y = (Math.floor(cell / cells) + random()) * size / cells;
    const angle = random() * 2 * Math.PI;
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const length = (0.13 + 0.24 * random()) * texelsPerMetre;
    const width = (0.025 + 0.028 * random()) * texelsPerMetre;
    const height = 145 + 110 * random();
    const endX = x + dx * length, endY = y + dy * length;
    for (let py = Math.floor(Math.min(y, endY) - width); py <= Math.ceil(Math.max(y, endY) + width); py++) {
      for (let px = Math.floor(Math.min(x, endX) - width); px <= Math.ceil(Math.max(x, endX) + width); px++) {
        const sx = px + 0.5 - x, sy = py + 0.5 - y;
        const along = (dx * sx + dy * sy) / length;
        if (along <= 0 || along >= 1) continue;
        const across = Math.abs(dy * sx - dx * sy);
        const coverage = Math.max(0, Math.min(1, width * (0.95 - 0.8 * along) - across + 0.4));
        const sample = Math.round(coverage * height * (0.35 + 0.65 * along));
        const at = 2 * wrap(px, py);
        pixels[at] = Math.max(pixels[at], sample);
      }
    }
  }

  // Scatter overlapping density variations so the projected blades have irregular gaps.
  const cover = new Float32Array(size * size);
  const clumpSizes = [
    { count: 1250, minRadius: 4, maxRadius: 13, contrast: 0.65 },
    { count: 220, minRadius: 11, maxRadius: 29, contrast: 0.62 },
    { count: 36, minRadius: 27, maxRadius: 66, contrast: 0.54 },
  ];
  for (const { count, minRadius, maxRadius, contrast } of clumpSizes) {
    for (let i = 0; i < count; i++) {
      const x = random() * size, y = random() * size;
      const angle = random() * 2 * Math.PI;
      const dx = Math.cos(angle), dy = Math.sin(angle);
      const radius = minRadius + (maxRadius - minRadius) * random();
      const width = radius * (0.42 + 0.54 * random());
      const tone = contrast * (2 * random() - 1);
      for (let py = Math.floor(y - radius); py <= Math.ceil(y + radius); py++) {
        for (let px = Math.floor(x - radius); px <= Math.ceil(x + radius); px++) {
          const sx = px + 0.5 - x, sy = py + 0.5 - y;
          const along = (dx * sx + dy * sy) / radius;
          const across = (dy * sx - dx * sy) / width;
          const weight = Math.max(0, 1 - along ** 2 - across ** 2);
          cover[wrap(px, py)] += tone * weight ** 2;
        }
      }
    }
  }
  for (let i = 0; i < cover.length; i++) {
    const tone = cover[i];
    pixels[2 * i + 1] = Math.round(127.5 + 127.5 * tone / (0.55 + Math.abs(tone)));
  }
  return pixels;
}
