/**
 * Road traffic: cars as instances placed by the vertex shader (shaders.ts CAR_VS), no work per frame.
 *
 * Every way that carries traffic is cut into straight pieces lying on the terrain (osm-mesher) and
 * stored in a float texture of the tile: two texels a piece, (x, y, z, d0) and (x, y, z, d1), d the
 * metres from the way's first node. A lane has cars on a lattice `spacing` apart that slides along
 * the way at the lane's speed; one instance is one slot of that lattice. The shader finds the piece
 * under the slot and hides the car when this tile has none there: the neighbour tile, cutting the
 * same whole way, has the same lattice and draws it, so a car drives across the border.
 */

/** floats per way piece in the texture: x, y, z, d0, x, y, z, d1 */
export const WAY_PIECE_FLOATS = 8;
/** texels per row of the way texture (two texels a piece) */
export const WAY_TEX_WIDTH = 1024;
/**
 * floats per car slot: first piece, piece count, way length (m), lane offset to the right of travel
 * (m); spacing (m), speed (m/s), seed (0..65535), slot index; direction along the way (1 / -1),
 * night glow level of the road under it
 */
export const CAR_STRIDE = 10;
/** the shader's clock wraps at this, s: v·t stays exact to centimetres in a float */
export const TRAFFIC_TIME_WRAP_S = 4096;
/** a slot's car sits up to this share of the spacing ahead of its lattice point (CAR_VS) */
export const CAR_JITTER = 0.4;
/** cars are drawn this far from the eye, m */
export const TRAFFIC_DETAIL_M = 1500;
/** every lane left of the rightmost is this much faster than the one to its right */
const LANE_SPEED_STEP = 0.12;

export interface TrafficFlow {
  /** metres between the lattice points of one lane (about a fifth of them are empty) */
  spacing: number;
  /** m/s in the rightmost lane */
  speed: number;
}

/** traffic by highway=*: the higher the class, the denser and faster; classes not listed carry none */
const FLOWS: Record<string, TrafficFlow> = {
  motorway: { spacing: 45, speed: 28 },
  trunk: { spacing: 50, speed: 25 },
  primary: { spacing: 60, speed: 17 },
  secondary: { spacing: 85, speed: 15 },
  tertiary: { spacing: 130, speed: 13 },
  unclassified: { spacing: 240, speed: 12 },
  road: { spacing: 260, speed: 11 },
  residential: { spacing: 280, speed: 9 },
  busway: { spacing: 450, speed: 11 },
  motorway_link: { spacing: 90, speed: 16 },
  trunk_link: { spacing: 100, speed: 15 },
  primary_link: { spacing: 120, speed: 12 },
  secondary_link: { spacing: 160, speed: 11 },
  tertiary_link: { spacing: 220, speed: 10 },
};
const UNPAVED = new Set(['unpaved', 'gravel', 'fine_gravel', 'compacted', 'pebblestone', 'dirt', 'earth', 'ground', 'grass', 'mud', 'sand']);
const CLOSED = new Set(['no', 'private']);

/** the traffic of a road, undefined when it carries none (closed, under construction, a minor class) */
export function trafficFlow(tags: Record<string, string>): TrafficFlow | undefined {
  const flow = FLOWS[tags.highway ?? ''];
  if (!flow || tags.area === 'yes') return undefined;
  if (CLOSED.has(tags.access) || CLOSED.has(tags.motor_vehicle) || CLOSED.has(tags.vehicle)) return undefined;
  // a gravel road: few cars, and slow
  if (UNPAVED.has(tags.surface)) return { spacing: flow.spacing * 2.5, speed: flow.speed * 0.6 };
  return flow;
}

export interface TrafficLane {
  /** metres to the right of the travel direction from the way's centreline (negative: to the left) */
  offset: number;
  /** travel along the way's drawing direction (1) or against it (-1) */
  dir: 1 | -1;
  /** speed factor of the lane: 1 in the rightmost, more to its left */
  speed: number;
}

/**
 * The lanes of a carriageway `width` metres wide with `lanes` lanes, right-hand traffic. One-way:
 * all of them the same way (`reverse`: against the drawing direction, oneway=-1), across the whole
 * width. Two-way: half each way (at least one), each half on the right of its own direction.
 */
export function trafficLanes(lanes: number, oneway: boolean, reverse: boolean, width: number): TrafficLane[] {
  const out: TrafficLane[] = [];
  const count = Math.max(1, Math.min(8, Math.floor(lanes) || 1));
  if (oneway) {
    for (let i = 0; i < count; i++) {
      out.push({ offset: -width / 2 + ((i + 0.5) * width) / count, dir: reverse ? -1 : 1, speed: 1 + LANE_SPEED_STEP * (count - 1 - i) });
    }
    return out;
  }
  const each = Math.max(1, Math.floor(count / 2));
  for (const dir of [1, -1] as const) {
    for (let i = 0; i < each; i++) {
      out.push({ offset: ((i + 0.5) * (width / 2)) / each, dir, speed: 1 + LANE_SPEED_STEP * (each - 1 - i) });
    }
  }
  return out;
}

/** 0..65535 from a way's first node: the same in every tile that sees the way */
export function waySeed(lon: number, lat: number): number {
  let h = Math.imul(Math.round(lon * 1e7) | 0, 73856093) ^ Math.imul(Math.round(lat * 1e7) | 0, 19349663);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return (h ^ (h >>> 12)) & 0xffff;
}

/** collects the ways and car slots of one tile */
export class TrafficBuilder {
  private ways: number[] = [];
  private cars: number[] = [];

  /**
   * One way's share in this tile. `pieces`: WAY_PIECE_FLOATS each, in the order of d along the way
   * (gaps where the way is outside the tile); `length`: of the whole way, metres; `seed`: waySeed
   * of its first node; `glow`: the night glow level of its surface.
   */
  addWay(pieces: number[], length: number, flow: TrafficFlow, lanes: TrafficLane[], seed: number, glow: number): void {
    const count = Math.floor(pieces.length / WAY_PIECE_FLOATS);
    if (!count || !(length > 0) || !(flow.spacing > 0) || !pieces.every(Number.isFinite)) return;
    const first = this.ways.length / WAY_PIECE_FLOATS;
    for (let i = 0; i < count * WAY_PIECE_FLOATS; i++) this.ways.push(pieces[i]);
    const dMin = pieces[3], dMax = pieces[(count - 1) * WAY_PIECE_FLOATS + 7];
    lanes.forEach((lane, li) => {
      // the lane's own run of the way: s is the distance travelled from where the lane enters it
      const s0 = lane.dir > 0 ? dMin : length - dMax, s1 = lane.dir > 0 ? dMax : length - dMin;
      // slot j holds the car at s in (j·S, (j + 1 + CAR_JITTER)·S]
      const j0 = Math.max(0, Math.floor(s0 / flow.spacing) - 1), j1 = Math.floor(s1 / flow.spacing);
      const laneSeed = (seed + li * 7919) & 0xffff;
      for (let j = j0; j <= j1; j++) {
        this.cars.push(first, count, length, lane.offset, flow.spacing, flow.speed * lane.speed, laneSeed, j, lane.dir, glow);
      }
    });
  }

  result(): { ways: Float32Array; cars: Float32Array } {
    return { ways: new Float32Array(this.ways), cars: new Float32Array(this.cars) };
  }
}

/**
 * The way pieces as the texels of an RGBA32F texture WAY_TEX_WIDTH wide: the data padded to whole
 * rows, and the row count
 */
export function wayTexture(ways: Float32Array): { data: Float32Array; width: number; height: number } {
  const texels = ways.length / 4;
  const height = Math.max(1, Math.ceil(texels / WAY_TEX_WIDTH));
  const data = new Float32Array(WAY_TEX_WIDTH * height * 4);
  data.set(ways);
  return { data, width: WAY_TEX_WIDTH, height };
}

/**
 * The vehicle mesh, the same for every type: CAR_VS sizes its two boxes by the type (CAR_SHAPES).
 * Per vertex CAR_VERTEX_FLOATS: x, y, z in the unit box (-0.5..0.5), normal, part.
 */
export const CAR_VERTEX_FLOATS = 7;
export const CAR_PART = { BODY: 0, TOP: 1, HEAD: 2, TAIL: 3, HEAD_POINT: 4, TAIL_POINT: 5 } as const;

function unitBox(part: number): number[] {
  const out: number[] = [];
  // each face: normal axis and sign, the two axes spanning it
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [-1, 1]) {
      const u = (axis + 1) % 3, v = (axis + 2) % 3;
      const corner = (a: number, b: number): number[] => {
        const p = [0, 0, 0];
        p[axis] = sign * 0.5;
        p[u] = a;
        p[v] = b;
        return p;
      };
      const n = [0, 0, 0];
      n[axis] = sign;
      const q = [corner(-0.5, -0.5), corner(0.5, -0.5), corner(0.5, 0.5), corner(-0.5, 0.5)];
      for (const i of [0, 1, 2, 0, 2, 3]) out.push(...q[i], ...n, part);
    }
  }
  return out;
}

/** two lamps on the box's end face at x = sign / 2: quads in y, z of the unit box */
function lampPair(part: number, sign: number): number[] {
  const out: number[] = [];
  for (const side of [-1, 1]) {
    const z0 = side * 0.2, z1 = side * 0.45;
    const q = [[-0.5, z0], [0.5, z0], [0.5, z1], [-0.5, z1]];
    for (const i of [0, 1, 2, 0, 2, 3]) out.push(sign * 0.5, q[i][0], q[i][1], sign, 0, 0, part);
  }
  return out;
}

const CAR_TRIANGLES = [...unitBox(CAR_PART.BODY), ...unitBox(CAR_PART.TOP), ...lampPair(CAR_PART.HEAD, 1), ...lampPair(CAR_PART.TAIL, -1)];
/** night: the head and tail lights again as two GL points, seen from far */
const CAR_POINTS = [0.5, 0, 0, 1, 0, 0, CAR_PART.HEAD_POINT, -0.5, 0, 0, -1, 0, 0, CAR_PART.TAIL_POINT];
export const CAR_GEOMETRY = new Float32Array([...CAR_TRIANGLES, ...CAR_POINTS]);
export const CAR_MESH = { first: 0, count: CAR_TRIANGLES.length / CAR_VERTEX_FLOATS };
export const CAR_LIGHT_POINTS = { first: CAR_MESH.count, count: CAR_POINTS.length / CAR_VERTEX_FLOATS };

/**
 * Vehicle types, metres, x forward: `body` and `top` boxes as [centre x, centre y, length, height,
 * width]; the head lights are on the front of `front` (0 body, 1 top), the tail lights on the body's
 * back. `share`: of the cars on the road.
 */
export const CAR_SHAPES = [
  // car: the hull and the cabin's glass
  { share: 0.78, body: [0, 0.55, 4.4, 0.7, 1.8], top: [-0.3, 1.15, 2.3, 0.5, 1.6], front: 0 },
  // van: the cargo box and the lower cab in front of it
  { share: 0.14, body: [-0.6, 1.25, 4.0, 2.1, 2.0], top: [2.0, 0.95, 1.3, 1.5, 2.0], front: 1 },
  // lorry: the trailer and the tractor's cab
  { share: 0.08, body: [-1.8, 2.3, 10.0, 2.8, 2.5], top: [4.5, 1.6, 2.2, 2.8, 2.4], front: 1 },
] as const;
/** of the lattice points of a lane, this share has a car */
export const CAR_PRESENT = 0.8;
/** body paints (cars; the cabs of lorries), and the light ones of vans and trailers */
export const CAR_PAINTS: [number, number, number][] = [
  [232, 232, 228], [176, 180, 184], [96, 100, 106], [34, 36, 40], [150, 30, 28], [36, 62, 120], [44, 78, 60], [186, 170, 140],
];
export const CARGO_PAINTS: [number, number, number][] = [[236, 236, 232], [206, 208, 210], [214, 196, 96], [92, 124, 168]];
export const CAR_GLASS: [number, number, number] = [26, 32, 40];
export const HEAD_LIGHT: [number, number, number] = [255, 244, 214];
export const TAIL_LIGHT: [number, number, number] = [255, 24, 16];
