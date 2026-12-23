import { mulberry32, TREE, TREE_RADII } from '../world/props-mesher';

export const TREE_DETAIL = { full: 146, end: 208, stride: 10, size: 384 } as const;
export const SPRAY = { LEAVES: 0, NEEDLES: 1, FIR: 2, FROND: 3, BARK: 4 } as const;
export const SPRAY_LAYER = [SPRAY.FIR, SPRAY.LEAVES, SPRAY.NEEDLES, SPRAY.FIR, SPRAY.FROND];

type Point = [number, number, number];
const tau = Math.PI * 2;
const golden = 2.399963;
function step(p: Point, angle: number, r: number, rise: number): Point {
  return [p[0] + r * Math.cos(angle), p[1] + rise, p[2] + r * Math.sin(angle)];
}
function unit([x, y, z]: Point): Point {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
}
function cross(a: Point, b: Point): Point {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Unit-height branching models. The last three floats are UV and local light.
 * Branches and sprays share their attachment points in the tree's own frame. */
export function detailedTree(type: number): Float32Array {
  const random = mulberry32(991 + type);
  const out: number[] = [];
  const range = (a: number, b: number) => a + (b - a) * random();
  function wood(a: Point, b: Point, r: number, tip: number, sides = 5) {
    const dir: Point = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const axis = unit(dir);
    const u = unit(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]));
    const v = cross(axis, u);
    const repeat = Math.max(1, Math.round((tau * r) / 0.085));
    const length = Math.hypot(...dir) / 0.13;
    const vertex = (p: Point, radius: number, i: number, y: number) => {
      const t = (tau * i) / sides;
      const normal: Point = [0, 1, 2].map((k) => u[k] * Math.cos(t) + v[k] * Math.sin(t)) as Point;
      const scale = radius * (1 + 0.075 * Math.sin(3 * t + 0.8));
      out.push(
        p[0] + normal[0] * scale,
        p[1] + normal[1] * scale,
        p[2] + normal[2] * scale,
        ...normal,
        1,
        (repeat * i) / sides,
        y,
        0.73 + 0.25 * Math.min(1, Math.max(0, p[1] * 8)),
      );
    };
    for (let i = 0; i < sides; i++) {
      vertex(a, r, i, 0);
      vertex(a, r, i + 1, 0);
      vertex(b, tip, i, length);
      vertex(b, tip, i, length);
      vertex(a, r, i + 1, 0);
      vertex(b, tip, i + 1, length);
    }
  }

  // Two triangles across a twig. Tilt around the stem to break up parallel planes.
  function spray(a: Point, b: Point, width: number, roll: number, tone: number, v0 = 0, v1 = 1) {
    const axis = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const side = unit(cross([0, 1, 0], axis));
    const up = cross(axis, side);
    const across = side.map((s, k) => s * Math.cos(roll) + up[k] * Math.sin(roll)) as Point;
    const normal = cross(axis, across);
    const corner = (p: Point, x: number, y: number) => {
      const w = (x - 0.5) * width;
      out.push(p[0] + across[0] * w, p[1] + across[1] * w, p[2] + across[2] * w, ...normal, 0, x, y, tone * (0.6 + 0.55 * y));
    };
    corner(a, 0, v0);
    corner(b, 0, v1);
    corner(a, 1, v0);
    corner(a, 1, v0);
    corner(b, 0, v1);
    corner(b, 1, v1);
  }
  function tuft(root: Point, yaw: number, size: number, tone: number) {
    for (let j = 0; j < 9; j++) {
      const a = yaw + j * golden;
      const tilt = range(-0.47, 1.1);
      const len = size * range(0.72, 1.14);
      const tip = step(root, a, len * Math.cos(tilt), len * Math.sin(tilt));
      spray(root, tip, len * 1.12, range(-1.6, 1.6), tone * range(0.8, 1.13));
    }
  }
  const foot: Point = [0, -0.035, 0];
  if (type === TREE.PALM) {
    const heart: Point = [0.04, 0.84, 0];
    wood(foot, heart, 0.03, 0.019, 10);
    for (let i = 0; i < 20; i++) {
      const a = golden * i,
        r = 0.45 - 0.013 * i;
      const at = (t: number) => step(heart, a, r * t, t * (0.23 + 0.01 * i) - t * t * (0.47 - 0.01 * i));
      for (let j = 0; j < 5; j++)
        spray(at(j / 5), at((j + 1) / 5), 0.165, 0.22 * Math.sin(a), 0.78 + i * 0.018, j / 5, (j + 1) / 5);
    }
  } else if (type === TREE.SPRUCE || type === TREE.CYPRESS) {
    const slim = type === TREE.CYPRESS;
    wood(foot, [0, 0.99, 0], slim ? 0.014 : 0.022, 0.002, 8);
    for (let i = 0; i < 26; i++) {
      const h = 0.13 + 0.033 * i;
      const radius = (slim ? 0.104 : 0.36) * Math.pow(1 - h, slim ? 0.45 : 0.76);
      for (let j = 0; j < 7; j++) {
        const a = golden * i + (tau * j) / 7 + range(-0.2, 0.2);
        const root: Point = [0, h, 0];
        const reach = radius * range(0.79, 1.16);
        const rise = slim ? Math.min(0.19, 1 - h) : 0.028 - reach * range(0.13, 0.32);
        const end = step(root, a, reach, rise);
        const tone = range(0.68, 0.96) + h * 0.14;
        const width = slim ? 0.09 : radius * 0.62 + 0.029;
        spray(root, end, width, range(-0.8, 0.8), tone);
        // Lateral sprays break up the tiers and curl down around the stem.
        for (const sign of [-1, 1]) {
          const t = range(0.32, 0.54);
          const base = step(root, a, reach * t, rise * t);
          const tip = step(base, a + sign * 0.58, reach * 0.53, rise * 0.59 + range(-0.036, 0.018));
          spray(base, tip, width * 0.68, sign * range(0.33, 1.47), tone * 0.85);
        }
      }
    }
  } else {
    const pine = type === TREE.PINE;
    const fork: Point = [0.015, pine ? 0.48 : 0.235, 0.01];
    const crown: Point = [-0.008, pine ? 0.83 : 0.75, 0.015];
    const radius = pine ? 0.023 : 0.033;
    wood(foot, [0, 0.07, 0], radius * 1.6, radius, 12);
    const bend: Point = [-0.012, pine ? 0.3 : 0.16, 0.012];
    wood([0, 0.064, 0], bend, radius, radius * 0.89, 12);
    wood(step(bend, 0, 0, -0.005), fork, radius * 0.9, radius * 0.78, 12);
    wood(step(fork, 0, 0, -0.01), crown, radius * 0.81, 0.006, 9);
    for (let i = 0; i < 13; i++) {
      const a = i * golden + range(-0.19, 0.19);
      const t = i / 13;
      const root = fork.map((x, k) => x + (crown[k] - x) * t) as Point;
      const r = (pine ? 0.39 : 0.3) * range(0.82, 1.04) * Math.sqrt(1 - t * t);
      const height = (pine ? 0.74 + t * 0.14 : 0.43 + t * 0.44) + range(-0.035, 0.035);
      const elbow = step(root, a + range(-0.4, 0.4), r * 0.46, (height - root[1]) * range(0.32, 0.8));
      const knee = step(root, a + range(-0.52, 0.52), r * 0.17, (elbow[1] - root[1]) * range(0.32, 0.77));
      wood(root, knee, 0.014 * (1 - 0.32 * t), 0.01, 7);
      wood(knee, elbow, 0.01, 0.007, 6);
      if (i < 6) {
        const spur = step(knee, a + 1.1, 0.052, range(-0.02, 0.06));
        wood(knee, spur, 0.004, 0.0017, 4);
        wood(spur, step(spur, a, 0.031, 0.039), 0.0017, 0.0003, 3);
      }
      for (let j = -1; j <= 1; j++) {
        const turn = a + j * range(0.58, 0.96);
        const joint = step(elbow, turn, r * 0.25, (height - elbow[1]) * 0.55);
        wood(elbow, joint, 0.0065, 0.0038);
        for (const k of [-1, 1]) {
          const tip = step(joint, turn + k * 0.72, r * range(0.1, 0.29), height - joint[1] + range(-0.036, 0.038));
          wood(joint, tip, 0.0039, 0.0016, 4);
          tuft(tip, turn, pine ? 0.117 : 0.14, 0.86 + 0.22 * t);
        }
      }
    }
    tuft(crown, 0, 0.14, 1.1);
  }
  // Respect the same crown clearance used for roads and facades at placement.
  let spread = 0,
    height = 0;
  for (let i = 0; i < out.length; i += TREE_DETAIL.stride) {
    spread = Math.max(spread, Math.hypot(out[i], out[i + 2]));
    height = Math.max(height, out[i + 1]);
  }
  const fit = Math.min(1, TREE_RADII[type] / spread);
  for (let i = 0; i < out.length; i += TREE_DETAIL.stride) {
    out[i] *= fit;
    out[i + 1] /= height;
    out[i + 2] *= fit;
  }
  return new Float32Array(out);
}
