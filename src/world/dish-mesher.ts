import { colourOf, snowy, type RGB } from '../engine/palette';
import { taggedMaterialRamp } from './building-mesher';
import { SolidMesh } from './crane-mesher';
import { parseLength } from './osm-length';
import type { LonLat } from './osm-types';
import { compassDirection } from './roof-shapes';

type V3 = [number, number, number];
type XZ = [number, number];
type Tags = Record<string, string>;

const DISH_WHITE: RGB = [232, 232, 228];
const DISH_BACK: RGB = [194, 197, 199];
const STEEL: RGB = [153, 157, 157];
const DARK_STEEL: RGB = [110, 114, 118];
const CONCRETE: RGB = [179, 173, 161];
const COLOUR_KEYS = ['colour', 'color', 'building:colour', 'building:color'];

const SINK_M = 0.3;
const DISH_SIDES = 16;
const RING_T = [0, 0.25, 0.5, 0.75, 1] as const;
const ELEV_RAD = (42 * Math.PI) / 180;
const DEPTH_RATIO = 0.32;
const VERTEX_OFFSET_RATIO = 0.18;
const FOCUS_RATIO = 0.78;
const HEIGHT_TO_DIAMETER = 1.12;
const MIN_DIAMETER_M = 3;
const MAX_DIAMETER_M = 120;

function size(value: string | undefined): number | undefined {
  const m = parseLength(value);
  return m && Number.isFinite(m) && m > 0 ? m : undefined;
}

/** Resolve dish aperture diameter, overall height, and base min_height in metres. */
export function dishDimensions(tags: Tags, footprintDiameter?: number): { diameter: number; height: number; minHeight: number } {
  const taggedH = size(tags.height);
  let rawD = size(tags['telescope:diameter']) ?? size(tags.diameter) ?? size(tags.width)
    ?? (footprintDiameter && footprintDiameter > 0 ? footprintDiameter : undefined);
  if (rawD === undefined) {
    rawD = taggedH !== undefined ? taggedH / HEIGHT_TO_DIAMETER : (tags.man_made === 'telescope' ? 25 : 16);
  }
  const diameter = Math.max(MIN_DIAMETER_M, Math.min(MAX_DIAMETER_M, rawD));
  const height = taggedH ?? diameter * HEIGHT_TO_DIAMETER;
  const rawMin = size(tags.min_height);
  const minHeight = rawMin !== undefined && rawMin < height * 0.75 ? rawMin : 0;
  return { diameter, height, minHeight };
}

function dishForward(tags: Tags, at: LonLat): XZ {
  const dir = compassDirection(tags.direction);
  if (dir) return dir;
  const h = Math.sin(at[0] * 12.9898 + at[1] * 78.233) * 43758.5453;
  const az = (h - Math.floor(h)) * Math.PI * 2;
  return [Math.sin(az), -Math.cos(az)];
}

function pushCylinder(
  mesh: SolidMesh,
  cx: number,
  cz: number,
  y0: number,
  y1: number,
  r0: number,
  r1: number,
  sides: number,
  sideRamp: number,
  capRamp?: number,
): void {
  if (y1 <= y0 + 1e-4) return;
  const ring = (r: number, y: number, i: number): V3 => {
    const a = (i * 2 * Math.PI) / sides;
    return [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r];
  };
  for (let i = 0; i < sides; i++) {
    const am = ((i + 0.5) * 2 * Math.PI) / sides;
    const out: V3 = [Math.cos(am), 0, Math.sin(am)];
    mesh.face([ring(r0, y0, i), ring(r0, y0, i + 1), ring(r1, y1, i + 1), ring(r1, y1, i)], out, sideRamp);
    if (capRamp !== undefined && r1 > 1e-4) {
      mesh.face([[cx, y1, cz], ring(r1, y1, i + 1), ring(r1, y1, i)], [0, 1, 0], capRamp);
    }
  }
}

function pushDishDrum(
  mesh: SolidMesh,
  pt: (u: number, v: number, w: number) => V3,
  dir: (du: number, dv: number, dw: number) => V3,
  w0: number,
  w1: number,
  r0: number,
  r1: number,
  sides: number,
  sideRamp: number,
  frontCapRamp?: number,
  backCapRamp?: number,
): void {
  if (w1 <= w0 + 1e-4) return;
  const ring = (r: number, w: number, i: number): V3 => {
    const a = (i * 2 * Math.PI) / sides;
    return pt(Math.cos(a) * r, Math.sin(a) * r, w);
  };
  const c0 = pt(0, 0, w0);
  const c1 = pt(0, 0, w1);
  const fOut = dir(0, 0, 1);
  const bOut = dir(0, 0, -1);
  for (let i = 0; i < sides; i++) {
    const am = ((i + 0.5) * 2 * Math.PI) / sides;
    const out = dir(Math.cos(am), Math.sin(am), 0);
    mesh.face([ring(r0, w0, i), ring(r0, w0, i + 1), ring(r1, w1, i + 1), ring(r1, w1, i)], out, sideRamp);
    if (frontCapRamp !== undefined && r1 > 1e-4) {
      mesh.face([c1, ring(r1, w1, i), ring(r1, w1, i + 1)], fOut, frontCapRamp);
    }
    if (backCapRamp !== undefined && r0 > 1e-4) {
      mesh.face([c0, ring(r0, w0, i + 1), ring(r0, w0, i)], bOut, backCapRamp);
    }
  }
}

/** Build a classic large parabolic dish antenna (pedestal, turntable, A-frame yoke, reflector, and quadrupod feed). */
export function pushDishAntenna(
  mesh: SolidMesh,
  tags: Tags,
  at: LonLat,
  p: XZ,
  ground: number,
  footprintDiameter?: number,
  low = ground,
): void {
  const [x, z] = p;
  const { diameter, height, minHeight } = dishDimensions(tags, footprintDiameter);
  const R = diameter / 2;
  const base = ground + minHeight;
  const foot = (minHeight > 0 ? base : low) - SINK_M;
  const depth = DEPTH_RATIO * R;
  const vertexOffset = VERTEX_OFFSET_RATIO * R;
  const cosE = Math.cos(ELEV_RAD);
  const sinE = Math.sin(ELEV_RAD);
  const topRimOffset = (vertexOffset + depth) * sinE + R * cosE;
  const pivotY = base + Math.max(height - topRimOffset, 0.78 * R);

  const [fx, fz] = dishForward(tags, at);
  const W: V3 = [fx * cosE, sinE, fz * cosE];
  const U: V3 = [-fz, 0, fx];
  const V: V3 = [-fx * sinE, cosE, -fz * sinE];

  const pt = (u: number, v: number, w: number): V3 => [
    x + U[0] * u + V[0] * v + W[0] * w,
    pivotY + U[1] * u + V[1] * v + W[1] * w,
    z + U[2] * u + V[2] * v + W[2] * w,
  ];
  const dir = (du: number, dv: number, dw: number): V3 => [
    U[0] * du + V[0] * dv + W[0] * dw,
    U[1] * du + V[1] * dv + W[1] * dw,
    U[2] * du + V[2] * dv + W[2] * dw,
  ];

  const dishRamp = taggedMaterialRamp(tags, COLOUR_KEYS, tags.material ?? tags['building:material'], 0.5) ?? colourOf(DISH_WHITE);
  const frontRamp = snowy(dishRamp);
  const backRamp = colourOf(DISH_BACK);
  const steelRamp = colourOf(STEEL);
  const darkRamp = colourOf(DARK_STEEL);
  const concreteRamp = colourOf(CONCRETE);

  // Pedestal foundation, central turret, and azimuth turntable
  const yokeH = Math.min(0.62 * R, Math.max(0.35 * R, (pivotY - base) * 0.55));
  const yokeBaseY = pivotY - yokeH;
  const ringTop = Math.min(yokeBaseY, base + Math.min(R * 0.18, 4.5));
  pushCylinder(mesh, x, z, foot, ringTop, R * 0.50, R * 0.48, 16, concreteRamp, snowy(concreteRamp));
  if (yokeBaseY > ringTop + 0.05) {
    pushCylinder(mesh, x, z, foot, yokeBaseY, R * 0.30, R * 0.24, 12, concreteRamp);
  }
  const deckThick = Math.min(0.08 * R, yokeH * 0.2);
  pushCylinder(mesh, x, z, yokeBaseY - deckThick, yokeBaseY + 0.04 * R, R * 0.42, R * 0.42, 12, steelRamp, snowy(steelRamp));

  // Twin A-frame yoke towers and trunnion axle
  const legT = Math.max(0.22, R * 0.085);
  mesh.beam(
    [x - U[0] * 0.38 * R, yokeBaseY + legT * 0.5, z - U[2] * 0.38 * R],
    [x + U[0] * 0.38 * R, yokeBaseY + legT * 0.5, z + U[2] * 0.38 * R],
    legT * 1.1,
    legT,
    steelRamp,
  );
  for (const s of [-1, 1] as const) {
    const ux = U[0] * s;
    const uz = U[2] * s;
    const topPt: V3 = [x + ux * 0.36 * R, pivotY, z + uz * 0.36 * R];
    const footF: V3 = [x + ux * 0.38 * R + fx * 0.24 * R, yokeBaseY, z + uz * 0.38 * R + fz * 0.24 * R];
    const footB: V3 = [x + ux * 0.38 * R - fx * 0.24 * R, yokeBaseY, z + uz * 0.38 * R - fz * 0.24 * R];
    mesh.beam(footF, topPt, legT, legT, steelRamp);
    mesh.beam(footB, topPt, legT, legT, steelRamp);
    const midF: V3 = [(footF[0] + topPt[0]) / 2, (footF[1] + topPt[1]) / 2, (footF[2] + topPt[2]) / 2];
    const midB: V3 = [(footB[0] + topPt[0]) / 2, (footB[1] + topPt[1]) / 2, (footB[2] + topPt[2]) / 2];
    mesh.beam(midF, midB, legT * 0.75, legT * 0.75, steelRamp);
  }
  const axleT = Math.max(0.24, R * 0.10);
  mesh.beam(pt(-0.40 * R, 0, 0), pt(0.40 * R, 0, 0), axleT, axleT, darkRamp, [0, 1, 0]);

  // Elevation backing hub and rear counterweight
  mesh.beam(pt(0, 0, -0.14 * R), pt(0, 0, 0.08 * R), 0.34 * R, 0.28 * R, steelRamp, V);
  mesh.beam(pt(0, 0, -0.34 * R), pt(0, 0, -0.14 * R), 0.38 * R, 0.24 * R, darkRamp, V);

  // Solid closed parabolic dish reflector
  const frontW = (t: number) => vertexOffset + depth * t * t;
  const backW = (t: number) => frontW(t) - R * (0.045 + 0.095 * (1 - t * t));
  const ringPt = (t: number, wFn: (t: number) => number, i: number): V3 => {
    const a = (i * 2 * Math.PI) / DISH_SIDES;
    return pt(Math.cos(a) * R * t, Math.sin(a) * R * t, wFn(t));
  };

  const frontApex = pt(0, 0, frontW(0));
  const backApex = pt(0, 0, backW(0));
  for (let b = 0; b + 1 < RING_T.length; b++) {
    const t0 = RING_T[b];
    const t1 = RING_T[b + 1];
    const tm = (t0 + t1) / 2;
    for (let i = 0; i < DISH_SIDES; i++) {
      const am = ((i + 0.5) * 2 * Math.PI) / DISH_SIDES;
      const cm = Math.cos(am);
      const sm = Math.sin(am);
      const fOut = dir(-2 * DEPTH_RATIO * tm * cm, -2 * DEPTH_RATIO * tm * sm, 1);
      const bOut = dir(2 * (DEPTH_RATIO + 0.095) * tm * cm, 2 * (DEPTH_RATIO + 0.095) * tm * sm, -1);
      if (t0 === 0) {
        mesh.face([frontApex, ringPt(t1, frontW, i + 1), ringPt(t1, frontW, i)], fOut, frontRamp);
        mesh.face([backApex, ringPt(t1, backW, i), ringPt(t1, backW, i + 1)], bOut, backRamp);
      } else {
        mesh.face(
          [ringPt(t0, frontW, i), ringPt(t0, frontW, i + 1), ringPt(t1, frontW, i + 1), ringPt(t1, frontW, i)],
          fOut,
          frontRamp,
        );
        mesh.face(
          [ringPt(t0, backW, i), ringPt(t1, backW, i), ringPt(t1, backW, i + 1), ringPt(t0, backW, i + 1)],
          bOut,
          backRamp,
        );
      }
    }
  }
  for (let i = 0; i < DISH_SIDES; i++) {
    const am = ((i + 0.5) * 2 * Math.PI) / DISH_SIDES;
    mesh.face(
      [ringPt(1, frontW, i), ringPt(1, frontW, i + 1), ringPt(1, backW, i + 1), ringPt(1, backW, i)],
      dir(Math.cos(am), Math.sin(am), 0),
      backRamp,
    );
  }

  // Radial backing ribs and backing ring girder
  const ribW = Math.max(0.16, R * 0.032);
  const ribH = Math.max(0.22, R * 0.055);
  const ribAt = (k: number, t: number): V3 => {
    const a = (k * Math.PI) / 4;
    return pt(Math.cos(a) * R * t, Math.sin(a) * R * t, backW(t) - ribH * 0.35);
  };
  for (let k = 0; k < 8; k++) {
    mesh.beam(ribAt(k, 0.14), ribAt(k, 0.90), ribW, ribH, steelRamp, W);
    mesh.beam(ribAt(k, 0.52), ribAt((k + 1) % 8, 0.52), ribW * 0.85, ribH * 0.85, steelRamp, W);
  }

  // Central Cassegrain vertex hub cone and quadrupod focal feed pod
  pushDishDrum(mesh, pt, dir, frontW(0) - 0.01 * R, frontW(0) + 0.14 * R, 0.10 * R, 0.04 * R, 8, darkRamp, steelRamp);
  const focusW = vertexOffset + FOCUS_RATIO * R;
  pushDishDrum(mesh, pt, dir, focusW - 0.05 * R, focusW + 0.09 * R, 0.095 * R, 0.065 * R, 8, darkRamp, dishRamp, darkRamp);
  const strutT = Math.max(0.12, R * 0.024);
  for (let k = 0; k < 4; k++) {
    const a = ((k + 0.5) * Math.PI) / 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    mesh.beam(
      pt(0.62 * R * c, 0.62 * R * s, frontW(0.62)),
      pt(0.075 * R * c, 0.075 * R * s, focusW + 0.02 * R),
      strutT,
      strutT,
      steelRamp,
    );
  }
}
