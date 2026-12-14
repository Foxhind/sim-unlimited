import { ROUTE_MARGIN_M, Route, sampleVehicle, type Vehicle } from './traffic-routes';
import type { vec3, vec4 } from 'gl-matrix';
import { CAR_PRESENT, CAR_STRIDE, LANE_STRIDE, STOP_STRIDE, trafficDensity, WAY_PIECE_FLOATS } from './traffic';
import { type Gate, GAP_M, LaneFlow, TRAFFIC_HZ } from './traffic-flow';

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

interface Corner {
  d: number;
  radius: number;
  dx: number;
  dz: number;
}

/** Identify bends in the original polyline, ignoring collinear terrain cuts. */
function corners(ways: Float32Array, first: number, last: number): Corner[] | undefined {
  let result: Corner[] | undefined;
  let x = 0, z = 0, start = ways[first + 3];
  for (let i = first; i <= last; i += WAY_PIECE_FLOATS) {
    const dx = ways[i + 4] - ways[i], dz = ways[i + 6] - ways[i + 2];
    const inv = 1 / Math.sqrt(dx * dx + dz * dz + 1e-12);
    const nx = dx * inv, nz = dz * inv;
    if (i !== first && x * nx + z * nz < 0.9998) {
      const d = ways[i + 3];
      const radius = Math.min(10, (d - start) / 2, (ways[last + 7] - d) / 2);
      if (result) result[result.length - 1].radius = Math.min(result[result.length - 1].radius, (d - start) / 2);
      (result ??= []).push({ d, radius, dx: nx - x, dz: nz - z });
      start = d;
    }
    x = nx;
    z = nz;
  }
  return result;
}

export class Lane {
  readonly speed: number;
  readonly spacing: number;
  readonly seed: number;
  readonly dir: number;
  readonly offset: number;
  readonly glow: number;
  readonly length: number;
  readonly base: number;
  readonly stops: Gate[] = [];
  private readonly bends?: Corner[];
  // Temporary links between roads, used only while rebuilding the visible network.
  next?: Lane;
  prev?: Lane;
  atStart?: Lane;
  match = 0;
  visited = false;
  // Longitudinal flow and lateral choices shared across the connected sections.
  streamSpeed: number;
  streamSeed: number;
  origin: number;
  interval: number;
  minimum: number;
  peak: number;
  streamDistance = 0;
  span = 1;
  variants = 1;
  pitch = 0;
  centre: number;
  entry?: Float32Array;
  exit?: Float32Array;
  controlled = false;
  nearby = false;
  local = false;
  feed = false;

  constructor(readonly tile: TrafficTile, readonly row: number, readonly first: number, readonly last: number, readonly parallel: Lane[]) {
    const { ways, lanes } = tile;
    this.bends = parallel.length ? parallel[0].bends : corners(ways, first, last);
    this.speed = lanes[row + 5];
    this.spacing = lanes[row + 4];
    this.seed = lanes[row + 6];
    this.dir = lanes[row + 8];
    this.centre = this.offset = lanes[row + 3];
    this.glow = lanes[row + 9];
    this.minimum = lanes[row + 10];
    this.peak = lanes[row + 11];
    this.length = ways[last + 7] - ways[first + 3];
    this.base = this.dir > 0 ? ways[first + 3] : lanes[row + 2] - ways[last + 7];
    this.streamSpeed = this.speed;
    this.streamSeed = this.seed;
    this.origin = this.base;
    this.interval = this.spacing;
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
  sample(s: number, out: Float32Array, at: number, slot = 0): void {
    const { ways, sin, cos, offset } = this.tile;
    const d = this.dir > 0 ? ways[this.first + 3] + s : ways[this.last + 7] - s;
    let lo = this.first / WAY_PIECE_FLOATS, hi = this.last / WAY_PIECE_FLOATS;
    if (s === 0 || s === this.length) {
      if ((s === 0) === (this.dir > 0)) hi = lo;
      else lo = hi;
    }
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (ways[mid * WAY_PIECE_FLOATS + 3] <= d) lo = mid;
      else hi = mid - 1;
    }
    const i = lo * WAY_PIECE_FLOATS;
    const dx = ways[i + 4] - ways[i], dy = ways[i + 5] - ways[i + 1], dz = ways[i + 6] - ways[i + 2];
    const t = Math.min(1, Math.max(0, (d - ways[i + 3]) / Math.max(1e-6, ways[i + 7] - ways[i + 3])));
    const lateral = this.span === 1 ? this.centre : this.centre + Math.floor(slot * this.span / this.variants) * this.pitch;
    const scale = this.dir / Math.sqrt(dx * dx + dz * dz + 1e-12);
    let fx = dx * scale, fz = dz * scale;
    let x = ways[i] + dx * t, z = ways[i + 2] + dz * t;
    if (this.bends) {
      // Round with a quadratic tangent to both stretches. Offset along its normal
      // so a corner in the centreline cannot teleport the outer lane sideways.
      let lo = 0, hi = this.bends.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (this.bends[mid].d + this.bends[mid].radius < d) lo = mid + 1;
        else hi = mid;
      }
      const bend = this.bends[lo], dist = d - bend.d;
      if (Math.abs(dist) < bend.radius) {
        const u = 0.5 * (1 - Math.abs(dist) / bend.radius);
        x += bend.dx * bend.radius * u * u;
        z += bend.dz * bend.radius * u * u;
        const change = dist < 0 ? this.dir * u : -this.dir * u;
        fx += bend.dx * change;
        fz += bend.dz * change;
        const norm = 1 / Math.sqrt(fx * fx + fz * fz + 1e-12);
        fx *= norm;
        fz *= norm;
      }
    }
    x -= fz * lateral;
    z += fx * lateral;
    out[at] = offset[0] + cos * x - sin * z;
    out[at + 1] = offset[1] + ways[i + 1] + dy * t;
    out[at + 2] = offset[2] + sin * x + cos * z;
    out[8] = cos * fx - sin * fz;
    out[9] = scale * dy;
    out[10] = sin * fx + cos * fz;
    if (this.entry && s < TAPER_M) this.shift(this.entry, s, -1, slot, out, at);
    if (this.exit && this.length - s < TAPER_M) this.shift(this.exit, this.length - s, 1, slot, out, at);
  }

  /** Apply the same cubic taper to the position and its derivative to the heading, even at rest. */
  private shift(delta: Float32Array, distance: number, sign: number, slot: number, out: Float32Array, at: number): void {
    const length = Math.min(TAPER_M, this.length);
    const t = 1 - distance / length;
    const weight = t * t * (3 - 2 * t);
    const slope = sign * 6 * t * (1 - t) / length;
    const tangent = -sign * distance * t * t;
    const derivative = t * (3 * t - 2);
    for (let k = 0; k < 3; k++) {
      const position = delta[slot * 6 + k], heading = delta[slot * 6 + 3 + k];
      out[8 + k] += position * slope + heading * derivative;
      out[at + k] += position * weight + heading * tangent;
    }
  }
}

const TAPER_M = 32;
const GRAPH_MARGIN_M = 500;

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
    // Group the parallel lanes of each clipped run. Only the first lane in each direction
    // participates in endpoint matching, regardless of the number of lanes on the other side.
    const after = (row: number) => row + LANE_STRIDE + lanes[row + 7] * STOP_STRIDE;
    for (let row = 0; row < lanes.length;) {
      let next = after(row);
      while (next < lanes.length && lanes[next] === lanes[row] && lanes[next + 8] === lanes[row + 8]) {
        next = after(next);
      }
      let first = lanes[row] * WAY_PIECE_FLOATS;
      const end = first + lanes[row + 1] * WAY_PIECE_FLOATS;
      for (let i = first; i < end; i += WAY_PIECE_FLOATS) {
        if (i + WAY_PIECE_FLOATS === end || ways[i + 11] - ways[i + 7] > 0.05) {
          if (ways[i + 7] > ways[first + 3]) {
            const group: Lane[] = [];
            for (let r = row; r < next; r = after(r)) group.push(new Lane(this, r, first, i, group));
            runs.push(group[0]);
          }
          first = i + WAY_PIECE_FLOATS;
        }
      }
      row = next;
    }
    return this.runs = runs;
  }
}

interface Branch {
  from: Lane;
  to: Lane;
  right: boolean;
  cosine: number;
}

/** Keep the best through pairing for the lattice and record the remaining directed exits. */
function linkRoads(lanes: Lane[], eye: vec3, radius: number): Branch[] {
  let horizontal2 = 0;
  const links: Branch[] = [];
  const starts = new Map<number, Lane>();
  // Endpoints are already on the centreline. Read the outermost piece directly.
  const endpoint = (lane: Lane, start: boolean) => {
    const { ways, offset, cos, sin } = lane.tile;
    const i = start === (lane.dir > 0) ? lane.first : lane.last + 4;
    const x = offset[0] + cos * ways[i] - sin * ways[i + 2];
    const z = offset[2] + sin * ways[i] + cos * ways[i + 2];
    if (!start) horizontal2 = (x - eye[0]) ** 2 + (z - eye[2]) ** 2;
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
    lane.atStart = starts.get(key);
    starts.set(key, lane);
  }
  for (const lane of lanes) {
    const list = starts.get(endpoint(lane, false));
    if (!list) continue;
    heading(lane, false);
    const dx = x, dz = z, height = y;
    const close = horizontal2 + (height - eye[1]) ** 2 <= radius * radius;
    let best = 0.97;
    for (let candidate: Lane | undefined = list; candidate; candidate = candidate.atStart) {
      if (candidate === lane) continue;
      heading(candidate, true);
      if (Math.abs(y - height) > 2) continue;
      const score = dx * x + dz * z;
      // Exclude U-turns, including the reverse direction of the same piece.
      if (close && score > -0.8) links.push({ from: lane, to: candidate, right: dx * z > dz * x, cosine: score });
      // A side road encountered first must not claim the main road's continuation.
      if (score > best && (!candidate.prev || score > candidate.match)) {
        best = score;
        lane.next = candidate;
      }
    }
    if (lane.next) {
      if (lane.next.prev) lane.next.prev.next = undefined;
      lane.next.prev = lane;
      lane.next.match = best;
    }
  }
  return links.filter(link => link.from.next !== link.to);
}

/** Match the ends in world space, so bends and tile transforms cannot introduce a lateral jump.
 * The narrower end owns the common path. Extra lanes taper into it before the join, or fan out
 * after it. For equal widths both sides share the correction. */
function join(a: Lane, b: Lane, scratch: Float32Array): void {
  const slots = a.variants;
  let entry: Float32Array | undefined, exit: Float32Array | undefined;
  const weight = a.parallel.length > b.parallel.length ? 1 : a.parallel.length < b.parallel.length ? 0 : 0.5;
  for (let i = 0; i < slots; i++) {
    a.sample(a.length, scratch, 0, i);
    scratch[12] = scratch[8];
    scratch[13] = scratch[9];
    scratch[14] = scratch[10];
    b.sample(0, scratch, 4, i);
    for (let k = 0; k < 3; k++) {
      const diff = scratch[4 + k] - scratch[k];
      // The two tapers also meet with the same tangent on shallow bends.
      const heading = (scratch[8 + k] - scratch[12 + k]) / 2;
      if (diff === 0 && Math.abs(heading) < 1e-4) continue;
      exit ??= new Float32Array(6 * slots);
      entry ??= new Float32Array(6 * slots);
      exit[i * 6 + k] = diff * weight;
      entry[i * 6 + k] = diff * (weight - 1);
      exit[i * 6 + 3 + k] = heading;
      entry[i * 6 + 3 + k] = -heading;
    }
  }
  a.exit = exit;
  b.entry = entry;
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

  update(tick: number, hour: number, eye: vec3, range: number, seek: boolean): void {
    if (seek) this.flow = undefined;
    // Once routed, only boundary arrivals and newly visible queues need the field.
    if (this.lanes[0].nearby) {
      let needed = false;
      for (const lane of this.lanes) if (lane.feed) { needed = true; break; }
      if (!needed) return;
    }
    let close = false;
    for (let i = 0; i < this.positions.length; i += 3) {
      const dx = this.positions[i] - eye[0], dy = this.positions[i + 1] - eye[1], dz = this.positions[i + 2] - eye[2];
      if (dx * dx + dy * dy + dz * dz <= range * range) { close = true; break; }
    }
    for (let i = 0; i < this.lanes.length; i++) this.lanes[i].controlled = close;
    if (!close) return;
    const first = this.lanes[0];
    this.flow ??= new LaneFlow(this.length, first.speed, first.interval / CAR_PRESENT, this.seed, this.gates);
    this.flow.advance(tick, hour, trafficDensity(first, hour));
    this.cursor = 0;
    this.flow.cars(this.emit);
  }

  private emit = (id: number, from: number, to: number) => {
    while (this.cursor + 1 < this.lanes.length && from >= this.starts[this.cursor + 1]) this.cursor++;
    for (let k = this.cursor; k < this.lanes.length && this.starts[k] <= to; k++) {
      const lane = this.lanes[k];
      this.scene.place(lane, from - this.starts[k], to - this.starts[k], hash(id ^ Math.imul(this.seed, 0x9e3779b1)), true, id);
    }
  };
}

/** Free flow has a closed-form solution. Only nearby signals and junctions need a numerical step. */
export class TrafficScene {
  readonly near = new CarBatch();
  readonly far = new CarBatch();
  private readonly scratch = new Float32Array(CAR_STRIDE);
  private readonly lanes: Lane[] = [];
  private readonly tiles = new Set<TrafficTile>();
  private readonly corridors: Corridor[] = [];
  private routes = new Map<Lane, Route>();
  private readonly active: Route[] = [];
  private readonly pool: Vehicle[] = [];
  private readonly curve = new Float32Array(CAR_STRIDE);
  private readonly routeEye = new Float32Array(3);
  private readonly graphEye = new Float32Array(3);
  private admission = 1;
  private tick = NaN;
  private hour = NaN;
  private readonly eye = new Float32Array(3);
  private readonly planes = new Float32Array(16);
  private clip = false;
  private near2 = 0;
  private far2 = 0;

  private rebuild(tiles: TrafficTile[], eye: vec3, near: number): void {
    this.graphEye.set(eye);
    const previous = new Map<Lane, Corridor>();
    for (const corridor of this.corridors) previous.set(corridor.lanes[0], corridor);
    this.tiles.clear();
    this.lanes.length = this.corridors.length = 0;
    const roads: Lane[] = [];
    for (const tile of tiles) {
      this.tiles.add(tile);
      for (const road of tile.prepare()) {
        roads.push(road);
        road.visited = false;
        for (const lane of road.parallel) {
          lane.controlled = lane.nearby = lane.local = lane.feed = false;
          lane.centre = lane.offset;
          lane.entry = lane.exit = undefined;
          lane.streamSeed = lane.seed;
          lane.streamSpeed = lane.speed;
          lane.origin = lane.base;
          lane.interval = lane.spacing;
          lane.minimum = tile.lanes[lane.row + 10];
          lane.peak = tile.lanes[lane.row + 11];
          lane.streamDistance = 0;
          lane.span = lane.variants = 1;
        }
      }
    }
    // Keep the far lattice connected, but only build route choices within reach
    // of the detailed simulation before the next graph refresh.
    const branches = linkRoads(roads, eye, near + ROUTE_MARGIN_M + GRAPH_MARGIN_M);
    const junctions = new Map<Lane, Route[]>();
    for (const { from, to } of branches) {
      if (!junctions.has(from)) junctions.set(from, []);
      if (!junctions.has(to)) junctions.set(to, []);
    }
    const old = this.routes;
    this.routes = new Map();
    const register = (lane: Lane) => {
      const route = old.get(lane) ?? new Route(lane);
      route.clearLinks();
      this.routes.set(lane, route);
      junctions.get(lane.parallel[0])?.push(route);
      return route;
    };
    for (const road of roads) {
      if (road.visited) continue;
      if (!road.next && !road.prev) {
        for (const lane of road.parallel) {
          this.lanes.push(lane);
          if (junctions.has(road)) register(lane);
          if (lane.stops.length) this.corridors.push(new Corridor([lane], this, this.scratch, previous.get(lane)));
        }
        continue;
      }
      let first = road;
      while (first.prev && first.prev !== road) first = first.prev;
      const chain: Lane[] = [];
      let count = first.parallel.length;
      let signals = false;
      for (let p: Lane | undefined = first; p && !p.visited; p = p.next) {
        p.visited = true;
        count = Math.min(count, p.parallel.length);
        signals ||= p.stops.length > 0;
        chain.push(p);
      }
      const routed = chain.some(section => junctions.has(section));
      for (let i = 0; i < count; i++) {
        const path = this.connect(chain, i, count);
        if (routed) {
          const routes = path.map(register);
          for (let k = 1; k < routes.length; k++) routes[k - 1].link(routes[k], false, 5);
          if (chain[chain.length - 1].next === first) routes[routes.length - 1].link(routes[0], true, 5);
        }
        if (signals) this.corridors.push(new Corridor(path, this, this.scratch, previous.get(path[0])));
      }
    }
    for (const { from, to, right, cosine } of branches) {
      const sources = junctions.get(from)!, targets = junctions.get(to)!;
      for (let i = 0; i < sources.length; i++) {
        const source = sources[i];
        // Prefer the outer lane for an optional turn. At a T every lane needs an exit.
        if (from.next && i !== (right ? sources.length - 1 : 0)) continue;
        const index = from.next ? (right ? targets.length - 1 : 0)
          : Math.floor((i + 0.5) * targets.length / sources.length);
        source.link(targets[index], true, cosine > 0.7 ? 3 : 1, right && cosine < 0.7);
      }
    }
    for (const route of this.routes.values()) if (route.cars.length) route.restore(this.routes);
    // A retained tile must not keep an unloaded neighbour alive.
    for (const road of roads) road.atStart = road.prev = road.next = undefined;
  }

  /** Each through stream owns a contiguous group of lanes on every stretch. Its cars share one
   * longitudinal order through the bottleneck and alternate between lanes on the wider side. */
  private connect(chain: Lane[], index: number, count: number): Lane[] {
    const path: Lane[] = [];
    let variants = 1, length = 0, demand = 0, minimum = 0, peak = 0;
    for (const section of chain) {
      const group = section.parallel;
      const start = Math.round(index * group.length / count);
      const lane = group[start];
      lane.span = Math.round((index + 1) * group.length / count) - start;
      lane.pitch = lane.span > 1 ? group[start + 1].offset - lane.offset : 0;
      variants = Math.max(variants, lane.span);
      if (path.length) {
        lane.streamSeed = path[0].seed;
        lane.streamSpeed = path[0].speed;
        lane.origin = path[0].base + length;
        lane.streamDistance = length;
      }
      // Weight the daily profile by nominal vehicle count. Reclassifying a stretch of
      // a continuous road must not create or destroy cars at the join.
      const weight = lane.length * lane.span / lane.spacing;
      minimum += weight * lane.minimum;
      peak += weight * lane.peak;
      demand += weight;
      length += lane.length;
      path.push(lane);
    }
    // A widened junction often consists of several very short OSM ways. Do not send
    // a car out into a new lane and back again within less than one taper length.
    for (let i = 1; i < path.length - 1; i++) {
      const before = path[i - 1];
      if (before.parallel.length >= path[i].parallel.length) continue;
      let j = i, distance = 0;
      while (j < path.length && path[j].parallel.length > before.parallel.length && distance < TAPER_M) {
        distance += path[j++].length;
      }
      if (distance >= TAPER_M || j === path.length || path[j].parallel.length !== before.parallel.length) continue;
      for (let k = i; k < j; k++) {
        path[k].span = before.span;
        path[k].centre = before.centre;
        path[k].pitch = before.pitch;
      }
      i = j - 1;
    }
    // One shared lattice also covers unsignalled roads and the distant dots. Jitter can
    // shorten a headway by 40%, so keep at least 24 m between the unperturbed positions.
    const interval = Math.max(24, length / demand);
    for (let i = 0; i < path.length; i++) {
      const lane = path[i];
      lane.interval = interval;
      lane.minimum = minimum / demand;
      lane.peak = peak / demand;
      lane.variants = variants;
      if (i) join(path[i - 1], lane, this.scratch);
      this.lanes.push(lane);
    }
    return path;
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
    // The inspector can change solar time independently of the motion clock.
    const delta = Math.abs(hour - this.hour);
    const seek = Math.min(delta, 24 - delta) > 0.5 / 60;
    if (!changed && !seek && tick === this.tick && this.near2 === near * near && Math.abs(Math.sqrt(this.far2) - far) < 25 && !this.viewChanged(eye, planes)) return false;
    changed ||= this.near2 !== near * near ||
      Math.hypot(eye[0] - this.graphEye[0], eye[1] - this.graphEye[1], eye[2] - this.graphEye[2]) > GRAPH_MARGIN_M;
    if (changed) this.rebuild(tiles, eye, near);
    const reset = seek || !(tick >= this.tick && tick - this.tick <= 8);
    const advance = reset || tick !== this.tick;
    const start = reset ? tick : this.tick + 1;
    this.tick = tick;
    this.hour = hour;
    this.eye.set(eye);
    this.clip = !!planes && planes.length >= 4;
    if (planes && this.clip) for (let i = 0; i < 4; i++) this.planes.set(planes[i], i * 4);
    const refresh = reset || changed ||
      Math.hypot(eye[0] - this.routeEye[0], eye[1] - this.routeEye[1], eye[2] - this.routeEye[2]) > 60;
    this.near2 = near * near;
    this.far2 = far * far;
    this.near.count = this.far.count = 0;
    if (refresh) {
      this.routeEye.set(eye);
      this.active.length = 0;
      for (const route of this.routes.values()) {
        route.prepare(eye, near, reset, this.scratch, this.pool);
        if (route.active) this.active.push(route);
      }
      for (const route of this.active) route.setSource();
    }
    // Catch up short frame gaps before admitting this tick's new boundary traffic.
    if (advance) for (let t = start; t <= tick; t++) {
      for (const route of this.active) route.commit(this.pool);
      if (t < tick) this.stepRoutes(t, hour);
    }
    for (let i = 0; i < this.corridors.length; i++) this.corridors[i].update(tick, hour, eye, near + ROUTE_MARGIN_M, seek);
    for (let i = 0; i < this.lanes.length; i++) {
      const lane = this.lanes[i];
      if (lane.local && (!lane.feed || lane.controlled)) continue;
      const step = lane.streamSpeed / TRAFFIC_HZ;
      // Stable gaps and jitter keep the original free-flow lattice from looking like a convoy.
      const spacing = lane.interval;
      const phase = (tick * step - lane.origin) / spacing + hash(lane.streamSeed) / 4294967296;
      for (let id = Math.floor(phase + step / spacing + 0.4); ; id--) {
        const base = (phase - id) * spacing;
        if (base >= lane.length) break;
        const h = hash(id ^ Math.imul(lane.streamSeed, 0x9e3779b1));
        const rank = (h >>> 16) / (CAR_PRESENT * 65536);
        if (rank >= lane.peak) continue;
        const from = base + ((h >>> 16) & 255) * (0.4 / 256) * spacing;
        // Decide at entry to the whole stream. Cars already on the road keep their
        // appearance and trajectory as density changes, including across lane merges.
        const entryHour = hour - (lane.streamDistance + from) / (lane.streamSpeed * 3600);
        if (rank < trafficDensity(lane, entryHour)) this.place(lane, from, from + step, h, false, id);
      }
    }
    if (advance) this.stepRoutes(tick, hour);
    let count = 0, demand = 0;
    for (const route of this.active) {
      const lane = route.lane;
      count += route.cars.length;
      demand += lane.length * trafficDensity(lane, hour) / lane.interval;
      route.draw(this);
      route.cold = false;
      route.lane.feed = route.source;
    }
    // A clipped network can have many more entrances than exits. Meter arrivals
    // above nominal demand instead of allowing spillback to lock entire blocks.
    this.admission = Math.min(1, Math.max(0, 5 - 4 * count / Math.max(4, demand * CAR_PRESENT)));
    return true;
  }

  private stepRoutes(tick: number, hour: number): void {
    for (const route of this.active) {
      const cars = route.cars;
      route.space = Math.min(route.lane.length - 1e-6, cars.length ? cars[0].to - GAP_M : Infinity);
    }
    for (const route of this.active) route.advance(tick, hour);
  }

  place(lane: Lane, from: number, to: number, appearance: number, simulated: boolean, id: number, car?: Vehicle): void {
    if (to < 0 || from >= lane.length) return;
    const row = this.scratch;
    // Keep the same variant through successive changes such as 3 -> 2 -> 1 -> 3.
    const slot = lane.variants === 1 ? 0 : (id % lane.variants + lane.variants) % lane.variants;
    if (!car && lane.nearby) {
      if (lane.feed && simulated === lane.controlled) {
        const route = this.routes.get(lane)!;
        if (route.cold || hash(appearance) < this.admission * 4294967296) route.admit(appearance, id, from, to, this.pool);
      }
      if (lane.local || simulated) return;
    }
    if (car) sampleVehicle(car, lane, Math.max(0, from), row, 0, this.curve);
    else lane.sample(Math.max(0, from), row, 0, slot);
    const dx = row[0] - this.eye[0], dy = row[1] - this.eye[1], dz = row[2] - this.eye[2];
    const distance2 = dx * dx + dy * dy + dz * dz;
    if (distance2 > this.far2) return;
    if (distance2 <= this.near2) {
      if (!car && (lane.nearby || simulated !== lane.controlled)) return;
    } else if (simulated) return;
    if (this.clip) {
      const margin = 85 + Math.sqrt(distance2) * 0.15;
      const p = this.planes;
      for (let i = 0; i < 16; i += 4) {
        if (row[0] * p[i] + row[1] * p[i + 1] + row[2] * p[i + 2] + p[i + 3] < -margin) return;
      }
    }
    const batch = distance2 <= this.near2 ? this.near : this.far;
    row[12] = row[8];
    row[13] = row[9];
    row[14] = row[10];
    if (car) sampleVehicle(car, lane, Math.min(to, lane.length), row, 4, this.curve);
    else lane.sample(Math.min(to, lane.length), row, 4, slot);
    row[3] = from < 0 ? -from / (to - from) : 0;
    row[7] = to > lane.length ? (lane.length - from) / (to - from) : 1;
    row[11] = (appearance & 65535) + 65536 * lane.glow;
    const at = batch.reserve();
    batch.rows.set(row, at);
  }
}
