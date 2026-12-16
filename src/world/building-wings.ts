import type { RoofFrame, XZ } from './roof-shapes';

/**
 * A single rectangle can fill an entire courtyard. Rasterise only large,
 * non-rectangular footprints in their roof frame, then cover the occupied
 * cells with a few disjoint rectangles. One cell is about a pixel at 3 km.
 * This is used for display instances only, never for the building mesh.
 */
export function buildingWings(frame: RoofFrame, rings: XZ[][]): RoofFrame[] | undefined {
  const { origin, u, v, halfU, halfV } = frame;
  const width = 2 * halfU, depth = 2 * halfV;
  if (width * depth < 650 || Math.min(width, depth) < 12) return;
  let area = 0;
  for (const [i, ring] of rings.entries()) {
    let twice = 0;
    for (let j = 0, k = ring.length - 1; j < ring.length; k = j++) {
      twice += ring[k][0] * ring[j][1] - ring[k][1] * ring[j][0];
    }
    area += (i ? -0.5 : 0.5) * Math.abs(twice);
  }
  if (area >= width * depth * (rings.length > 1 ? 0.92 : 0.82)) return;

  const nx = Math.min(28, Math.ceil(width / 4)), ny = Math.min(28, Math.ceil(depth / 4));
  const dx = width / nx, dy = depth / ny;
  const mask = new Uint8Array(nx * ny);
  const rows: number[][] = Array.from({ length: ny }, () => []);
  for (const ring of rings) {
    for (let j = 0, k = ring.length - 1; j < ring.length; k = j++) {
      const x = ring[k][0] - origin[0], z = ring[k][1] - origin[1];
      const ex = ring[j][0] - ring[k][0], ez = ring[j][1] - ring[k][1];
      const y0 = (x * v[0] + z * v[1] + halfV) / dy, y1 = y0 + (ex * v[0] + ez * v[1]) / dy;
      const start = Math.max(0, Math.ceil(Math.min(y0, y1) - 0.5));
      for (let y = start; y < ny && y + 0.5 < Math.max(y0, y1); y++) {
        const t = (y + 0.5 - y0) / (y1 - y0);
        rows[y].push(((x + ex * t) * u[0] + (z + ez * t) * u[1] + halfU) / dx);
      }
    }
  }
  let occupied = 0;
  for (let y = 0; y < ny; y++) {
    const row = rows[y].sort((a, b) => a - b);
    for (let j = 1; j < row.length; j += 2) {
      const x0 = Math.max(0, Math.ceil(row[j - 1] - 0.5));
      const x1 = Math.min(nx, Math.ceil(row[j] - 0.5));
      mask.fill(1, y * nx + x0, y * nx + x1);
      occupied += x1 - x0;
    }
  }

  const wings: RoofFrame[] = [];
  const heights = new Uint8Array(nx + 1), stack = new Uint8Array(nx);
  let covered = 0;
  // The largest rectangle under each row's histogram, in linear time per wing.
  while (wings.length < 6 && covered < 0.96 * occupied) {
    heights.fill(0);
    let best = 0, bx = 0, by = 0, bw = 0, bh = 0;
    for (let y = 0; y < ny; y++) {
      let n = 0;
      for (let x = 0; x <= nx; x++) {
        if (x < nx) heights[x] = mask[y * nx + x] ? heights[x] + 1 : 0;
        while (n && heights[stack[n - 1]] > heights[x]) {
          const h = heights[stack[--n]], left = n ? stack[n - 1] + 1 : 0;
          const score = (x - left) * h;
          if (score > best) {
            best = score;
            bx = left; by = y + 1 - h; bw = x - left; bh = h;
          }
        }
        if (x < nx) stack[n++] = x;
      }
    }
    if (best * dx * dy < 40) break;
    const a = (bx + bw / 2) * dx - halfU, b = (by + bh / 2) * dy - halfV;
    wings.push({
      origin: [origin[0] + u[0] * a + v[0] * b, origin[1] + u[1] * a + v[1] * b],
      u, v, halfU: bw * dx / 2, halfV: bh * dy / 2,
    });
    for (let y = by; y < by + bh; y++) mask.fill(0, y * nx + bx, y * nx + bx + bw);
    covered += best;
  }
  return wings.length > 1 && covered >= 0.82 * occupied ? wings : undefined;
}
