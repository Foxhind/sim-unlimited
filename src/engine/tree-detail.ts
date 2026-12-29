import { VINE } from '../world/landuse-mesher';
import { CHRISTMAS_BULBS, CHRISTMAS_TREE, INSTANCE, mulberry32, TREE, TREE_RADII, TREE_VERTEX_FLOATS } from '../world/props-mesher';

export const TREE_DETAIL = {
  full: 146, end: 208, middleFull: 350, middleEnd: 465, proxyStart: 1250, proxyEnd: 1500, stride: 10, size: 384,
} as const;
// Short orchard trees reach the same angular size sooner. Keep the close-up
// model at least halfway out and leave the distant transition unchanged.
export const TREE_BRANCH_RANGE = { referenceHeight: 8, minScale: 0.5 } as const;
/** Short trellises and shrubs switch to simpler foliage sooner than trees. */
export function texturedRange(type: number, scale: number): number {
  return type === INSTANCE.VINE || type === TREE.SHRUB ? scale * 0.6 : scale;
}
export const TREE_LOD = { original: 0, proxy: 1, low: 2, middle: 3, near: 4 } as const;
export const TREE_TILE = { sprays: 1, low: 2, proxy: 4 } as const;

/** Skip whole draw passes when a tile's distance interval is outside a level. */
export function treeTileLevels(near: number, far: number, scale: number): number {
  return (near <= TREE_DETAIL.middleEnd * scale ? TREE_TILE.sprays : 0)
    | (near <= TREE_DETAIL.proxyEnd * scale ? TREE_TILE.low : 0)
    | (far >= TREE_DETAIL.proxyStart * scale ? TREE_TILE.proxy : 0);
}
export const SPRAY = { LEAVES: 0, NEEDLES: 1, FIR: 2, FROND: 3, BARK: 4, LEAF_CLUMP: 5, NEEDLE_CLUMP: 6, VINE: 7, VINE_CLUMP: 8 } as const;
export const TREE_ATLAS_LAYERS = SPRAY.VINE_CLUMP + 1;
export const SPRAY_LAYER: number[] = [SPRAY.FIR, SPRAY.LEAVES, SPRAY.NEEDLES, SPRAY.FIR, SPRAY.FROND];
export const MIDDLE_SPRAY_LAYER: number[] = [SPRAY.NEEDLE_CLUMP, SPRAY.LEAF_CLUMP, SPRAY.NEEDLE_CLUMP, SPRAY.NEEDLE_CLUMP, SPRAY.FROND];
SPRAY_LAYER[TREE.SHRUB] = SPRAY.LEAVES;
MIDDLE_SPRAY_LAYER[TREE.SHRUB] = SPRAY.LEAF_CLUMP;
SPRAY_LAYER[INSTANCE.VINE] = SPRAY.VINE;
MIDDLE_SPRAY_LAYER[INSTANCE.VINE] = SPRAY.VINE_CLUMP;
SPRAY_LAYER[INSTANCE.CHRISTMAS_TREE] = SPRAY.FIR;
MIDDLE_SPRAY_LAYER[INSTANCE.CHRISTMAS_TREE] = SPRAY.NEEDLE_CLUMP;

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

/** Unit-height models with individual sprays up close and textured clumps at middle distance.
 * The last three floats are UV and local light. */
export function detailedTree(instance: number, level: 'near' | 'middle' = 'near'): Float32Array {
  const christmas = instance === INSTANCE.CHRISTMAS_TREE;
  const type = christmas ? TREE.SPRUCE : instance;
  const random = mulberry32(991 + type);
  const out: number[] = [];
  const range = (a: number, b: number) => a + (b - a) * random();
  function wood(a: Point, b: Point, r: number, tip: number, sides = 5, part = 1) {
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
        part,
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
  function clump(at: Point, yaw: number, width: number, height: number, tone: number) {
    // Tilt the two cards differently to keep the clump visible from above and from the side.
    for (let i = 0; i < 2; i++) {
      const angle = yaw + i * 1.93;
      const tilt = i === 0 ? 1.32 : 0.39;
      const across = Math.cos(tilt) * height * 0.5;
      const rise = Math.sin(tilt) * height * 0.5;
      spray(step(at, angle, -across, -rise), step(at, angle, across, rise), width, i * 0.31, tone);
    }
  }

  // Two triangles across a twig. Tilt around the stem to break up parallel planes.
  function spray(a: Point, b: Point, width: number, roll: number, tone: number, v0 = 0, v1 = 1) {
    const axis = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const side = unit(cross([0, 1, 0], axis));
    const up = cross(axis, side);
    const across = side.map((s, k) => s * Math.cos(roll) + up[k] * Math.sin(roll)) as Point;
    // Both triangles of a shoot take the same light from the outside of the row.
    const normal = instance === INSTANCE.VINE ? unit([0, 0.48, a[2] + b[2]]) : cross(axis, across);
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
  if (instance === INSTANCE.VINE) {
    // One bay in metres. The vertex shader fits it between two posts on the slope.
    const half = VINE.span / 2;
    const near = level === 'near';
    for (const sign of [-1, 1]) {
      // Adjacent half-posts meet at the bay boundary and share a flat top.
      const x = sign * (half - 0.024);
      wood([x, -0.18, 0], [x, VINE.height, 0], 0.049, 0.046, near ? 6 : 3);
      if (near) {
        const corner = (dx: number, z: number) =>
          out.push(x + dx, VINE.height, z, 0, 1, 0, 1, dx * 6, z * 6, 1);
        for (const side of [-1, 1]) {
          corner(-0.04, 0.04);
          corner(0.04, -0.04);
          corner(side * 0.04, side * 0.04);
        }
      }
    }
    if (near) {
      for (const y of [0.69, 1.07, 1.47]) wood([-half, y, 0], [half, y, 0], 0.006, 0.006, 3, VINE.wirePart);
    }
    for (const x of [-1.5, 0, 1.5]) {
      const root: Point = [x + range(-0.12, 0.12), -0.16, 0];
      const fork: Point = [x, 0.66, 0];
      if (!near) {
        wood(root, fork, 0.044, 0.032, 3);
        // Stagger the shoots and break the skyline, even when viewed along the wires.
        for (const side of [-1, 1]) {
          for (const dx of [-0.48, 0, 0.48]) {
            const base: Point = [x + dx, range(0.52, 0.71), side * 0.13];
            const tip: Point = [x + dx + range(-0.1, 0.1), range(1.48, 1.85), side * range(0.16, 0.28)];
            spray(base, tip, 0.68, range(-0.69, 0.69), range(0.74, 0.9));
          }
        }
        spray([x, 1.29, -0.41], [x, 1.48, 0.41], 1.5, 0, 0.84);
        continue;
      }
      const knee: Point = [x + range(-0.13, 0.13), 0.38, 0.035];
      wood(root, knee, 0.052, 0.034);
      wood(knee, fork, 0.037, 0.026);
      for (const sign of [-1, 1]) {
        const arm: Point = [x + sign * 0.6, 0.7, 0];
        wood(fork, arm, 0.026, 0.012, 4);
        for (let j = 0; j < 3; j++) {
          const stem: Point = [x + sign * (0.09 + 0.245 * j), 0.68, 0];
          const tip: Point = [stem[0] + range(-0.1, 0.1), range(1.37, 1.75), range(-0.08, 0.08)];
          wood(stem, tip, 0.012, 0.005, 3);
          for (let k = 0; k < 8; k++) {
            const t = (k + 0.3) / 8;
            const base = stem.map((v, i) => v + (tip[i] - v) * t) as Point;
            const side = k % 2 ? 1 : -1;
            const end: Point = [base[0] + range(-0.18, 0.18), base[1] + range(-0.21, 0.31), side * range(0.22, 0.41)];
            spray(base, end, range(0.43, 0.58), range(-1.32, 1.32), range(0.76, 1.08) + t * 0.12);
          }
        }
      }
    }
    // Keep every leaf inside the clearance envelope used during placement.
    for (let i = 0; i < out.length; i += TREE_DETAIL.stride) {
      out[i] = Math.max(-half, Math.min(half, out[i]));
      out[i + 2] = Math.max(-VINE.halfWidth, Math.min(VINE.halfWidth, out[i + 2]));
    }
    return new Float32Array(out);
  }

  const foot: Point = [0, -0.035, 0];
  if (type === TREE.SHRUB) {
    // Fill the base first so the uphill side can sink into a steep slope.
    for (let i = 0; i < 4; i++) {
      const angle = i * tau / 4;
      const base = step(foot, angle, 0.21, 0.12);
      if (level === 'middle') clump(base, angle, 0.67, 0.62, 0.7);
      else tuft(base, angle, 0.34, 0.7);
    }
    // Layer the outer foliage into an uneven dome.
    for (let i = 0; i < 16; i++) {
      const angle = i * golden;
      const t = i / 15;
      const radius = 0.5 * Math.sqrt(1 - t) * range(0.84, 1.1);
      const at = step(foot, angle, radius, 0.18 + 0.56 * t);
      const tone = range(0.72, 0.93) + 0.18 * t;
      if (level === 'middle') clump(at, angle, 0.78, 0.73, tone);
      else tuft(at, angle, 0.39, tone);
    }
  } else if (type === TREE.PALM) {
    const heart: Point = [0.04, 0.84, 0];
    const middle = level === 'middle';
    wood(foot, heart, 0.03, 0.019, middle ? 5 : 10);
    const span = middle ? 3 : 5;
    for (let i = 0; i < 20; i += middle ? 2 : 1) {
      const a = golden * i,
        r = 0.45 - 0.013 * i;
      const at = (t: number) => step(heart, a, r * t, t * (0.23 + 0.01 * i) - t * t * (0.47 - 0.01 * i));
      for (let j = 0; j < span; j++)
        spray(at(j / span), at((j + 1) / span), 0.165, 0.22 * Math.sin(a), 0.78 + i * 0.018, j / span, (j + 1) / span);
    }
  } else if (level === 'middle') {
    const slim = type === TREE.CYPRESS;
    const pine = type === TREE.PINE;
    if (slim || type === TREE.SPRUCE) {
      wood(foot, [0, 0.90, 0], slim ? 0.014 : 0.022, 0.004, 5);
      for (let i = 0; i < 8; i++) {
        const h = 0.19 + 0.099 * i;
        const radius = (slim ? 0.11 : 0.35) * Math.pow(1 - h, slim ? 0.45 : 0.74);
        for (let j = 0; j < 3; j++) {
          const a = i * golden + (j * tau) / 3;
          const at = step([0, h, 0], a, radius * 0.58, range(-0.024, 0.024));
          clump(at, a, radius * 1.3 + 0.02, slim ? 0.24 : 0.13 + 0.19 * radius, range(0.81, 1.04));
        }
      }
    } else {
      wood(foot, [0, pine ? 0.90 : 0.70, 0], pine ? 0.028 : 0.038, 0.014, 5);
      for (let i = 0; i < 3; i++) {
        const count = [6, 5, 3][i];
        const radius = (pine ? [0.30, 0.23, 0.07] : [0.22, 0.20, 0.095])[i];
        const y = (pine ? [0.77, 0.85, 0.91] : [0.50, 0.71, 0.87])[i];
        for (let j = 0; j < count; j++) {
          const a = i * golden + (j * tau) / count + range(-0.25, 0.25);
          const at = step([0, y, 0], a, radius * range(0.88, 1.09), range(-0.038, 0.035));
          clump(at, a, range(0.26, 0.35), pine ? 0.19 : 0.32, range(0.83, 1.07));
        }
      }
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
  const radius = christmas ? CHRISTMAS_TREE.RADIUS : TREE_RADII[type];
  const fit = christmas ? radius / spread : Math.min(1, radius / spread);
  for (let i = 0; i < out.length; i += TREE_DETAIL.stride) {
    out[i] *= fit;
    out[i + 1] /= height;
    out[i + 2] *= fit;
  }
  if (christmas) {
    for (let i = 0; i < CHRISTMAS_BULBS.length; i += TREE_VERTEX_FLOATS) {
      for (let k = 0; k < TREE_VERTEX_FLOATS; k++) out.push(CHRISTMAS_BULBS[i + k]);
      out.push(0, 0, 1);
    }
  }
  return new Float32Array(out);
}
