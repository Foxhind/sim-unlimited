import earcut from 'earcut';
import { colourOf, snowy } from '../engine/palette';
import type { BoardingBridgeOutline } from './boarding-bridges';
import { SolidMesh } from './crane-mesher';
import { parseLength } from './osm-length';
import type { LonLat } from './osm-types';
import type { XZ } from './roof-shapes';
import type { HeightSampler } from './terrain-source';

type V3 = [number, number, number];

// The outline supplies the horizontal geometry. These are modelling defaults for untagged heights.
const FLOOR_M = 3.7;
const CAB_DROP_M = 0.65;
const BODY_M = 2.65;
const WHEEL_R = 0.45;
const STEEL = colourOf([175, 184, 191]);
const ROOF = snowy(colourOf([193, 201, 206]));
const TRIM = colourOf([94, 107, 117]);
const GLASS = colourOf([67, 96, 113]);
const RUBBER = colourOf([40, 44, 47]);

const midway = ([x, z]: XZ, [u, v]: XZ): XZ => [(x + u) / 2, (z + v) / 2];

export function buildBoardingBridge(outline: BoardingBridgeOutline, tags: Record<string, string>, project: (at: LonLat) => XZ, ground: HeightSampler) {
  const mesh = new SolidMesh();
  const fixed = outline.fixed.map(project), tunnel = outline.tunnel.map(project), cab = outline.cab.map(project);
  const entry = outline.entry ?? midway(outline.fixed[0], outline.fixed[outline.fixed.length - 1]);
  const hingeAt = midway(outline.tunnel[0], outline.tunnel[outline.tunnel.length - 1]);
  const cabAt = midway(outline.cab[0], outline.cab[outline.cab.length - 1]);
  const a = midway(tunnel[0], tunnel[tunnel.length - 1]);
  const b = midway(cab[0], cab[cab.length - 1]);
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length < 1) return mesh;
  const dx = (b[0] - a[0]) / length, dz = (b[1] - a[1]) / length;
  const height = parseLength(tags.height);
  const min = parseLength(tags.min_height);
  const clearance = Math.max(0, min ?? (height === undefined ? FLOOR_M : height - BODY_M));
  const body = Math.max(0.3, height === undefined ? BODY_M : height - clearance);
  const drop = min === undefined ? Math.min(CAB_DROP_M, clearance / 4) : 0;
  const floor = ground(...entry) + clearance;
  const slope = ([x, z]: XZ) => floor - drop * Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / length));

  const shell = (ring: XZ[], floorAt: (p: XZ) => number, joints: number[], panels: boolean, faceRamp: number): void => {
    const point = ([x, z]: XZ, y: number): V3 => [x, y, z];
    const at = (i: number, y: number): V3 => point(ring[i], floorAt(ring[i]) + y);
    const triangles = earcut(ring.flat());
    for (let i = 0; i < triangles.length; i += 3) {
      const ids = triangles.slice(i, i + 3);
      mesh.face(ids.map((j) => at(j, 0)), [0, -1, 0], TRIM);
      mesh.face(ids.map((j) => at(j, body)), [0, 1, 0], ROOF);
    }
    const winding = ring.reduce((sum, [x, z], i) => {
      const [u, v] = ring[(i + 1) % ring.length];
      return sum + x * v - z * u;
    }, 0) > 0 ? 1 : -1;
    for (let i = 0; i < ring.length; i++) {
      if (joints.includes(i)) continue;
      const j = (i + 1) % ring.length, p = ring[i], q = ring[j];
      const edge = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (edge < 0.001) continue;
      const nx = winding * (q[1] - p[1]) / edge, nz = winding * (p[0] - q[0]) / edge;
      const out: V3 = [nx, 0, nz];
      mesh.face([at(i, 0), at(j, 0), at(j, 0.28), at(i, 0.28)], out, TRIM);
      mesh.face([at(i, 0.28), at(j, 0.28), at(j, body), at(i, body)], out, faceRamp);
      if (!panels || edge < 2.5 || body < 1.8) continue;
      const n = Math.round(edge / 2.1);
      const glass = (t: number, y: number): V3 => [p[0] + (q[0] - p[0]) * t + nx * 0.025,
        floorAt(p) + (floorAt(q) - floorAt(p)) * t + y, p[1] + (q[1] - p[1]) * t + nz * 0.025];
      for (let k = 0; k < n; k++) {
        const t0 = k / n + 0.09 / edge, t1 = (k + 1) / n - 0.09 / edge;
        const top = Math.min(2.3, body - 0.22);
        mesh.face([glass(t0, 0.9), glass(t1, 0.9), glass(t1, top), glass(t0, top)], out, GLASS);
      }
    }
  };
  // The matching cross-sections are open so the connected shells have one continuous exterior.
  const fixedJoints = [outline.fixed.indexOf(outline.tunnel[0])];
  if (outline.connected) fixedJoints.push(fixed.length - 1);
  shell(fixed, () => floor, fixedJoints, true, STEEL);
  shell(tunnel, slope, [outline.tunnel.indexOf(outline.cab[0]), tunnel.length - 1], false, STEEL);
  shell(cab, slope, [cab.length - 1], false, RUBBER);

  const along = (t: number, offset: number, y: number): V3 => [a[0] + dx * length * t - dz * offset, y, a[1] + dz * length * t + dx * offset];
  const hingeWidth = Math.hypot(tunnel[0][0] - tunnel[tunnel.length - 1][0], tunnel[0][1] - tunnel[tunnel.length - 1][1]);
  const t = 0.48;
  const jointY = floor - drop * t + body / 2;
  mesh.beam(along(t - 0.01, 0, jointY), along(t + 0.01, 0, jointY), hingeWidth + 0.14, body + 0.12, TRIM);

  // A fixed pedestal carries the terminal-side hinge. Two lift columns ride on the wheel bogie.
  const hingeGround = ground(...hingeAt);
  mesh.block(a[0], a[1], dx, dz, 0.9, 1.2, hingeGround - 0.15, floor, TRIM);
  const travel = 0.79;
  const wheelGround = ground(hingeAt[0] + (cabAt[0] - hingeAt[0]) * travel, hingeAt[1] + (cabAt[1] - hingeAt[1]) * travel);
  const axleY = wheelGround + WHEEL_R;
  mesh.beam(along(travel, -1.15, axleY), along(travel, 1.15, axleY), 0.42, 0.38, TRIM);
  for (const offset of [-0.82, 0.82]) {
    mesh.beam(along(travel, offset, axleY), along(travel, offset, floor - drop * travel), 0.36, 0.36, STEEL);
    const wheel = (side: number, i: number): V3 => {
      const angle = i * Math.PI / 6;
      return along(travel + Math.cos(angle) * WHEEL_R / length, offset + side * 0.19, axleY + Math.sin(angle) * WHEEL_R);
    };
    for (let i = 0; i < 12; i++) {
      const angle = (i + 0.5) * Math.PI / 6;
      mesh.face([wheel(-1, i), wheel(1, i), wheel(1, i + 1), wheel(-1, i + 1)],
        [dx * Math.cos(angle), Math.sin(angle), dz * Math.cos(angle)], RUBBER);
      for (const side of [-1, 1]) {
        mesh.face([along(travel, offset + side * 0.19, axleY), wheel(side, i), wheel(side, i + 1)],
          [-dz * side, 0, dx * side], RUBBER);
      }
    }
  }
  return mesh;
}
