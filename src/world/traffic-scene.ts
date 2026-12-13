import type { vec3, vec4 } from 'gl-matrix';
import { CAR_PRESENT, CAR_STRIDE, LANE_STRIDE, STOP_STRIDE, WAY_PIECE_FLOATS } from './traffic';
import { type Gate, LaneFlow, TRAFFIC_HZ } from './traffic-flow';

function hash(n: number): number {
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return (n ^ (n >>> 16)) >>> 0;
}

/** Compact, reusable instance stream. The GPU interpolates the two ends until the next tick. */
export class CarBatch {
  rows = new Float32Array(0);
  count = 0;

  reserve(): number {
    const at = this.count++ * CAR_STRIDE;
    if (at === this.rows.length) {
      const next = new Float32Array(Math.max(64 * CAR_STRIDE, 2 * at));
      next.set(this.rows);
      this.rows = next;
    }
    return at;
  }
}

class Lane {
  readonly speed: number;
  readonly spacing: number;
  readonly seed: number;
  readonly dir: number;
  readonly offset: number;
  readonly glow: number;
  readonly length: number;
  readonly base: number;
  readonly stops: Gate[] = [];
  next?: Lane;
  prev?: Lane;
  controlled = false;

  constructor(readonly tile: TrafficTile, row: number, readonly first: number, readonly last: number) {
    const { ways, lanes } = tile;
    this.speed = lanes[row + 5];
    this.spacing = lanes[row + 4];
    this.seed = lanes[row + 6];
    this.dir = lanes[row + 8];
    this.offset = lanes[row + 3];
    this.glow = lanes[row + 9];
    this.length = ways[last + 7] - ways[first + 3];
    this.base = this.dir > 0 ? ways[first + 3] : lanes[row + 2] - ways[last + 7];
    for (let k = 0; k < lanes[row + 7]; k++) {
      const s = row + LANE_STRIDE + k * STOP_STRIDE;
      const distance = (this.dir > 0 ? lanes[s] : lanes[row + 2] - lanes[s]) - this.base;
      if (distance >= 0 && distance <= this.length) {
        this.stops.push({ distance, phases: lanes[s + 1], shift: lanes[s + 2], duty: lanes[s + 3] !== 0 });
      }
    }
    this.stops.sort((a, b) => a.distance - b.distance);
  }

  /** Sample the centreline with the lane offset and the slope of this piece. */
  sample(s: number, out: Float32Array, at: number): void {
    const { ways, sin, cos, offset } = this.tile;
    const d = this.dir > 0 ? ways[this.first + 3] + s : ways[this.last + 7] - s;
    let lo = this.first / WAY_PIECE_FLOATS, hi = this.last / WAY_PIECE_FLOATS;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (ways[mid * WAY_PIECE_FLOATS + 3] <= d) lo = mid;
      else hi = mid - 1;
    }
    const i = lo * WAY_PIECE_FLOATS;
    const dx = ways[i + 4] - ways[i], dy = ways[i + 5] - ways[i + 1], dz = ways[i + 6] - ways[i + 2];
    const t = Math.min(1, Math.max(0, (d - ways[i + 3]) / Math.max(1e-6, ways[i + 7] - ways[i + 3])));
    const side = this.dir * this.offset / Math.sqrt(dx * dx + dz * dz + 1e-12);
    const x = ways[i] + dx * t - dz * side, z = ways[i + 2] + dz * t + dx * side;
    out[at] = offset[0] + cos * x - sin * z;
    out[at + 1] = offset[1] + ways[i + 1] + dy * t;
    out[at + 2] = offset[2] + sin * x + cos * z;
    out[8] = this.dir * (cos * dx - sin * dz);
    out[9] = this.dir * dy;
    out[10] = this.dir * (sin * dx + cos * dz);
  }
}

export class TrafficTile {
  sin = 0;
  cos = 1;
  private yaw = NaN;
  private runs?: Lane[];

  constructor(readonly ways: Float32Array, readonly lanes: Float32Array, readonly offset: vec4) {}

  /** Delay decoding until this tile is within traffic range. Split re-entries across tile edges. */
  prepare(): Lane[] {
    if (this.yaw !== this.offset[3]) {
      this.yaw = this.offset[3];
      this.sin = Math.sin(this.yaw);
      this.cos = Math.cos(this.yaw);
    }
    if (this.runs) return this.runs;
    const { ways, lanes } = this;
    const runs: Lane[] = [];
    for (let row = 0; row < lanes.length; row += LANE_STRIDE + lanes[row + 7] * STOP_STRIDE) {
      let first = lanes[row] * WAY_PIECE_FLOATS;
      const end = first + lanes[row + 1] * WAY_PIECE_FLOATS;
      for (let i = first; i < end; i += WAY_PIECE_FLOATS) {
        if (i + WAY_PIECE_FLOATS === end || ways[i + 11] - ways[i + 7] > 0.05) {
          if (ways[i + 7] > ways[first + 3]) runs.push(new Lane(this, row, first, i));
          first = i + WAY_PIECE_FLOATS;
        }
      }
    }
    return this.runs = runs;
  }
}

/** Join the best straight continuation at a shared centreline endpoint, including across tiles. */
function linkLanes(lanes: Lane[]): void {
  const starts = new Map<number, Lane[]>();
  // Endpoints are already on the centreline. Read the outermost piece directly.
  const endpoint = (lane: Lane, start: boolean) => {
    const { ways, offset, cos, sin } = lane.tile;
    const i = start === (lane.dir > 0) ? lane.first : lane.last + 4;
    const x = offset[0] + cos * ways[i] - sin * ways[i + 2];
    const z = offset[2] + sin * ways[i] + cos * ways[i + 2];
    return Math.round(x) * 1048576 + Math.round(z);
  };
  let x = 0, z = 0, y = 0;
  const heading = (lane: Lane, start: boolean) => {
    const { ways, offset, cos, sin } = lane.tile;
    const front = start === (lane.dir > 0);
    const i = front ? lane.first : lane.last;
    const dx = ways[i + 4] - ways[i], dz = ways[i + 6] - ways[i + 2];
    const scale = lane.dir / Math.sqrt(dx * dx + dz * dz + 1e-12);
    x = scale * (cos * dx - sin * dz);
    z = scale * (sin * dx + cos * dz);
    y = offset[1] + ways[i + (front ? 1 : 5)];
  };
  for (const lane of lanes) {
    const key = endpoint(lane, true);
    const list = starts.get(key);
    if (list) list.push(lane);
    else starts.set(key, [lane]);
  }
  for (const lane of lanes) {
    const list = starts.get(endpoint(lane, false));
    if (!list) continue;
    heading(lane, false);
    const dx = x, dz = z, height = y;
    let best = 0.7;
    for (const candidate of list) {
      if (candidate === lane || candidate.prev) continue;
      heading(candidate, true);
      if (Math.abs(y - height) > 2) continue;
      const score = dx * x + dz * z - 0.04 * Math.abs(candidate.offset - lane.offset);
      if (score > best) {
        best = score;
        lane.next = candidate;
      }
    }
    if (lane.next) lane.next.prev = lane;
  }
}

/** A continuous stream through successive stop lines, sharing one cumulative count. */
class Corridor {
  private flow?: LaneFlow;
  private readonly gates: Gate[] = [];
  private readonly length: number;
  private readonly positions: number[] = [];
  private readonly starts: number[] = [];
  private readonly seed: number;
  private cursor = 0;

  constructor(readonly lanes: Lane[], private scene: TrafficScene, scratch: Float32Array, previous?: Corridor) {
    let length = 0;
    this.seed = lanes[0].seed;
    for (const lane of lanes) {
      this.starts.push(length);
      for (const gate of lane.stops) {
        this.gates.push({ ...gate, distance: gate.distance + length });
        lane.sample(gate.distance, scratch, 0);
        this.positions.push(scratch[0], scratch[1], scratch[2]);
      }
      length += lane.length;
    }
    this.length = length;
    // A neighbouring tile arriving must not reset an existing queue.
    if (previous && previous.lanes.length === lanes.length && lanes.every((lane, i) => lane === previous.lanes[i])) {
      this.flow = previous.flow;
    }
  }

  update(tick: number, hour: number, eye: vec3, range: number): void {
    let close = false;
    for (let i = 0; i < this.positions.length; i += 3) {
      const dx = this.positions[i] - eye[0], dy = this.positions[i + 1] - eye[1], dz = this.positions[i + 2] - eye[2];
      if (dx * dx + dy * dy + dz * dz <= range * range) { close = true; break; }
    }
    for (let i = 0; i < this.lanes.length; i++) this.lanes[i].controlled = close;
    if (!close) return;
    const first = this.lanes[0];
    this.flow ??= new LaneFlow(this.length, first.speed, first.spacing / CAR_PRESENT, this.seed, this.gates);
    this.flow.advance(tick, hour);
    this.cursor = 0;
    this.flow.cars(this.emit);
  }

  private emit = (id: number, from: number, to: number) => {
    while (this.cursor + 1 < this.lanes.length && from >= this.starts[this.cursor + 1]) this.cursor++;
    for (let k = this.cursor; k < this.lanes.length && this.starts[k] <= to; k++) {
      const lane = this.lanes[k];
      this.scene.place(lane, from - this.starts[k], to - this.starts[k], hash(id ^ Math.imul(this.seed, 0x9e3779b1)), true);
    }
  };
}

/** Free flow has a closed-form solution. Only nearby signal corridors need a numerical step. */
export class TrafficScene {
  readonly near = new CarBatch();
  readonly far = new CarBatch();
  private readonly scratch = new Float32Array(CAR_STRIDE);
  private readonly lanes: Lane[] = [];
  private readonly tiles = new Set<TrafficTile>();
  private readonly corridors: Corridor[] = [];
  private tick = NaN;
  private readonly eye = new Float32Array(3);
  private readonly planes = new Float32Array(16);
  private clip = false;
  private near2 = 0;
  private far2 = 0;

  private rebuild(tiles: TrafficTile[]): void {
    const previous = new Map<Lane, Corridor>();
    for (const corridor of this.corridors) previous.set(corridor.lanes[0], corridor);
    this.tiles.clear();
    this.lanes.length = this.corridors.length = 0;
    let signals = false;
    for (const tile of tiles) {
      this.tiles.add(tile);
      for (const lane of tile.prepare()) {
        signals ||= lane.stops.length > 0;
        lane.controlled = false;
        this.lanes.push(lane);
      }
    }
    if (!signals) return;
    linkLanes(this.lanes);
    for (const lane of this.lanes) {
      if (!lane.stops.length || lane.controlled) continue;
      let first = lane;
      while (first.prev && first.prev !== lane) first = first.prev;
      const chain: Lane[] = [];
      for (let p: Lane | undefined = first; p && !p.controlled; p = p.next) {
        p.controlled = true;
        chain.push(p);
      }
      this.corridors.push(new Corridor(chain, this, this.scratch, previous.get(first)));
    }
    // A retained tile must not keep an unloaded neighbour alive.
    for (const lane of this.lanes) lane.prev = lane.next = undefined;
  }

  /** A margin on each side permits camera motion between ticks. Refresh early on a quick pan. */
  private viewChanged(eye: vec3, planes?: Float32Array[]): boolean {
    if (Math.hypot(eye[0] - this.eye[0], eye[1] - this.eye[1], eye[2] - this.eye[2]) > 60) return true;
    if (!planes || planes.length < 4) return this.clip;
    if (!this.clip) return true;
    for (let i = 0; i < 4; i++) {
      const p = planes[i], at = 4 * i;
      const dot = p[0] * this.planes[at] + p[1] * this.planes[at + 1] + p[2] * this.planes[at + 2];
      if (dot < 0.99) return true;
    }
    return false;
  }

  /** Return true only when the instance buffers need uploading. */
  update(tiles: TrafficTile[], seconds: number, hour: number, eye: vec3, near: number, far: number, rebased = false, planes?: Float32Array[]): boolean {
    const tick = Math.floor(seconds * TRAFFIC_HZ);
    let changed = rebased || tiles.length !== this.tiles.size;
    for (let i = 0; !changed && i < tiles.length; i++) changed = !this.tiles.has(tiles[i]);
    if (!changed && tick === this.tick && this.near2 === near * near && Math.abs(Math.sqrt(this.far2) - far) < 25 && !this.viewChanged(eye, planes)) return false;
    if (changed) this.rebuild(tiles);
    this.tick = tick;
    this.eye.set(eye);
    this.clip = !!planes && planes.length >= 4;
    if (planes && this.clip) for (let i = 0; i < 4; i++) this.planes.set(planes[i], i * 4);
    this.near2 = near * near;
    this.far2 = far * far;
    this.near.count = this.far.count = 0;
    for (let i = 0; i < this.corridors.length; i++) this.corridors[i].update(tick, hour, eye, near + 350);
    for (let i = 0; i < this.lanes.length; i++) {
      const lane = this.lanes[i];
      const step = lane.speed / TRAFFIC_HZ;
      // Stable gaps and jitter keep the original free-flow lattice from looking like a convoy.
      const spacing = lane.spacing;
      const phase = (tick * step - lane.base) / spacing + hash(lane.seed) / 4294967296;
      for (let id = Math.floor(phase + step / spacing + 0.4); ; id--) {
        const base = (phase - id) * spacing;
        if (base >= lane.length) break;
        const h = hash(id ^ Math.imul(lane.seed, 0x9e3779b1));
        if ((h >>> 24) >= CAR_PRESENT * 256) continue;
        const from = base + ((h >>> 16) & 255) * (0.4 / 256) * spacing;
        this.place(lane, from, from + step, h, false);
      }
    }
    return true;
  }

  place(lane: Lane, from: number, to: number, appearance: number, simulated: boolean): void {
    if (to < 0 || from >= lane.length) return;
    const row = this.scratch;
    lane.sample(Math.max(0, from), row, 0);
    const dx = row[0] - this.eye[0], dy = row[1] - this.eye[1], dz = row[2] - this.eye[2];
    const distance2 = dx * dx + dy * dy + dz * dz;
    if (distance2 > this.far2 || simulated !== (lane.controlled && distance2 <= this.near2)) return;
    if (this.clip) {
      const margin = 85 + Math.sqrt(distance2) * 0.15;
      const p = this.planes;
      for (let i = 0; i < 16; i += 4) {
        if (row[0] * p[i] + row[1] * p[i + 1] + row[2] * p[i + 2] + p[i + 3] < -margin) return;
      }
    }
    const batch = distance2 <= this.near2 ? this.near : this.far;
    lane.sample(Math.min(to, lane.length), row, 4);
    row[3] = from < 0 ? -from / (to - from) : 0;
    row[7] = to > lane.length ? (lane.length - from) / (to - from) : 1;
    row[11] = (appearance & 65535) + 65536 * lane.glow;
    const at = batch.reserve();
    batch.rows.set(row, at);
  }
}
