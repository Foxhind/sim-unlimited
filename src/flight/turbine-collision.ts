import { quat, vec3, type vec4 } from 'gl-matrix';
import { TURBINE_BLADE_SECTIONS, TURBINE_BLADE_STEP, TURBINE_BLADE_X, TURBINE_HUB, TURBINE_NACELLE, TURBINE_TOWER } from '../world/wind-turbine';
import { PART_IDS } from './aircraft';
import { hitSpheres } from './collision';
import type { FlightModel } from './model';

export interface TurbineCollider {
  x: number;
  y: number;
  z: number;
  hub: number;
  radius: number;
  phase: number;
}

export interface TurbineTile {
  offset: vec4;
  turbines: TurbineCollider[];
}

type Plane = [number, number, number, number];
type Axis = 0 | 1 | 2;

/** Plane for one side of a profile whose extent changes along an axis. */
function side(axis: Axis, from: number, to: number, across: Axis, sign: number, low: number, high: number): Plane {
  const slope = (high - low) / (to - from);
  const length = Math.hypot(1, slope);
  const plane: Plane = [0, 0, 0, (low - from * slope) / length];
  plane[axis] = -slope / length;
  plane[across] = sign / length;
  return plane;
}

const tower: Plane[] = [[0, -1, 0, TURBINE_TOWER.FOOT_DEPTH], [0, 1, 0, 1]];
{
  const { FOOT_DEPTH, FOOT_RADIUS, TOP_RADIUS, SIDES } = TURBINE_TOWER;
  const apothem = Math.cos(Math.PI / SIDES);
  const [horizontal, vertical, , distance] = side(1, -FOOT_DEPTH, 1, 0, 1, FOOT_RADIUS * apothem, TOP_RADIUS * apothem);
  for (let i = 0; i < SIDES; i++) {
    const azimuth = (i + 0.5) * 2 * Math.PI / SIDES;
    tower.push([horizontal * Math.cos(azimuth), vertical, horizontal * Math.sin(azimuth), distance]);
  }
}

const n = TURBINE_NACELLE;
const nacelle: Plane[] = [
  [-1, 0, 0, -n.X_MIN], [1, 0, 0, n.X_MAX], [0, -1, 0, -n.Y_MIN], [0, 1, 0, n.Y_MAX],
  [0, 0, -1, n.HALF_WIDTH], [0, 0, 1, n.HALF_WIDTH],
];
const h = TURBINE_HUB;
const spinner: Plane[] = [
  [-1, 0, 0, -h.BACK], [1, 0, 0, h.FRONT],
  side(0, h.BACK, h.FRONT, 1, 1, h.BACK_HALF, h.FRONT_HALF), side(0, h.BACK, h.FRONT, 1, -1, h.BACK_HALF, h.FRONT_HALF),
  side(0, h.BACK, h.FRONT, 2, 1, h.BACK_HALF, h.FRONT_HALF), side(0, h.BACK, h.FRONT, 2, -1, h.BACK_HALF, h.FRONT_HALF),
];
const blade: Plane[][] = TURBINE_BLADE_SECTIONS.slice(1).map((b, i) => {
  const a = TURBINE_BLADE_SECTIONS[i];
  return [
    [0, -1, 0, -a.span], [0, 1, 0, b.span],
    side(1, a.span, b.span, 0, -1, a.depth / 2 - TURBINE_BLADE_X, b.depth / 2 - TURBINE_BLADE_X),
    side(1, a.span, b.span, 0, 1, a.depth / 2 + TURBINE_BLADE_X, b.depth / 2 + TURBINE_BLADE_X),
    side(1, a.span, b.span, 2, -1, a.chord / 2 - a.sweep, b.chord / 2 - b.sweep),
    side(1, a.span, b.span, 2, 1, a.chord / 2 + a.sweep, b.chord / 2 + b.sweep),
  ];
});

/** Clip the moving sphere's centre segment against the solid's planes expanded by its radius. */
function clips(planes: Plane[], from: vec3, to: vec3, radius: number): boolean {
  let enter = 0, exit = 1;
  for (const [x, y, z, d] of planes) {
    const a = x * from[0] + y * from[1] + z * from[2] - d - radius;
    const b = x * to[0] + y * to[1] + z * to[2] - d - radius;
    if (a > 0 && b > 0) return false;
    if (a > 0) enter = Math.max(enter, a / (a - b));
    else if (b > 0) exit = Math.min(exit, a / (a - b));
    if (enter > exit) return false;
  }
  return true;
}

const a = vec3.create(), b = vec3.create();
const bladeA = vec3.create(), bladeB = vec3.create();

function unspin(out: vec3, p: vec3, angle: number): void {
  const c = Math.cos(angle), s = Math.sin(angle);
  vec3.set(out, p[0], c * p[1] + s * p[2], c * p[2] - s * p[1]);
}

/** Sweep a sphere in tile axes relative to the turbine's foot. `angle` is the rotor phase at the start of the step. */
export function strikesTurbine(from: vec3, to: vec3, sphere: number, hub: number, radius: number, yaw: number, angle: number, turn: number): boolean {
  if (clips(tower, vec3.scale(a, from, 1 / hub), vec3.scale(b, to, 1 / hub), sphere / hub)) return true;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  vec3.set(a, c * from[0] + s * from[2], from[1] - hub, c * from[2] - s * from[0]);
  vec3.set(b, c * to[0] + s * to[2], to[1] - hub, c * to[2] - s * to[0]);
  vec3.scale(a, a, 1 / radius);
  vec3.scale(b, b, 1 / radius);
  const padding = sphere / radius;
  if (clips(nacelle, a, b, padding)) return true;
  if (Math.min(a[0], b[0]) > h.FRONT + padding || Math.max(a[0], b[0]) < h.BACK - padding) return false;

  // In the spinning frame the segment curves. Bound its deviation from the chord over one step.
  const bend = Math.abs(turn) * Math.hypot(b[1] - a[1], b[2] - a[2]) / 4
    + turn * turn * Math.max(Math.hypot(a[1], a[2]), Math.hypot(b[1], b[2])) / 8;
  unspin(bladeA, a, angle);
  unspin(bladeB, b, angle + turn);
  if (clips(spinner, bladeA, bladeB, padding + bend)) return true;
  for (let i = 0; i < 3; i++) {
    if (i > 0) {
      unspin(bladeA, bladeA, TURBINE_BLADE_STEP);
      unspin(bladeB, bladeB, TURBINE_BLADE_STEP);
    }
    for (const section of blade) if (clips(section, bladeA, bladeB, padding + bend)) return true;
  }
  return false;
}

const from = vec3.create(), to = vec3.create(), impulse = vec3.create();
const designCg = [0, 0, 0];

/** Test the rendered turbine instances independently of the camera. A glancing strike can tear off an aircraft part. */
export function collideTurbines(model: FlightModel, previous: vec3, attitude: quat, tiles: Iterable<TurbineTile>, yaw: number, phase: number, turn: number): void {
  const airframe = hitSpheres(model.cfg);
  const reach = airframe.bound + vec3.distance(previous, model.pos) + vec3.length(model.bodyOffset(from, designCg));
  let damaged = 0;
  for (const { offset, turbines } of tiles) {
    const c = Math.cos(offset[3]), s = Math.sin(offset[3]);
    for (const turbine of turbines) {
      const x = offset[0] + c * turbine.x - s * turbine.z;
      const y = offset[1] + turbine.y;
      const z = offset[2] + s * turbine.x + c * turbine.z;
      const width = Math.max(turbine.hub * TURBINE_TOWER.FOOT_RADIUS, turbine.radius * 1.02) + reach;
      if (Math.abs(previous[0] - x) > width || Math.abs(previous[2] - z) > width ||
          previous[1] - y > turbine.hub + turbine.radius + reach || previous[1] - y < -turbine.hub * TURBINE_TOWER.FOOT_DEPTH - reach) continue;
      for (const sphere of airframe.spheres) {
        const part = sphere.part;
        const bit = part ? 1 << PART_IDS.indexOf(part) : 0;
        if (part && ((damaged & bit) || model.isLost(part))) continue;
        model.bodyOffset(from, sphere.pos);
        vec3.transformQuat(to, from, model.quat);
        vec3.transformQuat(from, from, attitude);
        const ax = from[0] + previous[0] - x, az = from[2] + previous[2] - z;
        const bx = to[0] + model.pos[0] - x, bz = to[2] + model.pos[2] - z;
        vec3.set(from, c * ax + s * az, from[1] + previous[1] - y, c * az - s * ax);
        vec3.set(to, c * bx + s * bz, to[1] + model.pos[1] - y, c * bz - s * bx);
        if (!strikesTurbine(from, to, sphere.r, turbine.hub, turbine.radius, yaw, phase + turbine.phase, turn)) continue;
        if (!part) return model.destroy('WIND TURBINE STRIKE');
        damaged |= bit;
      }
    }
  }
  if (damaged) {
    vec3.scale(impulse, model.vel, -0.04 * model.mass);
    for (let i = 0; i < PART_IDS.length; i++) if (damaged & (1 << i)) model.detach(PART_IDS[i], 'collision', impulse);
  }
}
