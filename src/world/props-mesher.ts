import { colourOf, GLOW_SHIFT, PAYLOAD_MASK, RAMP, selfLit, snowy, streetLampRgb } from '../engine/palette';
import { AIRFIELD_EDGE_SETBACK_M, AIRFIELD_LIGHT_CENTER, AIRFIELD_LIGHT_EDGE, AIRFIELD_LIGHT_HEIGHT_M, AIRFIELD_LIGHT_INSET_SCALE, AIRFIELD_LIGHT_TAXI, AIRFIELD_LIGHT_TAXI_INSET, AIRFIELD_LIGHT_THRESHOLD } from './aeroway-lights';
import { latLonToEnu, tileBounds, tileCenter, tileLattice, type Tile, type TileBounds } from './geodesy';
import { clipTileData } from './clip';
import type { LonLat, OsmDetail, OsmLine, OsmPoint, OsmTileData } from './osm-types';
import { plantVines, VINE } from './landuse-mesher';
import { parseLength } from './osm-length';
import { pierWidth } from './pier-mesher';
import type { HedgeShrub } from './wall-mesher';
import type { HeightSampler } from './terrain-source';
import { treeClearance, type TreeRoadCover } from './tree-clearance';
import type { GroundCover } from './ground-cover';
import { aerowayWidth, isTunnel, isWaterArea } from './way-styles';
import { isWindTurbine, TURBINE_BLADE_SECTIONS, TURBINE_BLADE_STEP, TURBINE_BLADE_X, TURBINE_HUB, TURBINE_NACELLE, TURBINE_PART, TURBINE_TOWER, turbineDimensions } from './wind-turbine';

export interface PropsOptions {
  tile: Tile;
  detail: OsmDetail;
  data: OsmTileData;
  sampleHeight: HeightSampler;
  /** foliage ramp at a lon/lat (the land colour under the tree); default RAMP.FOREST */
  treeRamp?: (lon: number, lat: number) => number;
  /** scattered vegetation in woods, forests, scrub and parks × the game's density */
  treeDensity?: number;
  hedges?: readonly HedgeShrub[];
  roadCover?: TreeRoadCover & Partial<Pick<GroundCover, 'locate'>>;
}

/** trees of an OSM wood or forest (landuse=forest, natural=wood) */
export const FOREST = {
  /** one tree to this much of its area, m² */
  M2_PER_TREE: 450,
  /** at most this many trees in one area's piece of a tile */
  MAX_TREES: 2500,
} as const;

const PARK_DENSITY = 1 / 3;
const SCRUB = { M2_PER_SHRUB: 12, MAX_SHRUBS: 4000 } as const;

export interface PropsData {
  /** tree instances (TREE_STRIDE), sorted by type */
  trees: Float32Array;
  /** per light: x, y, z, palette index (stride 4) */
  lights: Float32Array;
  /** yachts moored in the marinas (MARINA): instances as `trees`, sailing yachts then motor yachts (after every other type) */
  yachts: Float32Array;
  /** Mapped Christmas trees (INSTANCE.CHRISTMAS_TREE). */
  christmasTrees: Float32Array;
  /** Trellis bays use the scale slot for longitudinal stretch and the width slot for end-to-end rise. */
  vines: Float32Array;
  /** Shrubs in mapped rows keep their spacing even when forests are thinned. */
  hedges: Float32Array;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function insideRing(lon: number, lat: number, ring: LonLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

type BoundedArea = TileBounds & { outer: LonLat[]; holes: LonLat[][] };
type TreeArea = BoundedArea & { tags: Record<string, string> };

function treeAreaBounds(outer: LonLat[]): TileBounds {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const [lon, lat] of outer) {
    west = Math.min(west, lon); east = Math.max(east, lon);
    south = Math.min(south, lat); north = Math.max(north, lat);
  }
  return { west, east, south, north };
}

function containsPoint(area: BoundedArea, lon: number, lat: number): boolean {
  return lon >= area.west && lon <= area.east && lat >= area.south && lat <= area.north &&
    insideRing(lon, lat, area.outer) && !area.holes.some((hole) => insideRing(lon, lat, hole));
}

function ringAreaM2(ring: LonLat[], cosLat: number): number {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    s += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  }
  return Math.abs(s / 2) * 111320 * 111320 * cosLat;
}

/**
 * Far trees are thinned: beyond NEAR_M a falling share of a tile's trees is drawn, down to KEEP at
 * FAR_M, and those left are widened by 1 / sqrt(share) (their height by its square root), so the
 * canopy covers the same ground with fewer of them. Widening is capped by the available crown clearance.
 * A tree's rank is its place in its type's shuffled run of instances. It is
 * drawn where the share at its distance exceeds its rank, growing over the last GROW of the share
 * (no popping). The shader does it per tree (shaders TREE_THIN_GLSL), the tile drawing only the
 * first share of each run at its nearest point (treeKeep).
 */
export const TREE_THIN = { NEAR_M: 500, FAR_M: 2000, KEEP: 0.25, GROW: 0.2 } as const;
const MAX_TREE_WIDTH_SCALE = 1 / Math.sqrt(TREE_THIN.KEEP);
/** Keep a mapped tree in place if at least half of its normal crown width fits. */
const MIN_MAPPED_TREE_WIDTH_SCALE = 0.5;
/** the share of the trees drawn `d` metres from the eye */
export function treeKeep(d: number): number {
  const t = Math.max(0, Math.min(1, (d - TREE_THIN.NEAR_M) / (TREE_THIN.FAR_M - TREE_THIN.NEAR_M)));
  return 1 + (TREE_THIN.KEEP - 1) * t;
}

/** shuffles the instances (TREE_STRIDE floats each) in place, the same way for the same seed */
function shuffleInstances(inst: number[], seed: number): void {
  const rng = mulberry32(seed);
  for (let i = inst.length / TREE_STRIDE - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    for (let k = 0; k < TREE_STRIDE; k++) {
      const a = i * TREE_STRIDE + k, b = j * TREE_STRIDE + k;
      const v = inst[a];
      inst[a] = inst[b];
      inst[b] = v;
    }
  }
}

/** tree silhouettes; the instance's type field picks one */
export const TREE = { SPRUCE: 0, BROADLEAF: 1, PINE: 2, CYPRESS: 3, PALM: 4, SHRUB: 5 } as const;
export const TREE_TYPES = 6;
/**
 * floats per instance (trees and the other instanced props: INSTANCE): x, y, z, scale (a tree's
 * height; 1 for a prop modelled in metres), colour payload, type, colour flags, yaw (radians: the
 * mesh's +x turns towards (cos yaw, sin yaw) in x, z), and maximum horizontal scale. The face colour
 * (palette.ts) is split in two floats, its low 24 bits and its flag byte, so a float holds each exactly.
 */
export const TREE_STRIDE = 9;
/** instanced props drawn with the trees, by their type (after the tree types) */
export const INSTANCE = { AC: TREE_TYPES, LAMP: TREE_TYPES + 1, SAILBOAT: TREE_TYPES + 2, MOTORBOAT: TREE_TYPES + 3, SIGNAL: TREE_TYPES + 4, TURBINE: TREE_TYPES + 5, CHRISTMAS_TREE: TREE_TYPES + 6, VINE: TREE_TYPES + 7, HEDGE: TREE_TYPES + 8 } as const;

/** appends one instance (TREE_STRIDE floats) */
export function pushInstance(out: number[], x: number, y: number, z: number, scale: number, packed: number, type: number, yaw: number, widthLimit = MAX_TREE_WIDTH_SCALE): void {
  out.push(x, y, z, scale, packed & PAYLOAD_MASK, type, packed >>> GLOW_SHIFT, yaw, widthLimit);
}

/** a deterministic yaw from a position (trees face every way, stable across rebuilds) */
function yawAt(x: number, z: number): number {
  const v = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return (v - Math.floor(v)) * Math.PI * 2;
}

/** One row per mapped turbine owned by the tile. The yaw and width slots carry rotor phase and radius/hub. */
export function turbineInstances(points: OsmPoint[], tile: Tile, heightAt: HeightSampler): Float32Array {
  const out: number[] = [];
  const center = tileCenter(tile);
  for (const { at: [lon, lat], tags } of points) {
    if (!isWindTurbine(tags)) continue;
    const y = heightAt(lon, lat);
    if (y === undefined || !Number.isFinite(y)) continue;
    const [x, north] = latLonToEnu(center, lat, lon, 0);
    const { hub, radius } = turbineDimensions(tags);
    pushInstance(out, x, y, -north, hub, RAMP.HULL_LIGHT, INSTANCE.TURBINE, yawAt(x, -north), radius / hub);
  }
  return new Float32Array(out);
}

/** the face colour of tree instance i (its first float) */
export function treeColour(trees: Float32Array, i: number): number {
  return ((trees[i + 6] << GLOW_SHIFT) | trees[i + 4]) >>> 0;
}

/** sets the face colour of tree instance i (its first float) */
export function setTreeColour(trees: Float32Array, i: number, packed: number): void {
  trees[i + 4] = packed & PAYLOAD_MASK;
  trees[i + 6] = packed >>> GLOW_SHIFT;
}
/** Position, normal (bulb centre for emissive faces), and part. */
export const TREE_VERTEX_FLOATS = 7;

type V3 = [number, number, number];

/** flat-shaded triangles of one silhouette at unit height; normals point away from `centre` (or up) */
class Shape {
  out: number[] = [];
  tri(a: V3, b: V3, c: V3, part: number, centre?: V3): void {
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    n = n.map((v) => v / len);
    const away = centre
      ? ((a[0] + b[0] + c[0]) / 3 - centre[0]) * n[0] + ((a[1] + b[1] + c[1]) / 3 - centre[1]) * n[1] + ((a[2] + b[2] + c[2]) / 3 - centre[2]) * n[2]
      : n[1];
    if (away < 0) n = n.map((v) => -v);
    for (const p of [a, b, c]) this.out.push(p[0], p[1], p[2], n[0], n[1], n[2], part);
  }
  /** a lathe: `profile` is [radius, y] from bottom to top (radius 0 = apex), `sides` around the axis */
  lathe(profile: [number, number][], sides: number, part: number, turn = 0): this {
    const ring = (r: number, y: number, k: number): V3 => {
      const t = turn + (k / sides) * Math.PI * 2;
      return [r * Math.cos(t), y, r * Math.sin(t)];
    };
    for (let i = 0; i + 1 < profile.length; i++) {
      const [r0, y0] = profile[i];
      const [r1, y1] = profile[i + 1];
      const centre: V3 = [0, (y0 + y1) / 2, 0];
      for (let k = 0; k < sides; k++) {
        const a0 = ring(r0, y0, k), b0 = ring(r0, y0, k + 1);
        const a1 = ring(r1, y1, k), b1 = ring(r1, y1, k + 1);
        if (r0 > 0) this.tri(a0, b0, a1, part, centre);
        if (r1 > 0) this.tri(b0, b1, a1, part, centre);
      }
    }
    return this;
  }
  /** an axis-aligned box (all six faces) */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, part: number): this {
    return this.hull((i) => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0], part);
  }
  /** a box of corners v(0..7), bit 0, 1, 2 picking one end of each of its three edge directions */
  hull(v: (i: number) => V3, part: number): this {
    const p = [0, 1, 2, 3, 4, 5, 6, 7].map(v);
    const c: V3 = [0, 1, 2].map((k) => p.reduce((s, q) => s + q[k], 0) / 8) as V3;
    for (const [a, b, d, e] of [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]]) {
      this.tri(p[a], p[b], p[d], part, c);
      this.tri(p[a], p[d], p[e], part, c);
    }
    return this;
  }
}

/** an outdoor air-conditioner unit, m: its back on the wall at x = 0, sticking out along +x */
export const AC_SIZE = { DEPTH: 0.3, WIDTH: 0.8, HEIGHT: 0.55 } as const;
/**
 * A street lamp, m: a pole at the origin HEIGHT tall, POLE_HALF each way; at its top an arm ARM long
 * (from the pole's axis) towards +x, raised TILT_DEG over the level, its last HEAD_LEN a lamp head
 * HEAD_HALF each side and HEAD_DROP deeper under the arm. Under the head, a hair (LENS_OUT) off its
 * face, the lens: LENS_LEN along the arm, LENS_HALF each side, ending LENS_TIP short of the tip —
 * lit at night (lampLens), a light point at its centre farther away (lampHead).
 */
export const LAMP_SHAPE = {
  HEIGHT: 8, ARM: 2.5, POLE_HALF: 0.12, TILT_DEG: 30,
  HEAD_LEN: 0.8, HEAD_HALF: 0.17, HEAD_DROP: 0.05,
  LENS_LEN: 0.6, LENS_HALF: 0.12, LENS_TIP: 0.08, LENS_OUT: 0.01,
} as const;
const LAMP_TILT = (LAMP_SHAPE.TILT_DEG * Math.PI) / 180;
/** the arm's axis leaves the pole's axis this high */
const LAMP_ARM_Y = LAMP_SHAPE.HEIGHT - LAMP_SHAPE.POLE_HALF;
/**
 * a point of the lamp mesh in the arm's frame: `s` along the arm from the pole's axis, `n` across it
 * (up and back from the arm's axis), `w` sideways (+z)
 */
function lampArm(s: number, n: number, w: number): V3 {
  const c = Math.cos(LAMP_TILT), sn = Math.sin(LAMP_TILT);
  return [s * c - n * sn, LAMP_ARM_Y + s * sn + n * c, w];
}
/** the lens's centre and its corners in the mesh's frame (under the head, facing down and out) */
const LAMP_LENS_N = -(LAMP_SHAPE.POLE_HALF + LAMP_SHAPE.HEAD_DROP + LAMP_SHAPE.LENS_OUT);
const LAMP_LENS_S1 = LAMP_SHAPE.ARM - LAMP_SHAPE.LENS_TIP, LAMP_LENS_S0 = LAMP_LENS_S1 - LAMP_SHAPE.LENS_LEN;
const LAMP_LENS: V3[] = [
  lampArm(LAMP_LENS_S0, LAMP_LENS_N, -LAMP_SHAPE.LENS_HALF), lampArm(LAMP_LENS_S1, LAMP_LENS_N, -LAMP_SHAPE.LENS_HALF),
  lampArm(LAMP_LENS_S1, LAMP_LENS_N, LAMP_SHAPE.LENS_HALF), lampArm(LAMP_LENS_S0, LAMP_LENS_N, LAMP_SHAPE.LENS_HALF),
];
const LAMP_LENS_CENTRE = lampArm((LAMP_LENS_S0 + LAMP_LENS_S1) / 2, LAMP_LENS_N, 0);
/** a point of a lamp's mesh placed as its instance is (pushInstance: foot at x, y, z, +x towards yaw) */
function placeLamp(p: V3, x: number, y: number, z: number, yaw: number): { x: number; y: number; z: number } {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { x: x + p[0] * c - p[2] * s, y: y + p[1], z: z + p[0] * s + p[2] * c };
}
/** the centre of the lens of a lamp standing at x, y, z, its arm towards yaw: where its light point is */
export function lampHead(x: number, y: number, z: number, yaw: number): { x: number; y: number; z: number } {
  return placeLamp(LAMP_LENS_CENTRE, x, y, z, yaw);
}
/** The outer end of the lamp arm, on its axis. */
export function lampArmTip(x: number, y: number, z: number, yaw: number): V3 {
  const p = placeLamp(lampArm(LAMP_SHAPE.ARM, 0, 0), x, y, z, yaw);
  return [p.x, p.y, p.z];
}
/** the four corners of that lamp's lens, in order round it */
export function lampLens(x: number, y: number, z: number, yaw: number): { x: number; y: number; z: number }[] {
  return LAMP_LENS.map((p) => placeLamp(p, x, y, z, yaw));
}
/**
 * The lit lenses of a tile's street lamps as self-lit faces (pos + normal, a face colour per vertex:
 * the world mesh's), both windings: the INSTANCE.LAMP instances of `instances` (TREE_STRIDE) in
 * order, each with the light of the same rank in `lamps` (x, y, z, streetLampValue: osm-mesher)
 */
export function lampLenses(instances: Float32Array, lamps: Float32Array): { vertices: Float32Array; ramps: Uint32Array } {
  const verts: number[] = [], ramps: number[] = [];
  for (let i = 0, k = 0; i + TREE_STRIDE <= instances.length && k + 4 <= lamps.length; i += TREE_STRIDE) {
    if (instances[i + 5] !== INSTANCE.LAMP) continue;
    const ramp = selfLit(colourOf(streetLampRgb(lamps[k + 3])));
    k += 4;
    const [a, b, c, d] = lampLens(instances[i], instances[i + 1], instances[i + 2], instances[i + 7]);
    const e1 = [b.x - a.x, b.y - a.y, b.z - a.z], e2 = [d.x - a.x, d.y - a.y, d.z - a.z];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    // facing down, to the road under it
    const s = n[1] > 0 ? -1 / len : 1 / len;
    for (const tri of [[a, b, c], [a, c, d], [a, c, b], [a, d, c]]) {
      for (const p of tri) {
        verts.push(p.x, p.y, p.z, n[0] * s, n[1] * s, n[2] * s);
        ramps.push(ramp);
      }
    }
  }
  return { vertices: new Float32Array(verts), ramps: new Uint32Array(ramps) };
}
/**
 * A traffic light, m: a post at the origin, the signal head on its top facing +x (the traffic it
 * stops): HEAD_BOTTOM to HEAD_TOP, its face HEAD_FRONT out along x, HEAD_HALF each side, a shallow
 * box; its lenses LENS_HALF each way, red at RED_Y, yellow at YELLOW_Y, green at GREEN_Y
 * (osm-mesher placeSignals, traffic-signals.ts)
 */
export const SIGNAL_SHAPE = { POLE_HALF: 0.07, HEAD_BOTTOM: 2.4, HEAD_TOP: 3.4, HEAD_HALF: 0.17, HEAD_FRONT: 0.12, LENS_HALF: 0.12, RED_Y: 3.18, YELLOW_Y: 2.9, GREEN_Y: 2.62 } as const;

const TRUNK = 1;
const CROWN = 0;

function palm(): Shape {
  const silhouette = new Shape(), crown = new Shape();
  const trunk = new Shape().lathe([[0.035, 0], [0.025, 0.86]], 4, TRUNK);
  const fronds = 7;
  for (let k = 0; k < fronds; k++) {
    const t = (k / fronds) * Math.PI * 2;
    const c = Math.cos(t), sn = Math.sin(t);
    const at = (d: number, y: number, side: number): V3 => [c * d - sn * side, y, sn * d + c * side];
    const root = at(0, 0.88, 0), tip = at(0.5, 0.7, 0);
    const l = at(0.25, 0.93, 0.07), r = at(0.25, 0.93, -0.07);
    crown.tri(root, l, r, CROWN);
    const outer = k === 0 || k === 2 || k === 5 ? silhouette : crown;
    outer.tri(l, tip, r, CROWN);
  }
  // The first three fronds and the first trunk triangle also form the distant mesh.
  silhouette.out.push(...trunk.out, ...crown.out);
  return silhouette;
}

/**
 * A yacht a unit long (the instance's scale is its length), stern at x = 0, bow toward +x, the
 * waterline at y = 0: a hull narrowing to the bow, its teak deck (the trunk's part, bark-coloured),
 * then a sailing yacht's mast or a motor yacht's cabin (the hull's colour).
 */
function yacht(sail: boolean): Shape {
  const s = new Shape();
  const C = YACHT_HULL;
  // deck and waterline outlines, stern to bow: [x, half beam]
  const deck: [number, number][] = [[0, C.BEAM], [0.62, C.BEAM], [1, 0]];
  const water: [number, number][] = [[0.03, C.BEAM * 0.8], [0.6, C.BEAM * 0.75], [0.94, 0]];
  const centre: V3 = [0.5, C.FREEBOARD / 2, 0];
  const d = (k: number, side: number): V3 => [deck[k][0], C.FREEBOARD, deck[k][1] * side];
  const w = (k: number, side: number): V3 => [water[k][0], 0, water[k][1] * side];
  for (const side of [1, -1]) {
    for (let k = 0; k + 1 < deck.length; k++) {
      s.tri(d(k, side), d(k + 1, side), w(k + 1, side), CROWN, centre);
      s.tri(d(k, side), w(k + 1, side), w(k, side), CROWN, centre);
    }
  }
  // the transom
  s.tri(d(0, 1), d(0, -1), w(0, -1), CROWN, centre);
  s.tri(d(0, 1), w(0, -1), w(0, 1), CROWN, centre);
  // the deck
  s.tri(d(0, 1), d(0, -1), d(1, -1), TRUNK);
  s.tri(d(0, 1), d(1, -1), d(1, 1), TRUNK);
  s.tri(d(1, 1), d(1, -1), d(2, 1), TRUNK);
  if (sail) s.box(0.52, C.FREEBOARD, -0.008, 0.535, C.MAST, 0.008, CROWN);
  else s.box(0.18, C.FREEBOARD, -C.BEAM * 0.7, 0.58, C.FREEBOARD + C.CABIN, C.BEAM * 0.7, CROWN);
  return s;
}

/** a yacht's proportions to its length: half beam, freeboard, a cabin's height, the mast's top */
const YACHT_HULL = { BEAM: 0.16, FREEBOARD: 0.1, CABIN: 0.14, MAST: 1.35 } as const;

/** The tower is modelled in hub heights, the nacelle and blades in rotor radii from the hub. */
function turbine(): Shape {
  const { TOWER, NACELLE, ROTOR } = TURBINE_PART;
  const n = TURBINE_NACELLE, hub = TURBINE_HUB;
  const shape = new Shape().lathe([[TURBINE_TOWER.FOOT_RADIUS, -TURBINE_TOWER.FOOT_DEPTH], [TURBINE_TOWER.TOP_RADIUS, 1]], TURBINE_TOWER.SIDES, TOWER)
    .box(n.X_MIN, n.Y_MIN, -n.HALF_WIDTH, n.X_MAX, n.Y_MAX, n.HALF_WIDTH, NACELLE)
    .hull((i) => {
      const front = (i & 1) !== 0;
      const half = front ? hub.FRONT_HALF : hub.BACK_HALF;
      return [front ? hub.FRONT : hub.BACK, i & 2 ? half : -half, i & 4 ? half : -half];
    }, ROTOR);
  // Each blade widens past the root, then sweeps back and narrows towards its tip.
  const sections = TURBINE_BLADE_SECTIONS;
  for (let blade = 0; blade < 3; blade++) {
    const angle = blade * TURBINE_BLADE_STEP;
    const c = Math.cos(angle), s = Math.sin(angle);
    for (let k = 1; k < sections.length; k++) {
      shape.hull((i) => {
        const { span, sweep, chord, depth } = sections[i & 2 ? k : k - 1];
        const edge = sweep + (i & 4 ? chord / 2 : -chord / 2);
        return [TURBINE_BLADE_X + (i & 1 ? depth / 2 : -depth / 2), c * span - s * edge, s * span + c * edge];
      }, ROTOR);
    }
  }
  return shape;
}

const CHRISTMAS_TREE_HEIGHT_M = 18;
export const CHRISTMAS_TREE = {
  RADIUS: 0.32,
  TOPPER_PART: -1,
  TOPPER_COLOURS: [0xff242f, 0x35aaff, 0xffcf24],
  HDR_EMISSION: 4,
  BULB_MIN_PX: 2,
  TOPPER_MIN_PX: 3,
} as const;

function christmasTree(): { shape: Shape; bulbs: number[] } {
  const shape = new Shape().lathe([[0.024, 0], [0.019, 0.19]], 6, TRUNK);
  const bulbs: number[] = [];
  function bulb(x: number, y: number, z: number, radius: number, part: number): void {
    const ring: V3[] = [[x + radius, y, z], [x, y, z + radius], [x - radius, y, z], [x, y, z - radius]];
    const centre: V3 = [x, y, z];
    const top: V3 = [x, y + radius, z], bottom: V3 = [x, y - radius, z];
    for (let j = 0; j < ring.length; j++) {
      const next = ring[(j + 1) % ring.length];
      // Emissive vertices carry the bulb pivot in the normal attribute.
      for (const p of [ring[j], next, top, next, ring[j], bottom]) bulbs.push(...p, ...centre, part);
    }
  }
  const sides = 8, step = 2 * Math.PI / sides;
  const colours = [0xff3e46, 0xffc143, 0x4dff88, 0x49b4ff, 0xd77aff];
  for (let tier = 0; tier < 6; tier++) {
    const base = 0.12 + tier * 0.132;
    const radius = CHRISTMAS_TREE.RADIUS * (1 - base) / 0.88;
    const turn = tier * 0.42;
    const shoulder = 0.055;
    shape.lathe([[0, base + 0.025], [radius, base], [radius * 0.82, base + shoulder], [0, Math.min(1, base + 0.25)]], sides, CROWN, turn);

    const count = 24 - tier * 3;
    for (let i = 0; i < count; i++) {
      // Follow each facet of the bough so the garland sits against the foliage.
      const side = (i + 0.5) * sides / count;
      const angle = turn + Math.floor(side) * step;
      const t = side % 1;
      const rise = 0.022 + 0.014 * Math.cos(side * 2 * step);
      const r = radius * (1 - 0.18 * rise / shoulder) + 0.004;
      const x = r * ((1 - t) * Math.cos(angle) + t * Math.cos(angle + step));
      const z = r * ((1 - t) * Math.sin(angle) + t * Math.sin(angle + step));
      bulb(x, base + rise, z, 0.0065, -colours[(i + tier * 2) % colours.length]);
    }
  }
  bulb(0, 1.012, 0, 0.014, CHRISTMAS_TREE.TOPPER_PART);
  return { shape, bulbs };
}

const christmas = christmasTree();
/** Garlands and topper share the same position and colour tags in every model. */
export const CHRISTMAS_BULBS = new Float32Array(christmas.bulbs);
christmas.shape.out.push(...christmas.bulbs);

/** A folded canopy above open ground. Its upper faces alone form the distant silhouette. */
function vineCanopy(): Shape {
  const shape = new Shape();
  const half = VINE.span / 2;
  for (const side of [-1, 1]) {
    const a: V3 = [-half, 1.66, 0], b: V3 = [half, 1.66, 0];
    const c: V3 = [-half, 1.19, side * 0.36], d: V3 = [half, 1.19, side * 0.36];
    shape.tri(a, b, c, CROWN);
    shape.tri(b, c, d, CROWN);
  }
  for (const side of [-1, 1]) {
    const a: V3 = [-half, 1.19, side * 0.36], b: V3 = [half, 1.19, side * 0.36];
    const c: V3 = [-half, 0.72, side * 0.22], d: V3 = [half, 0.72, side * 0.22];
    shape.tri(a, b, c, CROWN, [0, 1, 0]);
    shape.tri(b, c, d, CROWN, [0, 1, 0]);
  }
  return shape;
}

// Scrub has a broad, low crown with a skirt that reaches the ground.
const shrub = new Shape().lathe([[0.86, 0.42], [0, 1]], 4, CROWN).lathe([[0.64, 0], [0.86, 0.42]], 4, CROWN);

const SHAPES: Shape[] = [
  // spruce: the old pyramid, as a narrow four-sided cone
  new Shape().lathe([[0.3 * Math.SQRT2, 0], [0, 1]], 4, CROWN, Math.PI / 4),
  // Keep the four upper crown faces first so the distant mesh can reuse them verbatim.
  // Broadleaf: short trunk and broad crown reaching down around it.
  new Shape().lathe([[0.42, 0.56], [0, 1]], 4, CROWN)
    .lathe([[0, 0.3], [0.34, 0.45], [0.42, 0.56]], 4, CROWN).lathe([[0.05, 0], [0.05, 0.4]], 4, TRUNK),
  // umbrella (stone) pine: tall bare trunk, wide flat crown
  new Shape().lathe([[0.5, 0.78], [0, 0.97]], 4, CROWN)
    .lathe([[0, 0.68], [0.5, 0.78]], 4, CROWN).lathe([[0.04, 0], [0.03, 0.72]], 4, TRUNK),
  // cypress: a narrow dark column
  new Shape().lathe([[0.11, 0.25], [0, 1]], 4, CROWN).lathe([[0, 0], [0.11, 0.25]], 4, CROWN),
  palm(),
  shrub,
  // INSTANCE.AC
  new Shape().box(0, 0, -AC_SIZE.WIDTH / 2, AC_SIZE.DEPTH, AC_SIZE.HEIGHT, AC_SIZE.WIDTH / 2, CROWN),
  // INSTANCE.LAMP: the pole, the arm raised over the road, the head at its end
  new Shape()
    .box(-LAMP_SHAPE.POLE_HALF, 0, -LAMP_SHAPE.POLE_HALF, LAMP_SHAPE.POLE_HALF, LAMP_SHAPE.HEIGHT, LAMP_SHAPE.POLE_HALF, CROWN)
    .hull((i) => lampArm(i & 1 ? LAMP_SHAPE.ARM - LAMP_SHAPE.HEAD_LEN : 0, (i & 2 ? 1 : -1) * LAMP_SHAPE.POLE_HALF, (i & 4 ? 1 : -1) * LAMP_SHAPE.POLE_HALF), CROWN)
    .hull((i) => lampArm(i & 1 ? LAMP_SHAPE.ARM : LAMP_SHAPE.ARM - LAMP_SHAPE.HEAD_LEN,
      i & 2 ? LAMP_SHAPE.POLE_HALF : -LAMP_SHAPE.POLE_HALF - LAMP_SHAPE.HEAD_DROP, (i & 4 ? 1 : -1) * LAMP_SHAPE.HEAD_HALF), CROWN),
  // INSTANCE.SAILBOAT, INSTANCE.MOTORBOAT
  yacht(true),
  yacht(false),
  // INSTANCE.SIGNAL: a post and the head on it
  new Shape()
    .box(-SIGNAL_SHAPE.POLE_HALF, 0, -SIGNAL_SHAPE.POLE_HALF, SIGNAL_SHAPE.POLE_HALF, SIGNAL_SHAPE.HEAD_BOTTOM, SIGNAL_SHAPE.POLE_HALF, CROWN)
    .box(-SIGNAL_SHAPE.HEAD_FRONT, SIGNAL_SHAPE.HEAD_BOTTOM, -SIGNAL_SHAPE.HEAD_HALF, SIGNAL_SHAPE.HEAD_FRONT, SIGNAL_SHAPE.HEAD_TOP, SIGNAL_SHAPE.HEAD_HALF, CROWN),
  turbine(),
  christmas.shape,
  vineCanopy(),
  shrub,
];

/** per instance type (tree types, then INSTANCE): first vertex and vertex count in TREE_GEOMETRY */
export const TREE_MESHES: { first: number; count: number }[] = (() => {
  let first = 0;
  return SHAPES.map((sh) => {
    const count = sh.out.length / TREE_VERTEX_FLOATS;
    const m = { first, count };
    first += count;
    return m;
  });
})();

const christmasProxy = new Shape().lathe([[CHRISTMAS_TREE.RADIUS, 0.12], [0, 1]], 4, CROWN);
const christmasProxyFirst = SHAPES.reduce((sum, shape) => sum + shape.out.length / TREE_VERTEX_FLOATS, 0);
/** Four faces from each low-poly mesh. The spruce already consists of exactly four faces. */
export const TREE_PROXY_MESHES: Partial<Record<number, { first: number; count: number }>> = {
  [TREE.BROADLEAF]: { first: TREE_MESHES[TREE.BROADLEAF].first, count: 12 },
  [TREE.PINE]: { first: TREE_MESHES[TREE.PINE].first, count: 12 },
  [TREE.CYPRESS]: { first: TREE_MESHES[TREE.CYPRESS].first, count: 12 },
  [TREE.PALM]: { first: TREE_MESHES[TREE.PALM].first, count: 12 },
  [TREE.SHRUB]: { first: TREE_MESHES[TREE.SHRUB].first, count: 12 },
  [INSTANCE.VINE]: { first: TREE_MESHES[INSTANCE.VINE].first, count: 12 },
  // The cone follows the overall envelope of the tiered crown. Lights retain their own geometry.
  [INSTANCE.CHRISTMAS_TREE]: { first: christmasProxyFirst, count: 12 + CHRISTMAS_BULBS.length / TREE_VERTEX_FLOATS },
};

/** All silhouettes in one buffer (TREE_VERTEX_FLOATS per vertex). */
export const TREE_GEOMETRY = new Float32Array([...SHAPES.flatMap((sh) => sh.out), ...christmasProxy.out, ...CHRISTMAS_BULBS]);

/** Unit-height footprint radius of each silhouette, valid at any yaw. */
export const TREE_RADII = TREE_MESHES.slice(0, TREE_TYPES).map(({ first, count }) => {
  let radius = 0;
  for (let i = first * TREE_VERTEX_FLOATS; i < (first + count) * TREE_VERTEX_FLOATS; i += TREE_VERTEX_FLOATS) {
    radius = Math.max(radius, Math.hypot(TREE_GEOMETRY[i], TREE_GEOMETRY[i + 2]));
  }
  return radius;
});

/** height range (m) of each tree type */
const TREE_HEIGHT: [number, number][] = [[10, 20], [8, 16], [8, 14], [10, 18], [8, 14], [0.8, 2.2]];
const SPRUCE_SCALE = 0.75;

/**
 * Share of each tree type by "climate latitude": |latitude| plus elevation / 150 m (about 6.7 deg per
 * km, the drop of the tree line). Weights are interpolated between the anchors: tropical palms and
 * broadleaves, Mediterranean stone pines, cypresses and oaks, then temperate broadleaves, then spruce.
 */
const CLIMATE: [number, number[]][] = [
  //    spruce broadleaf pine cypress palm
  [12, [0, 0.65, 0, 0, 0.35]],
  [26, [0, 0.5, 0.25, 0.05, 0.2]],
  [36, [0.05, 0.35, 0.45, 0.15, 0]],
  [44, [0.3, 0.6, 0.05, 0.05, 0]],
  [52, [0.55, 0.45, 0, 0, 0]],
  [62, [0.85, 0.15, 0, 0, 0]],
];
const NEEDLE = [TREE.SPRUCE, TREE.PINE, TREE.CYPRESS];
const BROAD = [TREE.BROADLEAF, TREE.PALM];

/** climate latitude of a point: |lat| + elevation / 150 m */
export function climateLatitude(lat: number, elevation: number): number {
  return Math.abs(lat) + Math.max(0, elevation) / 150;
}

/** OSM leaf type of a wood: leaf_type, else the old wood=coniferous/deciduous */
function leafType(tags: Record<string, string>): 'needle' | 'broad' | undefined {
  const lt = tags.leaf_type ?? { coniferous: 'needleleaved', deciduous: 'broadleaved' }[tags.wood ?? ''];
  return lt === 'needleleaved' ? 'needle' : lt === 'broadleaved' ? 'broad' : undefined;
}

/** weights of the tree types at a climate latitude, narrowed to the wood's leaf type */
export function treeWeights(climateLat: number, tags: Record<string, string> = {}): number[] {
  let w: number[];
  if (climateLat <= CLIMATE[0][0]) w = [...CLIMATE[0][1]];
  else if (climateLat >= CLIMATE[CLIMATE.length - 1][0]) w = [...CLIMATE[CLIMATE.length - 1][1]];
  else {
    const i = CLIMATE.findIndex(([a]) => a > climateLat);
    const [a0, w0] = CLIMATE[i - 1];
    const [a1, w1] = CLIMATE[i];
    const t = (climateLat - a0) / (a1 - a0);
    w = w0.map((v, k) => v + (w1[k] - v) * t);
  }
  const leaf = leafType(tags);
  if (leaf) {
    const keep: readonly number[] = leaf === 'needle' ? NEEDLE : BROAD;
    w = w.map((v, k) => (keep.includes(k) ? v : 0));
    if (!w.some((v) => v > 0)) w[leaf === 'broad' ? TREE.BROADLEAF : climateLat < 44 ? TREE.PINE : TREE.SPRUCE] = 1;
  }
  return w;
}

function pickType(w: number[], r: number): number {
  const sum = w.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let k = 0; k < w.length; k++) {
    acc += w[k] / sum;
    if (r < acc) return k;
  }
  return w.length - 1 - [...w].reverse().findIndex((v) => v > 0);
}

/**
 * Single trees (natural=tree, a point) and tree rows (natural=tree_row, a line: an avenue, a
 * windbreak): one at the point, one every ROW_SPACING_M along the row. A tree of its tagged height
 * (within HEIGHT_M), else its type's; its type by its genus or species where it names one
 * (GENUS), else by the climate and its leaf type as a wood's. Each hashed from its place: the same
 * in every tile, drawn by the tile it stands in.
 */
export const LONE_TREE = {
  ROW_SPACING_M: 8,
  HEIGHT_M: [2, 40] as [number, number],
  GENUS: { phoenix: TREE.PALM, washingtonia: TREE.PALM, cupressus: TREE.CYPRESS, pinus: TREE.PINE, picea: TREE.SPRUCE, abies: TREE.SPRUCE } as Record<string, number>,
} as const;

/** a single tree's or a row's type: by its genus (genus, species or taxon), else from `w` by `r` */
export function loneTreeType(tags: Record<string, string>, w: number[], r: number): number {
  const name = (tags.genus ?? tags.species ?? tags.taxon ?? tags['species:en'] ?? '').toLowerCase();
  for (const [g, t] of Object.entries(LONE_TREE.GENUS)) if (name.startsWith(g)) return t;
  if (/palm/.test(name)) return TREE.PALM;
  return pickType(w, r);
}

/**
 * Orchards (landuse=orchard): from the air an orchard is its rows. Olives and citrus of the
 * Mediterranean stand about 5 m apart in rows about 6 m apart, low and round-crowned.
 */
export const ORCHARD = {
  /** between the rows, m */
  ROW_M: 6,
  /** between the trees of a row, m */
  TREE_M: 5,
  /** a tree stands up to this far off its grid point along each axis, m */
  JITTER_M: 0.4,
  HEIGHT_M: [3, 5] as [number, number],
  /** a larger orchard gets its spacing widened to keep to this many trees */
  MAX_TREES: 6000,
} as const;

const MAX_TREE_HEIGHT_M = Math.max(LONE_TREE.HEIGHT_M[1], ORCHARD.HEIGHT_M[1], ...TREE_HEIGHT.map(([, max]) => max));
// Only actual trees can take the mapped height limit. Shrubs are wide relative to their height.
const MAX_TREE_RADIUS = MAX_TREE_WIDTH_SCALE * Math.max(...TREE_RADII.map((radius, type) =>
  radius * (type === TREE.SHRUB ? TREE_HEIGHT[type][1] : MAX_TREE_HEIGHT_M)));

/** deterministic 0..1 hash of two integers and a salt (the same in every tile) */
function hash2(i: number, j: number, salt: number): number {
  let h = Math.imul(i | 0, 73856093) ^ Math.imul(j | 0, 19349663) ^ Math.imul(salt | 0, 83492791);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * The trees of one orchard that stand in `tile`. The grid is the whole orchard's (from its outline,
 * not the tile's piece of it), so the rows run on unbroken across tile borders: origin at the first
 * vertex of the outer ring, rows along its longest edge, every tree's jitter and height hashed from
 * its row and place in the row.
 */
function plantOrchard(
  area: { rings: LonLat[][]; tags: Record<string, string> },
  tile: Tile,
  sampleHeight: HeightSampler,
  plant: (lon: number, lat: number, y: number, type: number, height: number, minWidth: number) => boolean,
): void {
  const outer = area.rings[0];
  if (!outer || outer.length < 3) return;
  const b = tileBounds(tile);
  const [lon0, lat0] = outer[0];
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 111320;
  const local = ([lon, lat]: LonLat): [number, number] => [(lon - lon0) * kx, (lat - lat0) * ky];
  // the rows run along the longest edge
  let ux = 1, uy = 0, longest = -1;
  for (let i = 0; i + 1 < outer.length; i++) {
    const [ax, ay] = local(outer[i]), [bx, by] = local(outer[i + 1]);
    const len = Math.hypot(bx - ax, by - ay);
    if (len > longest) [longest, ux, uy] = [len, (bx - ax) / len, (by - ay) / len];
  }
  const vx = -uy, vy = ux;
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const p of outer) {
    const [x, y] = local(p);
    const u = x * ux + y * uy, v = x * vx + y * vy;
    minU = Math.min(minU, u); maxU = Math.max(maxU, u); minV = Math.min(minV, v); maxV = Math.max(maxV, v);
  }
  const areaM2 = ringAreaM2(outer, Math.cos((lat0 * Math.PI) / 180));
  const widen = Math.sqrt(Math.max(1, areaM2 / (ORCHARD.ROW_M * ORCHARD.TREE_M) / ORCHARD.MAX_TREES));
  const rowM = ORCHARD.ROW_M * widen, treeM = ORCHARD.TREE_M * widen;
  const type = area.tags.trees === 'palm_trees' ? TREE.PALM : TREE.BROADLEAF;
  const [h0, h1] = ORCHARD.HEIGHT_M;
  const salt = Math.round(lon0 * 1e6) ^ Math.round(lat0 * 1e6);
  for (let i = Math.ceil(minV / rowM); i * rowM <= maxV; i++) {
    for (let j = Math.ceil(minU / treeM); j * treeM <= maxU; j++) {
      const u = j * treeM + (hash2(i, j, salt) * 2 - 1) * ORCHARD.JITTER_M;
      const v = i * rowM + (hash2(i, j, salt + 1) * 2 - 1) * ORCHARD.JITTER_M;
      const lon = lon0 + (u * ux + v * vx) / kx;
      const lat = lat0 + (u * uy + v * vy) / ky;
      if (lon < b.west || lon >= b.east || lat <= b.south || lat > b.north) continue;
      if (!insideRing(lon, lat, outer) || area.rings.slice(1).some((hole) => insideRing(lon, lat, hole))) continue;
      const y = sampleHeight(lon, lat);
      if (y <= 0) continue;
      plant(lon, lat, y, type, h0 + hash2(i, j, salt + 2) * (h1 - h0), 1);
    }
  }
}

/**
 * Yachts in a marina: moored stern-to along both sides of its pontoons (man_made=pier lines), as
 * Mediterranean marinas moor them, one every SLOT_M, a slot taken by OCCUPANCY of them. Only at a
 * marina: a pontoon with a vertex within RADIUS_M of a leisure=marina point or inside a marina
 * area, and only where the yacht lies on the water (the ground at its middle and its bow at or under
 * WATER_MAX_M).
 */
export const MARINA = {
  RADIUS_M: 400,
  SLOT_M: 4.6,
  OCCUPANCY: 0.8,
  /** the stern this far off the pontoon's edge */
  GAP_M: 0.6,
  LENGTH_M: [9, 16] as [number, number],
  SAIL_SHARE: 0.65,
  /** hulls: mostly white, some navy */
  WHITE: [238, 238, 234] as const,
  NAVY: [38, 56, 96] as const,
  NAVY_SHARE: 0.12,
  WATER_MAX_M: 0.3,
  /** a pontoon wider than this is a quay or a pier for ships, not a pontoon */
  MAX_PONTOON_M: 8,
} as const;

/** the pontoons of the marinas among `data`, whole (not clipped to a tile) */
export function marinaPontoons(data: Pick<OsmTileData, 'lines' | 'areas' | 'points'>): OsmLine[] {
  const marinas = data.points.filter((p) => p.tags.leisure === 'marina').map((p) => p.at);
  const areas = data.areas.filter((a) => a.tags.leisure === 'marina');
  if (!marinas.length && !areas.length) return [];
  const near = ([lon, lat]: LonLat): boolean => {
    for (const [mlon, mlat] of marinas) {
      const dx = (lon - mlon) * 111320 * Math.cos((mlat * Math.PI) / 180), dy = (lat - mlat) * 111320;
      if (dx * dx + dy * dy <= MARINA.RADIUS_M * MARINA.RADIUS_M) return true;
    }
    return areas.some((a) => a.rings[0] && insideRing(lon, lat, a.rings[0]));
  };
  return data.lines.filter((l) => l.tags.man_made === 'pier' && pierWidth(l.tags) <= MARINA.MAX_PONTOON_M && l.points.some(near));
}

/** the yachts of `pontoons` whose sterns lie in `tile`: instances by type (SAILBOAT, then MOTORBOAT) */
function mooredYachts(
  pontoons: ReadonlyArray<OsmLine>,
  tile: Tile,
  sampleHeight: HeightSampler,
  enu: (lon: number, lat: number) => [number, number],
): number[][] {
  const out: number[][] = [[], []];
  const b = tileBounds(tile);
  for (const l of pontoons) {
    const half = pierWidth(l.tags) / 2;
    const [lon0, lat0] = l.points[0];
    const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 111320;
    const salt = Math.round(lon0 * 1e6) ^ Math.round(lat0 * 1e6);
    for (let i = 0; i + 1 < l.points.length; i++) {
      const [alon, alat] = l.points[i], [blon, blat] = l.points[i + 1];
      // the segment in metres east (x), north (y) of its start
      const dx = (blon - alon) * kx, dy = (blat - alat) * ky;
      const len = Math.hypot(dx, dy);
      const slots = Math.floor(len / MARINA.SLOT_M);
      if (slots < 1) continue;
      const ux = dx / len, uy = dy / len;
      for (let k = 0; k < slots; k++) {
        const along = (len - slots * MARINA.SLOT_M) / 2 + (k + 0.5) * MARINA.SLOT_M;
        for (const side of [1, -1]) {
          const r = (n: number) => hash2(i * 4096 + k, side, salt + n);
          if (r(0) >= MARINA.OCCUPANCY) continue;
          // out from the pontoon: its right (side 1) or left, east/north
          const ox = uy * side, oy = -ux * side;
          const length = MARINA.LENGTH_M[0] + r(1) * (MARINA.LENGTH_M[1] - MARINA.LENGTH_M[0]);
          const at = (m: number): LonLat => [alon + (ux * along + ox * m) / kx, alat + (uy * along + oy * m) / ky];
          const stern = at(half + MARINA.GAP_M);
          const [slon, slat] = stern;
          if (slon < b.west || slon >= b.east || slat <= b.south || slat > b.north) continue;
          const mid = at(half + MARINA.GAP_M + length / 2), bow = at(half + MARINA.GAP_M + length);
          if (sampleHeight(mid[0], mid[1]) > MARINA.WATER_MAX_M || sampleHeight(bow[0], bow[1]) > MARINA.WATER_MAX_M) continue;
          const [x, z] = enu(slon, slat);
          // the bow away from the pontoon: (ox, oy) east/north is (ox, −oy) in x, z
          const yaw = Math.atan2(-oy, ox);
          const sail = r(2) < MARINA.SAIL_SHARE;
          const hull = colourOf(r(3) < MARINA.NAVY_SHARE ? [...MARINA.NAVY] : [...MARINA.WHITE]);
          pushInstance(out[sail ? 0 : 1], x, 0, z, length, hull, sail ? INSTANCE.SAILBOAT : INSTANCE.MOTORBOAT, yaw);
        }
      }
    }
  }
  return out;
}

/** Q36 instanced trees of several types + Q7 runway/taxiway light points, deterministic per tile. */
export function buildProps(opts: PropsOptions): PropsData {
  const { tile, data, sampleHeight } = opts;
  if (opts.detail !== 'full') return { trees: new Float32Array(0), lights: new Float32Array(0), yachts: new Float32Array(0), christmasTrees: new Float32Array(0), vines: new Float32Array(0), hedges: new Float32Array(0) };
  // trees and shrubs in OSM areas, cut at the tile border;
  // lights follow whole runways but only those inside the tile are kept
  const areas = clipTileData({ ...data, lines: [], points: [], buildings: [] }, tile).areas;
  const b = tileBounds(tile);
  const center = tileCenter(tile);
  const cosLat = Math.cos((center.lat * Math.PI) / 180);
  const enu = (lon: number, lat: number): [number, number] => {
    const [e, n] = latLonToEnu(center, lat, lon, 0);
    return [e, -n];
  };
  const rng = mulberry32((tile.z * 73856093) ^ (tile.x * 19349663) ^ (tile.y * 83492791));

  const forests: TreeArea[] = [], parks: TreeArea[] = [], scrub: TreeArea[] = [], water: BoundedArea[] = [];
  for (const { rings: [outer, ...holes], tags } of areas) {
    const forest = tags.landuse === 'forest' || tags.natural === 'wood';
    if (isWaterArea(tags)) water.push({ outer, holes, ...treeAreaBounds(outer) });
    else if (tags.natural === 'scrub' || forest || tags.leisure === 'park') {
      const group = tags.natural === 'scrub' ? scrub : forest ? forests : parks;
      group.push({ outer, holes, tags, ...treeAreaBounds(outer) });
    }
  }
  const byType: number[][] = Array.from({ length: TREE_TYPES }, () => []);
  let crownRoom: ReturnType<typeof treeClearance> | undefined;
  const room = (x: number, z: number, mapped: boolean | 'hedge' = false) => {
    crownRoom ??= treeClearance(tile, data.lines, data.areas, enu, MAX_TREE_RADIUS, opts.roadCover);
    return crownRoom(x, z, mapped);
  };
  const plant = (lon: number, lat: number, y: number, type: number, baseHeight: number, minWidth: number, mapped = false): boolean => {
    const [x, z] = enu(lon, lat);
    const height = type === TREE.SPRUCE ? baseHeight * SPRUCE_SCALE : baseHeight;
    const widthLimit = Math.min(MAX_TREE_WIDTH_SCALE, room(x, z, mapped) / (height * TREE_RADII[type]));
    if (!mapped && widthLimit === 0 && room(x, z, true) > 0) return true;
    if (widthLimit < minWidth) return false;
    // A submerged slot still counts toward the scatter budget so the shore keeps its density.
    if (water.some((area) => containsPoint(area, lon, lat))) return true;
    const packed = snowy(opts.treeRamp?.(lon, lat) ?? RAMP.FOREST);
    pushInstance(byType[type], x, y, z, height, packed, type, yawAt(x, z), widthLimit);
    return true;
  };
  const density = Math.max(0, opts.treeDensity ?? 1);
  const woodland = forests.concat(scrub);
  const scatter = (area: TreeArea, exclude: TreeArea[] = [], park = false) => {
    const { outer, holes, tags, west, east, south, north } = area;
    const shrubs = tags.natural === 'scrub';
    const overlap = exclude.filter(f => f.west < east && f.east > west && f.south < north && f.north > south);
    const areaM2 = ringAreaM2(outer, cosLat) - (park || shrubs ? holes.reduce((sum, hole) => sum + ringAreaM2(hole, cosLat), 0) : 0);
    const target = shrubs ? Math.min(SCRUB.MAX_SHRUBS, areaM2 / SCRUB.M2_PER_SHRUB)
      : Math.min(FOREST.MAX_TREES, areaM2 / FOREST.M2_PER_TREE) * (park ? PARK_DENSITY : 1);
    const count = Math.max(0, Math.round(target * density));
    let placed = 0;
    for (let attempt = 0; attempt < count * 4 && placed < count; attempt++) {
      const lon = west + rng() * (east - west);
      const lat = south + rng() * (north - south);
      if (!insideRing(lon, lat, outer)) continue;
      if (holes.some((hole) => insideRing(lon, lat, hole))) continue;
      // Count covered slots so their trees are not redistributed to the uncovered part.
      if (overlap.some((f) => containsPoint(f, lon, lat))) {
        placed++;
        continue;
      }
      const y = sampleHeight(lon, lat);
      if (y <= 0) continue;
      const type = shrubs ? TREE.SHRUB : pickType(treeWeights(climateLatitude(lat, y), tags), rng());
      const [h0, h1] = TREE_HEIGHT[type];
      if (plant(lon, lat, y, type, h0 + rng() * (h1 - h0), 1)) placed++;
    }
  };
  // More specific cover takes priority. Scatter scrub last to keep existing tree seeds stable.
  for (const area of forests) scatter(area, scrub);
  for (const area of parks) scatter(area, woodland, true);
  for (const area of scrub) scatter(area);
  const hedges: number[] = [];
  for (const { at: [lon, lat], base, height, radius, raised, colour } of opts.hedges ?? []) {
    const [x, z] = enu(lon, lat);
    const available = raised ? radius : Math.min(radius, room(x, z, 'hedge'));
    if (available < 0.5 * radius) continue;
    const width = Math.min(1, available / (height * TREE_RADII[TREE.SHRUB]));
    const packed = snowy(colour ?? opts.treeRamp?.(lon, lat) ?? RAMP.FOREST);
    pushInstance(hedges, x, base, z, height, packed, INSTANCE.HEDGE, yawAt(x, z), width);
  }
  const vines: number[] = [];
  // orchards from their whole outlines (plantOrchard keeps the trees inside the tile)
  for (const area of data.areas) {
    if (area.tags.landuse === 'vineyard') {
      plantVines(tile, area, sampleHeight, enu, room, (x, y, z, stretch, colour, yaw, rise) => {
        pushInstance(vines, x, y, z, stretch, colour, INSTANCE.VINE, yaw, rise);
      });
    }
    if (area.tags.landuse === 'orchard') plantOrchard(area, tile, sampleHeight, plant);
  }
  // single trees and tree rows, from the whole rows (each tree kept by the tile it stands in)
  const inTile = (lon: number, lat: number) => lon >= b.west && lon < b.east && lat > b.south && lat <= b.north;
  const plantOne = (lon: number, lat: number, tags: Record<string, string>): void => {
    if (!inTile(lon, lat)) return;
    const y = sampleHeight(lon, lat);
    if (y <= 0) return;
    const hi = Math.round(lon * 1e6), hj = Math.round(lat * 1e6);
    const type = loneTreeType(tags, treeWeights(climateLatitude(lat, y), tags), hash2(hi, hj, 1));
    const tagged = parseFloat(tags.height);
    const [h0, h1] = TREE_HEIGHT[type];
    const h = Number.isFinite(tagged) ? Math.max(LONE_TREE.HEIGHT_M[0], Math.min(LONE_TREE.HEIGHT_M[1], tagged)) : h0 + hash2(hi, hj, 2) * (h1 - h0);
    plant(lon, lat, y, type, h, MIN_MAPPED_TREE_WIDTH_SCALE, true);
  };
  const christmasTrees: number[] = [];
  for (const { at: [lon, lat], tags } of data.points) {
    if (tags['xmas:feature'] === 'tree') {
      if (!inTile(lon, lat)) continue;
      const y = sampleHeight(lon, lat);
      if (!Number.isFinite(y)) continue;
      const [x, z] = enu(lon, lat);
      const tagged = parseLength(tags.height) || parseLength(tags['xmas:tree:height']);
      const height = tagged && Number.isFinite(tagged) ? tagged : CHRISTMAS_TREE_HEIGHT_M;
      pushInstance(christmasTrees, x, y, z, height, snowy(RAMP.FOREST), INSTANCE.CHRISTMAS_TREE, yawAt(x, z), 1);
    } else if (tags.natural === 'tree') plantOne(lon, lat, tags);
  }
  for (const l of data.lines) {
    if (l.tags.natural !== 'tree_row' || l.points.length < 2) continue;
    // a tree at the row's start and every ROW_SPACING_M along it (the spacing carried round its bends)
    let next = 0, start = 0;
    for (let i = 0; i + 1 < l.points.length; i++) {
      const [alon, alat] = l.points[i], [blon, blat] = l.points[i + 1];
      const [ax, az] = enu(alon, alat), [bx, bz] = enu(blon, blat);
      const len = Math.hypot(bx - ax, bz - az);
      for (; next <= start + len + 1e-6; next += LONE_TREE.ROW_SPACING_M) {
        const t = len > 0 ? (next - start) / len : 0;
        plantOne(alon + (blon - alon) * t, alat + (blat - alat) * t, l.tags);
      }
      start += len;
    }
  }

  const lights: number[] = [];
  const M_PER_DEG = 111320;
  const { roadCover } = opts;
  const locateCover = roadCover?.locate;
  const lightLattice = roadCover && tileLattice(tile, roadCover.grid);
  const skipNonPavement = (i: number): boolean => {
    const kind = roadCover?.shapes[i].kind;
    return kind !== 'runway' && kind !== 'aeroArea';
  };
  const pushLight = (lon: number, lat: number, index: number): void => {
    if (!inTile(lon, lat)) return;
    let inset = index === AIRFIELD_LIGHT_CENTER || index === AIRFIELD_LIGHT_THRESHOLD;
    if (!inset && locateCover && lightLattice) {
      const pavement = roadCover?.shapes[locateCover(...lightLattice([lon, lat]), skipNonPavement)];
      if (pavement) {
        // The taxiway edge still needs a guide across an apron. A crossing taxiway takes priority over it.
        if (index !== AIRFIELD_LIGHT_TAXI || pavement.source.tags.aeroway !== 'apron') return;
        inset = true;
        index = AIRFIELD_LIGHT_TAXI_INSET;
      }
    }
    const [x, z] = enu(lon, lat);
    const scale = inset ? AIRFIELD_LIGHT_INSET_SCALE : 1;
    const y = Math.max(sampleHeight(lon, lat), 0) + AIRFIELD_LIGHT_HEIGHT_M * scale;
    lights.push(x, y, z, index);
  };
  for (const line of data.lines) {
    const runway = line.tags.aeroway === 'runway';
    const taxi = line.tags.aeroway === 'taxiway';
    if ((!runway && !taxi) || line.points.length < 2 || line.tags.area === 'yes' || isTunnel(line.tags)) continue;
    const half = aerowayWidth(line.tags) / 2;
    const edge = half + AIRFIELD_EDGE_SETBACK_M;
    const path: LonLat[] = [];
    for (let i = 0; i < line.points.length - 1; i++) {
      const a = line.points[i];
      const b = line.points[i + 1];
      const [ax, az] = enu(a[0], a[1]);
      const [bx, bz] = enu(b[0], b[1]);
      const steps = Math.max(1, Math.min(200, Math.round(Math.hypot(bx - ax, bz - az) / 60)));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        path.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    path.push(line.points[line.points.length - 1]);
    for (let i = 0; i < path.length; i++) {
      const prev = path[Math.max(0, i - 1)];
      const next = path[Math.min(path.length - 1, i + 1)];
      let dx = next[0] - prev[0];
      let dy = next[1] - prev[1];
      const dl = Math.hypot(dx * cosLat, dy) || 1;
      dx = (dx * cosLat) / dl;
      dy = dy / dl;
      // unit perpendicular (-dy, dx) in metres, converted to degrees (lon shrinks by cosLat)
      const plon = -dy / cosLat / M_PER_DEG;
      const plat = dx / M_PER_DEG;
      const [lon, lat] = path[i];
      if (runway) {
        // The end rows already mark the threshold across the pavement.
        if (i === 0 || i === path.length - 1) continue;
        pushLight(lon + plon * edge, lat + plat * edge, AIRFIELD_LIGHT_EDGE);
        pushLight(lon - plon * edge, lat - plat * edge, AIRFIELD_LIGHT_EDGE);
        if (i % 2 === 0) pushLight(lon, lat, AIRFIELD_LIGHT_CENTER);
      } else if (i % 2 === 0) {
        pushLight(lon + plon * edge, lat + plat * edge, AIRFIELD_LIGHT_TAXI);
        pushLight(lon - plon * edge, lat - plat * edge, AIRFIELD_LIGHT_TAXI);
      }
    }
    if (runway) {
      for (const end of [path[0], path[path.length - 1]]) {
        const next = end === path[0] ? path[1] : path[path.length - 2];
        let dx = end[0] - next[0];
        let dy = end[1] - next[1];
        const dl = Math.hypot(dx * cosLat, dy) || 1;
        dx = (dx * cosLat) / dl;
        dy = dy / dl;
        for (let k = -2; k <= 2; k++) {
          const f = ((k / 2) * half) / M_PER_DEG;
          pushLight(end[0] - (dy / cosLat) * f, end[1] + dx * f, AIRFIELD_LIGHT_THRESHOLD);
        }
      }
    }
  }

  // each type's trees in a random order, whatever area they stand in: the far tiles draw
  // the first part of each run (TREE_THIN)
  byType.forEach((inst, type) => shuffleInstances(inst, (tile.z * 2654435761) ^ (tile.x * 40503) ^ (tile.y * 69069) ^ type));

  // yachts at the marinas' pontoons, from the whole pontoons (their sterns in the tile)
  const yachts = mooredYachts(marinaPontoons(data), tile, sampleHeight, enu).flat();
  return { trees: new Float32Array(byType.flat()), lights: new Float32Array(lights), yachts: new Float32Array(yachts), christmasTrees: new Float32Array(christmasTrees), vines: new Float32Array(vines), hedges: new Float32Array(hedges) };
}
