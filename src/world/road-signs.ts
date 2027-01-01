import { colour, RAMP } from '../engine/palette';
import type { P2 } from './ribbon-shapes';

/**
 * Lane arrows and road signs at the junctions (ground-cover buildJunction, osm-mesher placeSigns).
 *
 * An approach's lanes carry painted arrows short of its stop line: the turns mapped on the way
 * (turn:lanes and its :forward / :backward, a single lane's `turn`), else, where the approach has two
 * lanes or more, the turns its junction offers (defaultTurns). A junction without traffic lights has
 * signs at its approaches: the road painted through it is the priority road, the others give way (a
 * mapped highway=stop or give_way node on the approach decides for it); a one-way road arriving has
 * a no-entry sign facing the junction; a pedestrian crossing a sign for each direction of its
 * traffic. Roundabout entries also have a mandatory circulation sign. Traffic drives on the right,
 * as the traffic lights have it. The signs are drawn near
 * only: those within SIGN_DETAIL_M of the camera, their faces written anew as it moves (signFaces).
 */

/** the ways a lane's arrow points, a bit each */
export const TURN = { LEFT: 1, THROUGH: 2, RIGHT: 4 } as const;

/**
 * a lane arrow, metres (GOST R 51256 marking 1.18): LENGTH from its tail to the tip of the arrow
 * straight on, its shaft SHAFT_HALF each side, a head HEAD_HALF each side and HEAD_LEN long; a
 * turn's branch leaves the shaft BRANCH_Y along it (TURN_DROP lower beside an arrow straight on),
 * reaching BRANCH_OUT sideways to its head, SIDE_HEAD further out: REACH from the lane's middle at
 * most, well clear of the lines either side of a lane (an edge line stands 0.35 m in from the edge)
 */
export const LANE_ARROW = { LENGTH: 4, SHAFT_HALF: 0.1, HEAD_HALF: 0.35, HEAD_LEN: 1.2, BRANCH_Y: 2.5, TURN_DROP: 1.2, BRANCH_OUT: 0.4, BRANCH_RISE: 0.2, SIDE_HEAD: 0.6, REACH: 1 } as const;
/** a lane this wide has its arrows at their full size; a narrower one narrower in proportion, metres */
export const ARROW_LANE_M = 3.5;
/** the arrows' tips this far short of the stop line (the junction's trim), metres */
export const ARROW_GAP_M = 6;
/** an exit within this of straight on (cosine; 40°) is straight on, further round a turn; within U_TURN_COS of straight back none */
const THROUGH_COS = Math.cos((40 * Math.PI) / 180);
const U_TURN_COS = -0.9;

/** the turns of one lane's value of turn:lanes (`left;through`, `none`, empty: no arrow) */
export function turnBits(value: string): number {
  let bits = 0;
  for (const v of value.split(';')) {
    const t = v.trim();
    if (t === 'through') bits |= TURN.THROUGH;
    else if (t === 'left' || t === 'slight_left' || t === 'sharp_left' || t === 'reverse') bits |= TURN.LEFT;
    else if (t === 'right' || t === 'slight_right' || t === 'sharp_right') bits |= TURN.RIGHT;
    // a lane that ends: its traffic goes on in the next one
    else if (t === 'merge_to_left' || t === 'merge_to_right') bits |= TURN.THROUGH;
  }
  return bits;
}

/**
 * The mapped turns of the lanes of a way's traffic, left to right: `along` its drawing direction or
 * against it, on a `oneway` road its only traffic. Undefined where none are mapped.
 */
export function taggedTurns(tags: Record<string, string>, along: boolean, oneway: boolean): number[] | undefined {
  const dir = along ? 'forward' : 'backward';
  const value = tags[`turn:lanes:${dir}`] ?? (oneway ? tags['turn:lanes'] ?? tags.turn : undefined) ?? tags[`turn:${dir}`];
  if (value === undefined) return undefined;
  const lanes = value.split('|').map(turnBits);
  return lanes.length <= 12 && lanes.some((b) => b) ? lanes : undefined;
}

/** Directional counts on a two-way road, including lane lists with empty turn indications. */
export function forwardLaneCount(tags: Record<string, string>, total: number): number | undefined {
  if (tags['lanes:both_ways'] || tags['turn:lanes:both_ways']) return undefined;
  const explicit = tags['lanes:forward'] !== undefined || tags['lanes:backward'] !== undefined;
  const count = (direction: string) => {
    if (!explicit) return tags['turn:lanes:' + direction]?.split('|').length;
    const value = tags['lanes:' + direction];
    return value === undefined ? undefined : Number(value);
  };
  const f = count('forward'), b = count('backward');
  if (f !== undefined && b !== undefined && f + b !== total) return undefined;
  const n = f ?? (b !== undefined ? total - b : 0);
  return Number.isInteger(n) && n > 0 && n < total ? n : undefined;
}

/**
 * The turn a junction's exit is from a heading (unit vectors on the lattice: x east, y south): TURN
 * bit, or 0 for the way back
 */
export function exitTurn(heading: P2, exit: P2): number {
  const dot = heading[0] * exit[0] + heading[1] * exit[1];
  if (dot >= THROUGH_COS) return TURN.THROUGH;
  if (dot <= U_TURN_COS) return 0;
  // the right of a heading on the map: (−y, x)
  return exit[0] * -heading[1] + exit[1] * heading[0] > 0 ? TURN.RIGHT : TURN.LEFT;
}

/**
 * The arrows of an approach of `lanes` lanes with no turns mapped, left to right, from the turns its
 * junction offers (`exits`: TURN bits): straight on in every lane, the left turn from the left lane
 * and the right one from the right lane; with no way straight on the left lanes turn left and the
 * right ones right. Nothing where the junction offers nothing.
 */
export function defaultTurns(lanes: number, exits: number): number[] {
  if (!exits || lanes < 1) return [];
  const out: number[] = [];
  for (let i = 0; i < lanes; i++) {
    let b = 0;
    if (exits & TURN.THROUGH) {
      b = TURN.THROUGH;
      if (i === 0) b |= exits & TURN.LEFT;
      if (i === lanes - 1) b |= exits & TURN.RIGHT;
    } else if ((exits & TURN.LEFT) && (exits & TURN.RIGHT)) b = i < lanes / 2 ? TURN.LEFT : TURN.RIGHT;
    else b = exits;
    out.push(b);
  }
  return out;
}

/**
 * The lanes of one direction of a carriageway `width` metres wide across its traffic, as [from, to]
 * metres from its centre line toward the traffic's right: `painted` the lanes its paint has in all
 * (ROAD_MARK lanes; the lines stand a whole lane apart from the left edge or the centre line, the
 * last lane takes what is left), or `count` equal lanes where the turns are mapped lane by lane.
 */
export function laneBands(width: number, oneway: boolean, painted: number, count?: number): [number, number][] {
  const from = oneway ? -width / 2 : 0, to = width / 2;
  if (count !== undefined) {
    const lw = (to - from) / count;
    return Array.from({ length: count }, (_, i): [number, number] => [from + i * lw, from + (i + 1) * lw]);
  }
  const all = Math.max(1, painted), n = oneway ? all : Math.max(1, Math.floor(all / 2)), lw = width / all;
  return Array.from({ length: n }, (_, i): [number, number] => [from + i * lw, i === n - 1 ? to : from + (i + 1) * lw]);
}

/** Lane bounds in the incoming driver's frame, using the same separator and spacing as roadMarkAt. */
export function directionalBands(width: number, full: number, total: number, incoming: number): [number, number][] {
  const lw = full / total, other = total - incoming, half = width / 2;
  const from = incoming > other ? Math.min(half, other * lw) - half : half - Math.min(half, incoming * lw);
  return Array.from({ length: incoming }, (_, i): [number, number] => [
    from + i * lw, Math.min(half, i === incoming - 1 ? half : from + (i + 1) * lw),
  ]).filter(([lo, hi]) => hi > lo);
}

/**
 * An arrow's triangles (three points each) in its own frame, metres: x to the right of its traffic,
 * y along it from the arrow's tail (0) to LANE_ARROW.LENGTH. `turns`: TURN bits (none: nothing).
 */
export function arrowTris(turns: number): P2[] {
  const A = LANE_ARROW, s = A.SHAFT_HALF, out: P2[] = [];
  if (!turns) return out;
  const quad = (a: P2, b: P2, c: P2, d: P2) => out.push(a, b, c, a, c, d);
  const through = (turns & TURN.THROUGH) !== 0;
  const top = through ? A.LENGTH - A.HEAD_LEN : A.BRANCH_Y;
  quad([-s, 0], [s, 0], [s, top], [-s, top]);
  if (through) out.push([-A.HEAD_HALF, top], [A.HEAD_HALF, top], [0, A.LENGTH]);
  const y0 = through ? A.BRANCH_Y - A.TURN_DROP : A.BRANCH_Y;
  for (const side of [-1, 1]) {
    if (!(turns & (side < 0 ? TURN.LEFT : TURN.RIGHT))) continue;
    const x = (v: number) => side * v;
    // the branch out of the shaft, rising a little, and its head pointing sideways
    quad([x(-s), y0], [x(s), y0 - 2 * s], [x(A.BRANCH_OUT), y0 + A.BRANCH_RISE], [x(A.BRANCH_OUT), y0 + A.BRANCH_RISE + 2 * s]);
    const yh = y0 + A.BRANCH_RISE + s;
    out.push([x(A.BRANCH_OUT), yh - A.HEAD_HALF], [x(A.BRANCH_OUT), yh + A.HEAD_HALF], [x(A.BRANCH_OUT + A.SIDE_HEAD), yh]);
  }
  return out;
}

/** the road signs drawn */
export type SignKind = 'giveWay' | 'stop' | 'priority' | 'crossing' | 'noEntry' | 'roundabout';
export const SIGN_KINDS: ReadonlyArray<SignKind> = ['giveWay', 'stop', 'priority', 'crossing', 'noEntry', 'roundabout'];

/**
 * A sign, metres: its post POLE_HALF each way to HEIGHT (the lamp posts' grey), the plate's centre CENTRE_Y over the post's
 * foot; the plate stands in front of the post (the way the sign faces): its grey back BACK out, its
 * face FACE, what is drawn on the face ART
 */
export const SIGN_SHAPE = { POLE_HALF: 0.04, HEIGHT: 2.9, CENTRE_Y: 2.4, BACK: 0.045, FACE: 0.06, ART: 0.07 } as const;
/** a sign's post stands this far off the carriageway's edge, metres */
export const SIGN_SETBACK_M = 0.8;
/** Space between a roundabout sign and any priority sign at the entry, metres. */
export const ROUNDABOUT_SIGN_GAP_M = 3;
/** a mapped highway=stop or give_way node is its approach's within this of the junction's node along the way, metres */
export const SIGN_NODE_REACH_M = 40;

export const SIGN_RGB = {
  RED: colour(206, 32, 26),
  WHITE: colour(238, 238, 232),
  YELLOW: colour(244, 196, 28),
  BLUE: colour(28, 84, 182),
  BACK: colour(122, 126, 130),
} as const;

/** a regular polygon of `n` corners `r` from its centre, the first at `turn` radians from the right, counter-clockwise */
const regular = (n: number, r: number, turn: number): P2[] =>
  Array.from({ length: n }, (_, k): P2 => [r * Math.cos(turn + (2 * Math.PI * k) / n), r * Math.sin(turn + (2 * Math.PI * k) / n)]);
const bar = (hw: number, hh: number): P2[] => [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];

/** Keep STOP distinct from the white bar on a no-entry sign, even without a texture atlas. */
function stopLetters(): P2[][] {
  const strokes: P2[][] = [];
  const rect = (x: number, y: number, w: number, h: number) => {
    strokes.push(bar(w * 0.02, h * 0.02).map(([dx, dy]) => [x * 0.04 + dx, y * 0.04 + dy]));
  };
  // Four 3 by 5 letters with a one-unit gap.
  for (const y of [-2, 0, 2]) rect(-6, y, 3, 1);
  rect(-7, 1, 1, 1);
  rect(-5, -1, 1, 1);
  rect(-2, 2, 3, 1);
  rect(-2, -0.5, 1, 4);
  for (const y of [-2, 2]) rect(2, y, 3, 1);
  for (const x of [1, 3]) rect(x, 0, 1, 3);
  rect(5, 0, 1, 5);
  for (const y of [0, 2]) rect(6.5, y, 2, 1);
  rect(7, 1, 1, 1);
  return strokes;
}

/** Three counter-clockwise arrows, each made of a curved shaft and a triangular head. */
function roundaboutArrows(): P2[][] {
  const polys: P2[][] = [];
  const polar = (r: number, a: number): P2 => [r * Math.cos(a), r * Math.sin(a)];
  for (let k = 0; k < 3; k++) {
    const start = Math.PI / 6 + k * (2 * Math.PI / 3), step = Math.PI / 8;
    for (let j = 0; j < 3; j++) {
      const a = start + j * step, b = a + step;
      polys.push([polar(0.20, a), polar(0.26, a), polar(0.26, b), polar(0.20, b)]);
    }
    const end = start + 3 * step;
    const [x, y] = polar(0.23, end);
    polys.push([polar(0.15, end), polar(0.31, end), [x - 0.13 * Math.sin(end), y + 0.13 * Math.cos(end)]]);
  }
  return polys;
}

/**
 * A sign's plate as convex polygons about its centre, metres (x to the right as one faces the sign,
 * y up): its outline in its ground colour, then what is drawn on it. Give way: a white triangle point
 * down in a red border; stop: a red octagon with white lettering; the priority road: a yellow diamond
 * in a white border; a pedestrian crossing: a blue square with a white triangle; no entry: a red
 * disc with a white bar; roundabout: a blue disc with white arrows.
 */
export function signPlate(kind: SignKind): { face: P2[]; ramp: number; art: { pts: P2[]; ramp: number }[] } {
  const C = SIGN_RGB;
  switch (kind) {
    case 'giveWay': return { face: regular(3, 0.52, -Math.PI / 2), ramp: C.RED, art: [{ pts: regular(3, 0.31, -Math.PI / 2), ramp: C.WHITE }] };
    case 'stop': return { face: regular(8, 0.42, Math.PI / 8), ramp: C.RED, art: stopLetters().map(pts => ({ pts, ramp: C.WHITE })) };
    case 'priority': return { face: regular(4, 0.46, 0), ramp: C.WHITE, art: [{ pts: regular(4, 0.3, 0), ramp: C.YELLOW }] };
    case 'crossing': return { face: bar(0.35, 0.35), ramp: C.BLUE, art: [{ pts: regular(3, 0.27, Math.PI / 2), ramp: C.WHITE }] };
    case 'noEntry': return { face: regular(8, 0.38, Math.PI / 8), ramp: C.RED, art: [{ pts: bar(0.25, 0.06), ramp: C.WHITE }] };
    case 'roundabout': return { face: regular(12, 0.38, Math.PI / 12), ramp: C.BLUE, art: roundaboutArrows().map((pts) => ({ pts, ramp: C.WHITE })) };
  }
}

/** per sign of a tile: its post's foot x, y, z (the tile's frame), its yaw (the way it faces: x toward (cos, sin) in x, z), its kind (index in SIGN_KINDS) */
export const SIGN_STRIDE = 5;
/** a sign is drawn within this of the camera, metres (under a pixel or two from there on) */
export const SIGN_DETAIL_M = 500;
/** the signs drawn are picked anew once the camera has moved this far, metres */
export const SIGN_REFRESH_M = 5;
const POST_RAMP = RAMP.HULL_DARK;
const PLATES = SIGN_KINDS.map(signPlate);
const POST_VERTICES = 24;
const fanVertices = (n: number): number => 3 * Math.max(0, n - 2);
/** at most this many vertices a sign: its post's four sides, the plate's back and face, what is drawn on it */
export const SIGN_MAX_VERTICES = POST_VERTICES + Math.max(...PLATES.map((p) => 2 * fanVertices(p.face.length) + p.art.reduce((n, a) => n + fanVertices(a.pts.length), 0)));

/**
 * The signs of `signs` (SIGN_STRIDE) within `reach` metres of the camera at (cx, cy, cz) in the
 * tile's frame, as faces (pos + normal, a face colour per vertex: the world mesh's) into `verts`
 * and `ramps` (room for SIGN_MAX_VERTICES a sign); their vertex count
 */
export function signFaces(signs: Float32Array, cx: number, cy: number, cz: number, reach: number, verts: Float32Array, ramps: Uint32Array): number {
  let v = 0;
  const S = SIGN_SHAPE, r2 = reach * reach;
  const put = (x: number, y: number, z: number, nx: number, nz: number, ramp: number) => {
    verts[v * 6] = x; verts[v * 6 + 1] = y; verts[v * 6 + 2] = z;
    verts[v * 6 + 3] = nx; verts[v * 6 + 4] = 0; verts[v * 6 + 5] = nz;
    ramps[v++] = ramp;
  };
  for (let i = 0; i + SIGN_STRIDE <= signs.length; i += SIGN_STRIDE) {
    const x = signs[i], y = signs[i + 1], z = signs[i + 2], yaw = signs[i + 3], plate = PLATES[signs[i + 4]];
    if (!plate || (x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2 > r2) continue;
    const fx = Math.cos(yaw), fz = Math.sin(yaw), h = S.POLE_HALF;
    // the post: four sides, each facing out
    for (const [nx, nz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      const ax = x + (nx - nz) * h, az = z + (nz + nx) * h, bx = x + (nx + nz) * h, bz = z + (nz - nx) * h;
      put(ax, y, az, nx, nz, POST_RAMP); put(bx, y, bz, nx, nz, POST_RAMP); put(bx, y + S.HEIGHT, bz, nx, nz, POST_RAMP);
      put(ax, y, az, nx, nz, POST_RAMP); put(bx, y + S.HEIGHT, bz, nx, nz, POST_RAMP); put(ax, y + S.HEIGHT, az, nx, nz, POST_RAMP);
    }
    // the plate: its own right as one faces it is the facing turned a quarter (x east, z south)
    const fan = (pts: ReadonlyArray<P2>, out: number, ramp: number, side: number) => {
      const at = (p: P2) => put(x + fx * out + fz * p[0], y + S.CENTRE_Y + p[1], z + fz * out - fx * p[0], fx * side, fz * side, ramp);
      for (let k = 1; k + 1 < pts.length; k++) { at(pts[0]); at(pts[k]); at(pts[k + 1]); }
    };
    fan(plate.face, S.BACK, SIGN_RGB.BACK, -1);
    fan(plate.face, S.FACE, plate.ramp, 1);
    for (const a of plate.art) fan(a.pts, S.ART, a.ramp, 1);
  }
  return v;
}
