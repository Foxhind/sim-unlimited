import { mulberry32 } from '../world/props-mesher';
import { SPRAY, TREE_DETAIL } from './tree-detail';

/** Twig silhouettes with local brightness in red and coverage in alpha.
 * Premultiplied brightness keeps filtered cutout edges from darkening. */
export function treeTexturePixels(): Uint8Array<ArrayBuffer> {
  const n = TREE_DETAIL.size;
  const data = new Uint8Array(4 * n * n * (SPRAY.BARK + 1));
  const random = mulberry32(7183);
  const ctx = new OffscreenCanvas(n, n).getContext('2d')!;
  ctx.lineCap = 'round';
  const line = (x: number, y: number, a: number, b: number, width: number, light: number) => {
    ctx.strokeStyle = `rgb(${Math.round(165 * light)},0,0)`;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x * n, y * n);
    ctx.lineTo(a * n, b * n);
    ctx.stroke();
  };
  for (let layer = 0; layer < SPRAY.BARK; layer++) {
    ctx.clearRect(0, 0, n, n);
    const palm = layer === SPRAY.FROND,
      broad = layer === SPRAY.LEAVES;
    line(0.5, 0, 0.5, 0.94, palm ? 6 : 4, 0.56);
    const branches = palm ? 86 : 17;
    for (let i = 0; i < branches; i++) {
      const side = i % 2 ? 1 : -1;
      const t = i / branches;
      const y = t * (palm ? 0.92 : 0.78);
      const length = (palm ? 0.46 : 0.32) * (0.62 + 0.38 * random()) * Math.pow(1 - t, 0.4);
      const dx = side * length,
        dy = palm ? 0.07 : length * (0.32 + random() * 0.5);
      line(0.5, y, 0.5 + dx, y + dy, palm ? 3.6 : 2.5, palm ? 0.68 + 0.7 * random() : 0.64);
      if (palm) continue;
      const count = broad ? 14 : 22;
      for (let j = 0; j < count; j++) {
        const f = random(),
          x = 0.5 + f * dx,
          h = y + f * dy;
        const a = (random() - 0.35) * 2.2,
          len = (broad ? 0.098 : 0.14) * (0.5 + 0.65 * random());
        const ex = x + Math.sin(a) * side * len,
          ey = h + Math.cos(a) * len;
        const tone = 0.48 + random() * 0.84 + 0.17 * t;
        const w = broad ? len * 155 : layer === SPRAY.FIR ? 4.5 : 2.65;
        line(x, h, ex, ey, w, tone * (0.96 + 0.08 * random()));
        line(x, h, ex, ey, w * 0.23, tone * 1.15);
      }
    }
    const rgba = ctx.getImageData(0, 0, n, n).data;
    const start = layer * n * n * 4;
    for (let i = 0; i < rgba.length; i += 4) {
      data[start + i] = (rgba[i] * rgba[i + 3]) / 255;
      data[start + i + 3] = rgba[i + 3];
    }
  }
  // Periodic longitudinal ridges broken into fine, irregular bark plates.
  const offset = SPRAY.BARK * n * n * 4,
    tau = Math.PI * 2;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x * tau) / n,
        v = (y * tau) / n;
      const grain = u + 0.043 * Math.sin(3 * u + v) + 0.014 * Math.sin(11 * u - 3 * v);
      const ridge = Math.abs(Math.sin(7 * grain + 0.48 * Math.sin(5 * u + 2 * v)));
      const crack = Math.abs(Math.sin(25 * grain + 0.73 * Math.sin(12 * u + 6 * v)));
      const value = 0.34 + 0.5 * ridge + 0.24 * crack + random() * 0.3;
      const at = offset + 4 * (y * n + x);
      data[at] = 165 * value;
      data[at + 3] = 255;
    }
  return data;
}
