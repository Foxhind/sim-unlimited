import { aircraftMesh, type AircraftConfig } from '../flight/aircraft';

/** Orthographic silhouette of the selected airframe, including the current stores. */
export function airframe(canvas: HTMLCanvasElement, cfg: AircraftConfig): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { vertices: v, joint, joints } = aircraftMesh(cfg);
  const points: [number, number][] = [];
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < v.length; i += 6) {
    // The rest mesh has its retractable landing gear extended.
    if (joints[joint[i / 6] - 1]?.show?.signal === 'gear_leg') continue;
    const x = -v[i + 2];
    const y = -v[i + 1] * 0.93 + v[i] * 0.37;
    points.push([x, y]);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const scale = 640 / Math.max(right - left, bottom - top);
  canvas.width = Math.ceil((right - left) * scale) + 4;
  canvas.height = Math.ceil((bottom - top) * scale) + 4;
  ctx.fillStyle = ctx.strokeStyle = '#211331';
  ctx.lineJoin = 'round';
  for (let i = 0; i < points.length; i += 3) {
    ctx.beginPath();
    for (let j = i; j < i + 3; j++) {
      const [x, y] = points[j];
      ctx.lineTo(2 + (x - left) * scale, 2 + (y - top) * scale);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

/** A fixed pixel-art landscape, drawn once and scaled with the viewport. */
export function evening(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width = 640, h = canvas.height = 360;
  let seed = 93;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const rect = (x: number, y: number, width: number, height: number, colour: string) => {
    ctx.fillStyle = colour;
    ctx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(width), Math.ceil(height));
  };
  const sky = ctx.createLinearGradient(0, 0, 0, 211);
  ['#191435', '#34205b', '#763579', '#d65279', '#ff8767', '#ffd084'].forEach((c, i) => sky.addColorStop(i / 5, c));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 110; i++) rect(random() * w, random() * 97, 1, 1, '#ffe4d58a');
  const glow = ctx.createRadialGradient(441, 153, 44, 441, 153, 152);
  glow.addColorStop(0, '#fff48299');
  glow.addColorStop(1, '#ff616100');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, 210);
  for (let i = 0; i < 35; i++) {
    const x = random() * w, y = 93 + random() * 99;
    for (let j = 0; j < 5; j++) rect(x + random() * 34, y + random() * 6, random() * 53, 1 + random(), '#ffab892e');
  }
  for (let y = -56; y <= 56; y++) {
    if (y > 10 && y % 7 < (y - 6) / 9) continue;
    const r = Math.round(Math.sqrt(56 ** 2 - y ** 2));
    rect(441 - r, 153 + y, 2 * r, 1, y < 1 ? '#fff6af' : '#ffe191');
  }
  rect(0, 210, w, 150, '#713c70');
  for (let i = 0; i < 400; i++) {
    const y = random() * 70;
    rect(random() * w, 210 + y, random() * 36, 1, '#ff796335');
    rect(441 + (random() - 0.6) * (74 - y), 210 + y, random() * 20, 1, '#ffbd795b');
  }
  const ridge = (heights: number[], floor: number, colour: string, near = false) => {
    for (let x = 0; x < w; x++) {
      const u = x / w * (heights.length - 1), i = Math.floor(u);
      const y = heights[i] + (u - i) * (heights[i + 1] - heights[i])
        + 2 * Math.sin(0.09 * x) + 1.5 * Math.sin(0.31 * x) + 2 * random();
      if (y >= floor) continue;
      rect(x, y, 1, floor - y, colour);
      if (near && random() < 0.3) {
        const size = random() * 16 + 3;
        for (let j = 0; j < size; j++) {
          const r = Math.floor(j * 0.2);
          rect(x - r, y - size + j, 2 * r + 1, 2, colour);
        }
      }
    }
  };
  ridge([142,160,131,157,153,181,161,180,187,176,198,189,205,193,187,162,181,151,147], 212, '#a55173');
  ridge([152,172,164,191,199,181,201,204,220,237,203,188,183,163], 220, '#6d3868');
  ridge([173,187,207,196,222,221,235,254,268,251,227,217,197], 237, '#412658');
  for (let i = 0; i < 260; i++) {
    const x = random() * w;
    if (x < 323 || x > 547) rect(x, 231 + random() * 6, random() * 2, 1, '#ffac78');
  }
  ridge([191,209,226,246,261,250,278,281,259,256,226], h, '#281b43');
  ridge([202,240,255,273,279,294,297,277,263,243], h, '#130f29', true);
}
