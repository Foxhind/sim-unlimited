// One periodic volume shared by both weather layers and the reflection pass.
// RGB holds the outward density gradient, A holds the sum of three scales
// of rounded cells. Filtering the whole field keeps distant clouds stable.
export const CLOUD_NOISE_SIZE = 64;

export function cloudNoisePixels(): Uint8Array<ArrayBuffer> {
  const n = CLOUD_NOISE_SIZE, mask = n - 1;
  const index = (x: number, y: number, z: number) => ((z & mask) * n + (y & mask)) * n + (x & mask);
  const field = new Float32Array(n ** 3);
  const cells = new Float32Array(field.length);
  let state = 0x184a5c;
  const rand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (const [span, gain] of [[16, 0.55], [8, 0.29], [4, 0.16]]) {
    cells.fill(0);
    // Splat each cell only over its support, wrapping all three axes.
    for (let z = 0; z < n; z += span) for (let y = 0; y < n; y += span) for (let x = 0; x < n; x += span) {
      const cx = x + rand() * span, cy = y + rand() * span, cz = z + rand() * span;
      const r = span * (0.72 + 0.32 * rand()), inv = 1 / (r * r);
      for (let k = Math.ceil(cz - r); k <= cz + r; k++) {
        const dz = 1 - inv * (k - cz) ** 2;
        for (let j = Math.ceil(cy - r); j <= cy + r; j++) {
          const dy = dz - inv * (j - cy) ** 2;
          if (dy <= 0) continue;
          for (let i = Math.ceil(cx - r); i <= cx + r; i++) {
            const at = index(i, j, k);
            cells[at] = Math.max(cells[at], dy - inv * (i - cx) ** 2);
          }
        }
      }
    }
    for (let i = 0; i < field.length; i++) field[i] += gain * cells[i];
  }
  const packed = new Uint8Array(field.length * 4);
  const slope = (d: number) => Math.max(0, Math.min(255, Math.round(127.5 + 360 * d)));
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = index(x, y, z);
    packed[4 * i] = slope(field[index(x - 1, y, z)] - field[index(x + 1, y, z)]);
    packed[4 * i + 1] = slope(field[index(x, y - 1, z)] - field[index(x, y + 1, z)]);
    packed[4 * i + 2] = slope(field[index(x, y, z - 1)] - field[index(x, y, z + 1)]);
    packed[4 * i + 3] = Math.round(255 * field[i]);
  }
  return packed;
}
