export const FOLIAGE_TEXTURE_SIZE = 256;
export const FOLIAGE_TEXTURE_PERIOD_M = 4;

// Layer order is shared with the tree renderer. The longer leaflets are for palm fronds.
const STYLES = [
  { clusters: 96, leaves: 8, spread: 16, length: 16, width: 0.50, fan: 2.7 },
  { clusters: 85, leaves: 12, spread: 13, length: 16, width: 0.23, fan: 0.95 },
  { clusters: 60, leaves: 13, spread: 18, length: 24, width: 0.28, fan: 0.70 },
] as const;
export const FOLIAGE_TEXTURE_LAYERS = STYLES.length;

/** Tileable leaf relief in red, with leaf planes, veins and gaps in green. */
export function foliageTexturePixels(): Uint8Array<ArrayBuffer> {
  const size = FOLIAGE_TEXTURE_SIZE;
  const pixels = new Uint8Array(2 * size * size * STYLES.length);
  let state = 0x7ed04829;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (const [layer, style] of STYLES.entries()) {
    for (let cluster = 0; cluster < style.clusters; cluster++) {
      const cx = random() * size, cy = random() * size;
      const direction = random() * 2 * Math.PI;
      const clusterDepth = 0.32 + 0.58 * random();
      const dx = Math.cos(direction), dy = Math.sin(direction);
      for (let leaf = 0; leaf < style.leaves; leaf++) {
        const forward = (random() - 0.5) * style.spread * 2;
        const sideways = (random() - 0.5) * style.spread;
        const x = cx + dx * forward - dy * sideways;
        const y = cy + dy * forward + dx * sideways;
        const turn = direction + (leaf % 2 === 0 ? -1 : 1) * (0.22 + style.fan * random());
        const tx = Math.cos(turn), ty = Math.sin(turn);
        const length = style.length * (0.55 + 0.85 * random());
        const width = length * style.width * (0.78 + 0.37 * random());
        const tone = 0.45 + 0.28 * random();
        const radius = 0.5 * length + 1;
        for (let py = Math.floor(y - radius); py <= Math.ceil(y + radius); py++) {
          for (let px = Math.floor(x - radius); px <= Math.ceil(x + radius); px++) {
            const sx = px + 0.5 - x, sy = py + 0.5 - y;
            const along = (sx * tx + sy * ty) / length + 0.5;
            if (along <= 0 || along >= 1) continue;
            const across = (sy * tx - sx * ty) / width;
            const outline = 1.8 * along * (1 - along);
            const coverage = Math.min(1, (outline - Math.abs(across)) * width + 0.45);
            if (coverage <= 0) continue;
            const ridge = 1 - Math.min(1, Math.abs(across) / outline);
            const height = Math.round(255 * coverage * Math.min(1, clusterDepth + ridge * 0.16));
            const at = 2 * (layer * size * size + (py & (size - 1)) * size + (px & (size - 1)));
            if (height <= pixels[at]) continue;
            const vein = Math.max(0, 1 - Math.abs(across) * width * 1.7);
            pixels[at] = height;
            pixels[at + 1] = Math.round(255 * coverage * (tone + 0.14 * ridge + 0.12 * across + 0.08 * vein));
          }
        }
      }
    }
  }
  return pixels;
}
