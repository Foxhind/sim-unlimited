import type { vec3 } from 'gl-matrix';
import type { Lane, TrafficTile } from './traffic-scene';
import type { Route } from './traffic-routes';

const GRAPH_MARGIN_M = 500;

interface Branch {
  to: Road;
  right: boolean;
  cosine: number;
}

/** Scene-owned links. A decoded tile never retains a neighbouring tile through this graph. */
export class Road {
  next?: Road;
  prev?: Road;
  laneCount = 0;
  match = 0;
  turnIn = false;
  readonly branches: Branch[] = [];
  readonly routes: Route[] = [];
  visited = false;
  closing = false;

  constructor(readonly lane: Lane, readonly start: Junction, readonly end: Junction) {}

  restore(routes: Map<Lane, Route>): void {
    for (const route of this.routes) if (route.cars.length) route.restore(routes);
  }
}

/** All decisions about pairing lanes belong to one centreline endpoint. */
export class Junction {
  readonly incoming: Road[] = [];
  readonly outgoing: Road[] = [];
  close = false;

  constructor(private x: number, private y: number, private z: number) {}

  get id(): number { return key(this.x, this.z); }

  within(eye: vec3, radius: number): boolean {
    return (this.x - eye[0]) ** 2 + (this.y - eye[1]) ** 2 + (this.z - eye[2]) ** 2 <= radius * radius;
  }

  match(): void {
    for (const road of this.outgoing) {
      road.prev = undefined;
      road.turnIn = false;
    }
    for (const road of this.incoming) {
      road.next = undefined;
      road.branches.length = 0;
      if (!this.outgoing.length) continue;
      heading(road.lane, false, arrival);
      let best = 0.97;
      // Visit starts in reverse insertion order, as in the original endpoint lists.
      for (let i = this.outgoing.length - 1; i >= 0; i--) {
        const other = this.outgoing[i];
        if (other === road) continue;
        heading(other.lane, true, departure);
        if (Math.abs(arrival.y - departure.y) > 2) continue;
        const cosine = arrival.x * departure.x + arrival.z * departure.z;
        if (this.close && cosine > -0.8) {
          road.branches.push({ to: other, right: arrival.x * departure.z > arrival.z * departure.x, cosine });
        }
        if (cosine > best && (!other.prev || cosine > other.match)) {
          best = cosine;
          road.next = other;
        }
      }
      if (road.next) {
        if (road.next.prev) road.next.prev.next = undefined;
        road.next.prev = road;
        road.next.match = best;
      }
    }
    // A later approach can win an earlier one's through pairing.
    for (const road of this.incoming) {
      let count = 0;
      for (const branch of road.branches) if (branch.to !== road.next) {
        branch.to.turnIn = true;
        road.branches[count++] = branch;
      }
      road.branches.length = count;
    }
  }

  /** A neighbouring chain can keep its lanes but need a new turn target. Each
   * junction owns only the exits into it and the entrances out of it. */
  linkRoutes(): void {
    for (const road of this.outgoing) for (const route of road.routes) route.incoming.length = 0;
    for (const road of this.incoming) {
      const sources = road.routes;
      let targetStart = 0;
      for (let i = 0; i < sources.length; i++) {
        const source = sources[i];
        source.clearExits();
        if (road.next) {
          const targets = road.next.routes;
          if (sources.length === targets.length || road.closing) {
            source.link(targets[Math.floor((i + 0.5) * targets.length / sources.length)], road.closing, 5);
          } else {
            // Only lanes sharing a taper slot connect. Adjacent slots may share both ends.
            const stream = source.lane.stream;
            const target = targets[targetStart].lane;
            let previous: Lane | undefined;
            for (let slot = 0; slot < stream.variants; slot++) {
              if (stream.physical(slot) !== source.lane) continue;
              const lane = target.physical(slot);
              if (lane !== previous) source.link(targets[lane.band], false, 5);
              previous = lane;
            }
            if (i + 1 === stream.band + stream.span) targetStart += target.span;
          }
        }
        for (const { to, right, cosine } of road.branches) {
          const targets = to.routes;
          // Prefer the outer lane for an optional turn. At a T every lane needs an exit.
          if (road.next && i !== (right ? sources.length - 1 : 0)) continue;
          const index = road.next ? (right ? targets.length - 1 : 0)
            : Math.floor((i + 0.5) * targets.length / sources.length);
          source.link(targets[index], true, cosine > 0.7 ? 3 : 1, right && cosine < 0.7, cosine);
        }
      }
    }
  }
}

const arrival = { x: 0, y: 0, z: 0 }, departure = { ...arrival };

function heading(lane: Lane, start: boolean, out: typeof arrival): void {
  const { ways, offset, cos, sin } = lane.tile;
  const front = start === (lane.dir > 0);
  const i = front ? lane.first : lane.last;
  const dx = ways[i + 4] - ways[i], dz = ways[i + 6] - ways[i + 2];
  const scale = lane.dir / Math.sqrt(dx * dx + dz * dz + 1e-12);
  out.x = scale * (cos * dx - sin * dz);
  out.z = scale * (sin * dx + cos * dz);
  out.y = offset[1] + ways[i + (front ? 1 : 5)];
}

function key(x: number, z: number): number {
  return Math.round(x) * 1048576 + Math.round(z);
}

/** Index endpoints once per tile. A changed pairing can affect spacing and lane counts
 * along the entire straight chain, but never across a turn into another chain. */
export class TrafficGraph {
  readonly tiles = new Map<TrafficTile, Road[]>();
  private readonly nodes = new Map<number, Junction>();
  private readonly centre = new Float32Array(3);
  private radius = -1;

  moved(eye: vec3): boolean {
    return Math.hypot(eye[0] - this.centre[0], eye[1] - this.centre[1], eye[2] - this.centre[2]) > GRAPH_MARGIN_M;
  }

  private endpoint(lane: Lane, start: boolean): Junction {
    const { ways, offset, cos, sin } = lane.tile;
    const i = start === (lane.dir > 0) ? lane.first : lane.last + 4;
    const x = offset[0] + cos * ways[i] - sin * ways[i + 2];
    const z = offset[2] + sin * ways[i] + cos * ways[i + 2];
    const id = key(x, z);
    let node = this.nodes.get(id);
    if (!node) {
      node = new Junction(x, offset[1] + ways[i + 1], z);
      this.nodes.set(id, node);
    }
    return node;
  }

  update(tiles: TrafficTile[], eye: vec3, range: number, rebased: boolean) {
    const dirty = new Set<Junction>();
    const removed: Road[] = [];
    const wanted = new Set(tiles);
    for (const [tile, roads] of this.tiles) {
      if (!rebased && wanted.has(tile)) continue;
      this.tiles.delete(tile);
      for (const road of roads) {
        removed.push(road);
        if (rebased) continue;
        const { start, end } = road;
        start.outgoing.splice(start.outgoing.indexOf(road), 1);
        end.incoming.splice(end.incoming.indexOf(road), 1);
        dirty.add(start);
        dirty.add(end);
      }
    }
    if (rebased) this.nodes.clear();
    if (rebased || this.radius !== range + GRAPH_MARGIN_M || this.moved(eye)) {
      this.centre.set(eye);
      this.radius = range + GRAPH_MARGIN_M;
      for (const node of this.nodes.values()) {
        if (node.close !== node.within(eye, this.radius)) dirty.add(node);
      }
    }
    for (const tile of tiles) {
      if (this.tiles.has(tile)) continue;
      const roads: Road[] = [];
      this.tiles.set(tile, roads);
      for (const lane of tile.prepare()) {
        const road = new Road(lane, this.endpoint(lane, true), this.endpoint(lane, false));
        roads.push(road);
        road.start.outgoing.push(road);
        road.end.incoming.push(road);
        dirty.add(road.start);
        dirty.add(road.end);
      }
    }
    for (const node of dirty) {
      if (!node.incoming.length && !node.outgoing.length) {
        this.nodes.delete(node.id);
        continue;
      }
      node.close = node.within(this.centre, this.radius);
      node.match();
    }

    const chains: Road[][] = [];
    const relink = new Set<Junction>();
    const collect = (road: Road) => {
      if (road.visited) return;
      let first = road;
      while (first.prev && first.prev !== road) first = first.prev;
      const chain: Road[] = [];
      for (let p: Road | undefined = first; p && !p.visited; p = p.next) {
        p.visited = true;
        p.closing = p.next === first;
        chain.push(p);
        relink.add(p.start);
        relink.add(p.end);
      }
      chains.push(chain);
    };
    for (const node of dirty) {
      for (const road of node.incoming) collect(road);
      for (const road of node.outgoing) collect(road);
    }
    for (const chain of chains) for (const road of chain) road.visited = false;
    return { removed, chains, relink };
  }
}
