import { mulberry32 } from '../world/props-mesher';
import { SPRAY, TREE_ATLAS_LAYERS, TREE_DETAIL } from './tree-detail';

/** Twig silhouettes with local brightness in red and coverage in green.
 * Premultiplied brightness keeps filtered cutout edges from darkening. */
export function treeTexturePixels(): Uint8Array<ArrayBuffer> {
  const n = TREE_DETAIL.size;
  const data = new Uint8Array(2 * n * n * TREE_ATLAS_LAYERS);
  const random = mulberry32(7183);
  const ctx = new OffscreenCanvas(n, n).getContext('2d')!;
  ctx.lineCap = 'round';
  const saveLayer = (layer: number) => {
    const rgba = ctx.getImageData(0, 0, n, n).data;
    const start = layer * n * n * 2;
    for (let i = 0, j = start; i < rgba.length; i += 4, j += 2) {
      data[j] = (rgba[i] * rgba[i + 3]) / 255;
      data[j + 1] = rgba[i + 3];
    }
  };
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
    saveLayer(layer);
  }
  // Periodic longitudinal ridges broken into fine, irregular bark plates.
  const offset = SPRAY.BARK * n * n * 2,
    tau = Math.PI * 2;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x * tau) / n,
        v = (y * tau) / n;
      const grain = u + 0.043 * Math.sin(3 * u + v) + 0.014 * Math.sin(11 * u - 3 * v);
      const ridge = Math.abs(Math.sin(7 * grain + 0.48 * Math.sin(5 * u + 2 * v)));
      const crack = Math.abs(Math.sin(25 * grain + 0.73 * Math.sin(12 * u + 6 * v)));
      const value = 0.34 + 0.5 * ridge + 0.24 * crack + random() * 0.3;
      const at = offset + 2 * (y * n + x);
      data[at] = 165 * value;
      data[at + 1] = 255;
    }

  // Overlapping sprays in one cutout approximate a volume of leaves on each
  // pair of middle-distance cards. Leave gaps at the perimeter of each cluster.
  for (const layer of [SPRAY.LEAF_CLUMP, SPRAY.NEEDLE_CLUMP]) {
    ctx.clearRect(0, 0, n, n);
    const broad = layer === SPRAY.LEAF_CLUMP;
    for (let i = 0; i < 15; i++) {
      const a = i * 2.399963;
      const orbit = 0.31 * Math.sqrt(i / 14) * (0.83 + 0.17 * random());
      const x = 0.50 + Math.cos(a) * orbit;
      const y = 0.50 + Math.sin(a) * orbit;
      const cluster = 0.109 + 0.042 * random();
      const tone = 0.77 + 0.24 * random();
      // Keep a solid core so the silhouette holds together when mipmapped.
      ctx.fillStyle = `rgb(${Math.round(141 * tone)},0,0)`;
      ctx.beginPath();
      for (let k = 0; k < 20; k++) {
        const turn = (k * tau) / 20;
        const radius = cluster * (0.63 + 0.23 * random());
        const px = (x + radius * Math.cos(turn)) * n;
        const py = (y + radius * Math.sin(turn)) * n;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      for (let j = 0; j < 180; j++) {
        const b = tau * random();
        const spread = cluster * Math.sqrt(random());
        const lx = x + spread * Math.cos(b);
        const ly = y + spread * Math.sin(b);
        const leaf = (0.007 + 0.016 * random()) * (1 - 0.33 * spread / cluster);
        const light = tone * (0.71 + 0.5 * random());
        ctx.fillStyle = `rgb(${Math.round(165 * light)},0,0)`;
        ctx.beginPath();
        ctx.ellipse(lx * n, ly * n, leaf * n, leaf * n * (broad ? 0.59 : 0.24), b + a, 0, tau);
        ctx.fill();
      }
    }
    saveLayer(layer);
  }
  // A short shoot with overlapping five-lobed grape leaves and pale radial veins.
  ctx.clearRect(0, 0, n, n);
  line(0.5, 0, 0.5, 0.82, 4, 0.57);
  for (let i = 0; i < 7; i++) {
    const side = i % 2 ? -1 : 1;
    const h = 0.06 + i * 0.105;
    const x = i === 6 ? 0.5 : 0.5 + side * (0.16 + random() * 0.09);
    const y = h + 0.1;
    line(0.5, h, x, y, 3, 0.66);
    ctx.save();
    ctx.translate(x * n, y * n);
    ctx.rotate(i === 6 ? 0 : -side * (0.65 + random() * 0.7));
    const size = n * (0.18 + 0.04 * random());
    ctx.scale(size, size);
    const light = 119 + 55 * random() + i * 4;
    ctx.fillStyle = `rgb(${light},0,0)`;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    for (let j = 0; j <= 60; j++) {
      const a = (j / 60 - 0.5) * 5.16;
      const radius = (0.77 + 0.2 * Math.cos(6 * a) + (j % 2) * 0.09) * (1 - 0.19 * Math.abs(a));
      ctx.lineTo(Math.sin(a) * radius, Math.cos(a) * radius);
    }
    ctx.fill();
    ctx.strokeStyle = `rgb(${light + 43},0,0)`;
    ctx.lineWidth = 0.023;
    ctx.beginPath();
    for (let j = -2; j <= 2; j++) {
      const r = 0.84 - 0.16 * Math.abs(j);
      ctx.moveTo(0, 0);
      ctx.lineTo(r * Math.sin(j * 1.04), r * Math.cos(j * 1.04));
    }
    ctx.stroke();
    ctx.restore();
  }
  saveLayer(SPRAY.VINE);
  // Bake the same shoots into a clump for the middle distance.
  const shoot = ctx.canvas.transferToImageBitmap();
  for (let i = 0; i < 3; i++) {
    const x = (i + 0.5) / 3;
    const h = 0.7 + 0.23 * random();
    line(x, 0.05, x, h, 3, 0.58);
    for (let k = 0; k < 6; k++) {
      ctx.save();
      ctx.translate(x * n, n * (0.09 + k * h / 6));
      ctx.rotate((k % 2 ? 1 : -1) * (0.23 + random() * 1.85));
      ctx.drawImage(shoot, -n * 0.21, 0, n * 0.42, n * 0.27);
      ctx.restore();
    }
  }
  shoot.close();
  saveLayer(SPRAY.VINE_CLUMP);
  return data;
}
