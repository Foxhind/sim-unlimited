import { colour, RAMP, rampIndex, selfLit } from '../engine/palette';
import { parseLength } from './building-mesher';
import { clipSegment } from './clip';
import type { OverheadBlocker } from './deck-clearance';
import { EARTH_R, enuToLatLon, latLonToEnu, mercatorYToLat, tileBounds, tileCenter, tileLattice, type Tile, type Vec3 } from './geodesy';
import { pushPrism } from './mast-mesher';
import type { LonLat, OsmLine, OsmPoint } from './osm-types';
import { roadReachBounds } from './overpass';
import { metresBetween } from './road-net';
import type { P2 } from './ribbon-shapes';
import { LENS_RGB } from './traffic-signals';
import { isBridge, isTunnel, RAIL_KINDS, roadLayer } from './way-styles';

const CONTACT_M = 5.5;
const MAST_WIDTH_M = 0.29;
const TRAM_CONTACT_M = 5.6;
const MESSENGER_M = 1.25;
const SAG_M = 0.68;
const WIRE_STEP_M = 8;
// A fixed Mercator grid gives the same supports for a way clipped to different tile buffers.
const WORLD_M = 2 * Math.PI * EARTH_R;
const world = tileLattice({ z: 0, x: 0, y: 0 }, WORLD_M);
const SUPPORT_SPACING = 75;
const TRAM_SPACING = 55;
const CELL_M = 20;
const APPROACH_M = 45;
const SIGNAL_REACH_M = 100;
// A link this short has no room for two independent setbacks. Treat both turnouts as one throat.
const THROAT_LINK_M = 2 * APPROACH_M;
const MAPPED_REACH_M = 6;
/** Height of the bottom of a standard trackside signal head above the rail. */
const SIGNAL_POST_M = 1.8;

const CONCRETE = colour(159, 158, 149);
const STEEL = colour(101, 117, 114);
const HEAD = colour(40, 43, 44);
const CONTACT = rampIndex(RAMP.ASPHALT, 5);
const MESSENGER = rampIndex(RAMP.HULL_DARK, 7);

interface Track {
  line: OsmLine;
  layer: number;
  bridge: boolean;
  hidden: boolean;
  overhead: boolean;
  segments: Segment[];
}

interface TrackNode {
  ll: LonLat;
  p: P2;
  legs: Leg[];
  switchLayer?: number;
}

interface Segment {
  track: Track;
  a: TrackNode;
  b: TrackNode;
  /** ENU station from the start of the original way, as used by the road levels. */
  d: number;
  length: number;
  dx: number;
  dz: number;
}

interface Leg {
  seg: Segment;
  forward: boolean;
}

interface Site {
  seg: Segment;
  t: number;
}

type SignalKind = 'main' | 'repeater' | 'distant' | 'shunting';
type SignalNetwork = 'RU' | 'DE' | 'FR' | 'GB' | 'PL';
interface Signal extends Site {
  facing: 1 | -1;
  side?: string;
  kind: SignalKind;
  dwarf?: boolean;
  height?: number;
  inactive?: boolean;
  mapped?: boolean;
  network?: SignalNetwork;
}

interface MappedSignal {
  t: number;
  facing: Signal['facing'];
  main: boolean;
  network?: SignalNetwork;
}

export interface RailInfrastructure {
  vertices: Float32Array;
  ramps: Uint32Array;
  /** Contact and messenger wires and droppers as packed endpoint pairs. */
  wires: Float32Array;
}

function hasOverheadWire(tags: OsmLine['tags']): boolean {
  return tags.electrified === 'contact_line' || (tags.electrified === 'yes' && tags.railway !== 'subway');
}

function hiddenTrack(tags: OsmLine['tags']): boolean {
  return isTunnel(tags) || tags.location === 'underwater' || tags.indoor === 'yes' || Number(tags.layer) < 0;
}

const SIGNAL_ROLES = ['combined', 'main', 'main_repeated', 'distant', 'shunting', 'minor', 'crossing'] as const;

function signalType(tags: OsmPoint['tags']): Pick<Signal, 'kind' | 'dwarf' | 'height' | 'inactive'> | undefined {
  for (const role of SIGNAL_ROLES) {
    const key = 'railway:signal:' + role;
    if (!tags[key] || tags[key] === 'no') continue;
    if (['semaphore', 'sign'].includes(tags[key + ':form'])) continue;
    const h = tags[key + ':height'], metres = parseLength(h);
    const kind: SignalKind = role === 'main' || role === 'combined' ? 'main' : role === 'main_repeated' ? 'repeater'
      : role === 'minor' || role === 'shunting' ? 'shunting' : 'distant';
    return {
      kind, dwarf: h === 'dwarf',
      height: metres !== undefined && metres >= 0.5 && metres <= 20 ? metres : undefined,
      inactive: tags[key + ':deactivated'] === 'yes',
    };
  }
  // A bare signal node carries no information about the head. Explicit board-only nodes do.
  if (!Object.keys(tags).some((k) => k.startsWith('railway:signal:') &&
    !['railway:signal:position', 'railway:signal:direction'].includes(k))) return { kind: 'main' };
}

function signalNetwork(tags: OsmPoint['tags']): SignalNetwork | undefined {
  // Use explicit railway signalling codes as local evidence for the network's conventions.
  for (const role of SIGNAL_ROLES) {
    const code = tags[`railway:signal:${role}`]?.split(':', 1)[0].toUpperCase();
    if (code === 'RU' || code === 'RU-RZD') return 'RU';
    if (code === 'DE-ESO') return 'DE';
    if (code === 'FR') return 'FR';
    if (code === 'GB-NR') return 'GB';
    if (code === 'PL-PKP') return 'PL';
  }
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const pointAt = ({ a, b }: Segment, t: number): LonLat => t === 0 ? a.ll : t === 1 ? b.ll
  : [lerp(a.ll[0], b.ll[0], t), lerp(a.ll[1], b.ll[1], t)];
const projectedAt = ({ a, b }: Segment, t: number): P2 => [lerp(a.p[0], b.p[0], t), lerp(a.p[1], b.p[1], t)];

function nearestOn(seg: Segment, x: number, z: number): { t: number; distance: number } {
  const dx = x - seg.a.p[0], dz = z - seg.a.p[1];
  const t = Math.max(0, Math.min(1, (dx * seg.dx + dz * seg.dz) / seg.length));
  return { t, distance: Math.hypot(dx - t * seg.length * seg.dx, dz - t * seg.length * seg.dz) };
}

function along(leg: Leg): P2 {
  const sense = leg.forward ? 1 : -1;
  return [leg.seg.dx * sense, leg.seg.dz * sense];
}

function inferredTrack({ line, hidden, bridge }: Track): boolean {
  const { railway, service, usage } = line.tags;
  return !hidden && !bridge && !service && (railway === 'rail' || railway === 'narrow_gauge' || railway === 'light_rail') &&
    (!usage || usage === 'main' || usage === 'branch');
}

function findTurnouts(nodes: Iterable<TrackNode>): Map<TrackNode, Map<number, Leg[]>> {
  const turnouts = new Map<TrackNode, Map<number, Leg[]>>();
  for (const node of nodes) {
    if (node.legs.length < (node.switchLayer === undefined ? 3 : 2)) continue;
    const byLayer = new Map<number, Leg[]>();
    for (const leg of node.legs) {
      const { layer, hidden, bridge } = leg.seg.track;
      if (hidden || bridge) continue;
      const legs = byLayer.get(layer);
      if (legs) legs.push(leg);
      else byLayer.set(layer, [leg]);
    }
    for (const [layer, legs] of byLayer) {
      if (node.switchLayer === layer && legs.length >= 2) continue;
      // Two nearly straight paths can cross even at a shallow angle without forming a turnout.
      const directions = legs.map(along);
      const [first, ...others] = directions;
      const opposite = ([x, z]: P2, [ox, oz]: P2) => x * ox + z * oz < -0.98;
      const diamond = legs.length === 4 && others.some((direction, i) =>
        opposite(first, direction) && opposite(others[(i + 1) % 3], others[(i + 2) % 3]));
      const branches = directions.some(([x, z], i) => directions.slice(i + 1).some(([ox, oz]) => x * ox + z * oz > 0.7));
      if (legs.length < 3 || diamond || !branches) byLayer.delete(layer);
    }
    if (byLayer.size) turnouts.set(node, byLayer);
  }
  return turnouts;
}

/** Find a free external approach. Short links work transitively without tracing the whole throat. */
function walkApproach(
  first: Leg, turnouts: ReadonlyMap<TrackNode, ReadonlyMap<number, Leg[]>>,
  mapped: ReadonlyMap<Segment, MappedSignal[]>,
): Signal | undefined {
  let leg = first;
  let walked = 0;
  let signal: Signal | undefined;
  const networks = new Set<SignalNetwork>();
  while (walked < SIGNAL_REACH_M) {
    const { forward, seg } = leg;
    const { layer, hidden, bridge } = seg.track;
    if (hidden || bridge) break;
    // Use the same track distances in every tile that sees this approach.
    const length = metresBetween(...seg.a.ll, ...seg.b.ll);
    const facing = forward ? -1 : 1;
    for (const item of mapped.get(seg) ?? []) {
      if (walked + length * (forward ? item.t : 1 - item.t) > SIGNAL_REACH_M) continue;
      if (item.main && item.facing === facing) return;
      if (item.network) networks.add(item.network);
    }
    walked += length;
    if (!signal && walked >= APPROACH_M) {
      const t = (walked - APPROACH_M) / length;
      signal = { seg, t: forward ? 1 - t : t, facing, kind: 'main' };
    }
    const node = forward ? seg.b : seg.a;
    if (turnouts.get(node)?.has(layer)) {
      if (walked <= THROAT_LINK_M) return;
      break;
    }
    if (walked >= SIGNAL_REACH_M) break;
    const legs = node.legs.filter((l) => l.seg.track.layer === layer);
    if (legs.length !== 2) break;
    leg = legs.find((l) => l.seg !== seg)!;
  }
  if (signal && networks.size === 1) signal.network = networks.values().next().value;
  return signal;
}

export function buildRailInfrastructure(
  tile: Tile, lines: readonly OsmLine[], points: readonly OsmPoint[],
  railHeight: (line: OsmLine, at: LonLat, d: number) => number, groundHeight: (at: LonLat) => number,
  blocks?: OverheadBlocker,
  roadUnderMast?: (at: LonLat, radius: number) => boolean,
): RailInfrastructure {
  const center = tileCenter(tile), bounds = tileBounds(tile), reach = roadReachBounds(bounds);
  const owns = ([lon, lat]: LonLat) => lon >= bounds.west && lon < bounds.east && lat > bounds.south && lat <= bounds.north;
  const project = ([lon, lat]: LonLat): P2 => {
    const [x, n] = latLonToEnu(center, lat, lon, 0);
    return [x, -n];
  };
  const unproject = (x: number, z: number): LonLat => {
    const { lon, lat } = enuToLatLon(center, x, -z, 0);
    return [lon, lat];
  };

  const nodes = new Map<string, TrackNode>();
  const tracks: Track[] = [];
  const cells = new Map<string, Set<Segment>>();
  for (const line of lines) {
    if (!RAIL_KINDS.has(line.tags.railway)) continue;
    const hidden = hiddenTrack(line.tags);
    const track: Track = {
      line, layer: hidden ? Number(line.tags.layer) || -1 : roadLayer(line.tags), bridge: isBridge(line.tags),
      hidden, overhead: !hidden && hasOverheadWire(line.tags), segments: [],
    };
    let d = 0;
    const path = line.points.map((ll) => {
      const key = ll.join(',');
      let node = nodes.get(key);
      if (!node) nodes.set(key, node = { ll, p: project(ll), legs: [] });
      return node;
    });
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], dx = b.p[0] - a.p[0], dz = b.p[1] - a.p[1];
      const length = Math.hypot(dx, dz);
      if (length < 1e-6) continue;
      const seg = { track, a, b, d, length, dx: dx / length, dz: dz / length };
      d += length;
      track.segments.push(seg);
      a.legs.push({ seg, forward: true });
      b.legs.push({ seg, forward: false });
      const cut = clipSegment(a.ll, b.ll, reach);
      if (!cut) continue;
      const n = Math.max(1, Math.ceil((cut[1] - cut[0]) * length / (CELL_M / 2)));
      for (let j = 0; j <= n; j++) {
        const [x, z] = projectedAt(seg, lerp(cut[0], cut[1], j / n));
        const key = `${Math.floor(x / CELL_M)},${Math.floor(z / CELL_M)}`;
        let set = cells.get(key);
        if (!set) cells.set(key, set = new Set());
        set.add(seg);
      }
    }
    if (track.segments.length) tracks.push(track);
  }

  function nearby(x: number, z: number): Set<Segment> {
    const found = new Set<Segment>();
    const col = Math.floor(x / CELL_M), row = Math.floor(z / CELL_M);
    for (let i = col - 1; i <= col + 1; i++) for (let j = row - 1; j <= row + 1; j++) {
      for (const seg of cells.get(`${i},${j}`) ?? []) found.add(seg);
    }
    return found;
  }
  function clearOfTracks(x: number, z: number, layer: number): boolean {
    for (const seg of nearby(x, z)) {
      if (!seg.track.hidden && seg.track.layer === layer && nearestOn(seg, x, z).distance < 1.8) return false;
    }
    return true;
  }

  const vertices: number[] = [], ramps: number[] = [], wires: number[] = [];
  const linePair = (a: Vec3, b: Vec3, index: number) => wires.push(...a, index, ...b, index);
  const member = (a: Vec3, b: Vec3, ramp: number, thickness: number) => {
    pushPrism(vertices, ramps, ramp, a, b, thickness);
  };
  const heightAt = (seg: Segment, t: number) => railHeight(seg.track.line, pointAt(seg, t), seg.d + seg.length * t);
  const mappedMasts = new Map<Track, (Site & { at: LonLat })[]>();
  for (const p of points) {
    if (p.tags.power !== 'catenary_mast') continue;
    const [x, z] = project(p.at);
    let best = 14;
    let site: Site | undefined;
    for (const seg of nearby(x, z)) {
      if (!seg.track.overhead) continue;
      const { t, distance } = nearestOn(seg, x, z);
      if (distance < best) {
        site = { seg, t };
        best = distance;
      }
    }
    if (!site) continue;
    const track = site.seg.track;
    const list = mappedMasts.get(track);
    const value = { ...site, at: p.at };
    if (list) list.push(value); else mappedMasts.set(track, [value]);
  }

  function support({ seg, t }: Site, contact: number, messenger: boolean, mappedAt?: LonLat): void {
    const at = mappedAt ?? pointAt(seg, t);
    if (!owns(at)) return;
    const [x, z] = projectedAt(seg, t);
    const tram = seg.track.line.tags.railway === 'tram';
    const offset = seg.track.bridge ? 2.55 : tram ? 2.65 : 3.1;
    // Prefer a consistent side on ways whose OSM directions are reversed.
    const sign = (Math.abs(seg.dx) >= Math.abs(seg.dz) ? seg.dx : seg.dz) >= 0 ? 1 : -1;
    const nx = -seg.dz * sign, nz = seg.dx * sign;
    const mounts = seg.track.bridge ? [offset, -offset, 2, -2] : [offset, -offset, 2, -2, offset + 1.3, -offset - 1.3];
    const feet = mappedAt ? [project(mappedAt)] : mounts.map((side): P2 => [x + nx * side, z + nz * side]);
    for (const [px, pz] of feet) {
      if (!mappedAt && !clearOfTracks(px, pz, seg.track.layer)) continue;
      const deck = heightAt(seg, t), wire = deck + contact;
      const footAt = unproject(px, pz);
      const radius = MAST_WIDTH_M * Math.SQRT1_2;
      if (!seg.track.bridge && roadUnderMast?.(footAt, radius)) continue;
      const base = seg.track.bridge ? deck - 0.05 : groundHeight(footAt);
      if (base >= wire - 1) continue;
      const top = wire + (messenger ? MESSENGER_M + 0.32 : 0.75);
      const foot: Vec3 = [px, base, pz], crown: Vec3 = [px, top, pz];
      const heel: Vec3 = [px, wire - 0.85, pz], tip: Vec3 = [x, wire + 0.08, z];
      const brace: Vec3 = [px, top - 0.15, pz], wireMount: Vec3 = [x, messenger ? wire + MESSENGER_M : wire + 0.08, z];
      const tags = seg.track.line.tags;
      if (blocks?.(foot, crown, radius, base, tags) ||
          blocks?.(heel, tip, 0.095 * Math.SQRT1_2, base, tags) ||
          blocks?.(brace, wireMount, 0.07 * Math.SQRT1_2, base, tags)) continue;
      member(foot, crown, CONCRETE, MAST_WIDTH_M);
      member(heel, tip, STEEL, 0.095);
      member(brace, wireMount, STEEL, 0.07);
      return;
    }
  }

  for (const track of tracks) {
    if (!track.overhead) continue;
    const tram = track.line.tags.railway === 'tram';
    const contact = tram ? TRAM_CONTACT_M : CONTACT_M;
    const contactType = track.line.tags['electrified:contact_line'];
    const messenger = contactType === 'catenary' || (!tram && contactType !== 'rail' && contactType !== 'trolley-type');
    const spacing = tram ? TRAM_SPACING : SUPPORT_SPACING;
    const { segments } = track;
    const start = segments[0], end = segments[segments.length - 1];
    // Endpoints keep the messenger height continuous where OSM splits a line into several ways.
    const stations: Site[] = [{ seg: start, t: 0 }];
    let lastD = 0;
    const stationOf = (s: Site) => s.seg.d + s.seg.length * s.t;
    for (const seg of segments) {
      const cut = clipSegment(seg.a.ll, seg.b.ll, reach);
      if (!cut) continue;
      const a = world(seg.a.ll), b = world(seg.b.ll);
      const axis = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? 0 : 1;
      const delta = b[axis] - a[axis];
      if (Math.abs(delta) < 1e-6) continue;
      const step = Math.sign(delta);
      const from = world(pointAt(seg, cut[0]))[axis], to = world(pointAt(seg, cut[1]))[axis];
      const first = step > 0 ? Math.ceil(from / spacing) : Math.floor(from / spacing);
      for (let k = first; step * (k * spacing - to) < 0; k += step) {
        const t = axis === 0 ? (k * spacing - a[axis]) / delta :
          (mercatorYToLat(k * spacing / WORLD_M) - seg.a.ll[1]) / (seg.b.ll[1] - seg.a.ll[1]);
        const d = seg.d + t * seg.length;
        if (d <= lastD + 5 || d >= end.d + end.length - 5) continue;
        stations.push({ seg, t });
        lastD = d;
      }
    }
    stations.push({ seg: end, t: 1 });
    const mappedSites = mappedMasts.get(track) ?? [];
    const firstD = stationOf(stations[0]), last = stationOf(stations[stations.length - 1]);
    const marked = mappedSites.map(stationOf);
    const distances = [...new Set([
      ...stations.map(stationOf).filter((d) => d === firstD || d === last || !marked.some((m) => Math.abs(m - d) < spacing * 0.55)),
      ...marked,
    ])].sort((a, b) => a - b);
    for (const site of mappedSites) support(site, contact, messenger, site.at);
    stations.forEach((site, i) => {
      if (marked.some((m) => Math.abs(m - stationOf(site)) < spacing * 0.55)) return;
      const node = i === 0 ? start.a : i === stations.length - 1 ? end.b : undefined;
      const continued = node?.legs.some((leg) => {
        const other = leg.seg.track;
        if (leg.seg === site.seg || !other.overhead) return false;
        if (other.layer === track.layer) return true;
        if (track.bridge || !other.bridge || other.line.tags.railway !== track.line.tags.railway) return false;
        // A bridge owns the mast at its joint with an approach, even when the layer tag changes.
        const [dx, dz] = along(leg);
        const sign = site.t === 0 ? 1 : -1;
        return sign * (site.seg.dx * dx + site.seg.dz * dz) < -Math.SQRT1_2;
      });
      if (continued) return;
      support(site, contact, messenger);
    });

    let span = 0;
    function wireAt(seg: Segment, t: number): { contact: Vec3; messenger: Vec3 } {
      const [x, z] = projectedAt(seg, t), y = heightAt(seg, t) + contact;
      const d = seg.d + seg.length * t;
      const a = distances[span], b = distances[span + 1];
      const u = Math.max(0, Math.min(1, (d - a) / (b - a)));
      return { contact: [x, y, z], messenger: [x, y + MESSENGER_M - 4 * SAG_M * u * (1 - u), z] };
    }
    for (const seg of segments) {
      const cut = clipSegment(seg.a.ll, seg.b.ll, bounds);
      if (!cut || cut[0] >= cut[1] || !owns(pointAt(seg, (cut[0] + cut[1]) / 2))) continue;
      const [from, to] = cut;
      const endD = seg.d + seg.length * to;
      let t = from;
      let previous: ReturnType<typeof wireAt> | undefined;
      while (t < to - 1e-9) {
        const d = seg.d + seg.length * t;
        while (span + 2 < distances.length && distances[span + 1] <= d + 1e-6) span++;
        const spanStart = distances[span], spanEnd = distances[span + 1];
        // Keep droppers at the same stations through OSM vertices and tile edges.
        const step = (spanEnd - spanStart) / Math.ceil((spanEnd - spanStart) / WIRE_STEP_M);
        const k = Math.floor((d - spanStart + 1e-6) / step);
        const nextD = Math.min(endD, spanEnd, spanStart + (k + 1) * step);
        const next = (nextD - seg.d) / seg.length;
        const a = previous ?? wireAt(seg, t), b = wireAt(seg, next);
        if (messenger && k > 0 && Math.abs(d - spanStart - k * step) < 1e-6 && owns(pointAt(seg, t))) {
          linePair(a.contact, a.messenger, MESSENGER);
        }
        linePair(a.contact, b.contact, CONTACT);
        if (messenger) linePair(a.messenger, b.messenger, MESSENGER);
        previous = b;
        t = next;
      }
    }
  }

  const mapped = new Map<Segment, MappedSignal[]>();
  const signals: Signal[] = [];
  for (const point of points) {
    const { at, tags } = point;
    if (tags.railway === 'switch') {
      const node = nodes.get(at.join(','));
      if (node && !hiddenTrack(tags)) node.switchLayer = roadLayer(tags);
      continue;
    }
    if (tags.railway !== 'signal' || hiddenTrack(tags)) continue;
    const type = signalType(tags);
    // Mapped main boards and semaphores still mark a controlled approach even without a light head.
    const isMain = type?.kind === 'main' || ['railway:signal:main', 'railway:signal:combined'].some((key) => tags[key] && tags[key] !== 'no');
    const network = signalNetwork(tags);
    if (!type && !isMain && !network) continue;
    const [x, z] = project(at);
    let site: Site | undefined;
    let distance = MAPPED_REACH_M;
    for (const seg of nearby(x, z)) {
      if (tags.layer !== undefined && seg.track.layer !== Number(tags.layer)) continue;
      const near = nearestOn(seg, x, z);
      if (near.distance >= distance) continue;
      site = { seg, t: near.t };
      distance = near.distance;
    }
    if (!site || site.seg.track.hidden) continue;
    const direction = tags['railway:signal:direction'];
    const side = tags['railway:signal:position'];
    const faces: (1 | -1)[] = direction === 'both' ? [1, -1] : [direction === 'backward' ? -1 : 1];
    for (const facing of faces) {
      if (isMain || network) {
        const entry = { t: site.t, facing, main: isMain, network };
        const list = mapped.get(site.seg);
        if (list) list.push(entry);
        else mapped.set(site.seg, [entry]);
      }
      if (type && owns(at)) signals.push({ ...site, ...type, facing, side, mapped: true, network });
    }
  }

  const turnouts = findTurnouts(nodes.values());
  for (const byLayer of turnouts.values()) {
    for (const legs of byLayer.values()) {
      for (const leg of legs) {
        if (!inferredTrack(leg.seg.track)) continue;
        const signal = walkApproach(leg, turnouts, mapped);
        if (signal && owns(pointAt(signal.seg, signal.t))) signals.push(signal);
      }
    }
  }

  // Faces point towards an approaching train. A head over the track hangs from a short bracket.
  const drawnPoles = new Set<string>();
  for (const signal of signals) {
    const { seg, t, facing, side, kind, network } = signal;
    const [x, z] = projectedAt(seg, t);
    const nx = -seg.dz, nz = seg.dx;
    const overhead = side === 'overhead' || side === 'bridge' || side === 'catenary';
    const inTrack = side === 'in_track';
    const offset = seg.track.bridge ? 2.55 : 2.85;
    const deck = heightAt(seg, t);
    const base = deck + (signal.height ?? (overhead ? 7.15 : signal.dwarf || inTrack ? 0.65 : SIGNAL_POST_M));
    const count = kind === 'main' || kind === 'repeater' ? 3 : 2;
    const top = base + 0.36 * count;
    let lateral = facing;
    const preferred = seg.track.line.tags['railway:preferred_direction'];
    if (network === 'FR' || network === 'GB' || (network === 'DE' && preferred === (facing === 1 ? 'backward' : 'forward'))) {
      lateral = facing === 1 ? -1 : 1;
    } else if (network === 'PL') {
      let neighbours = 0;
      for (const other of nearby(x, z)) {
        if (other === seg || other.track.hidden || other.track.layer !== seg.track.layer ||
          Math.abs(other.dx * seg.dx + other.dz * seg.dz) < 0.98) continue;
        const { t: u, distance } = nearestOn(other, x, z);
        if (distance < 2 || distance > 10) continue;
        const [ox, oz] = projectedAt(other, u);
        neighbours |= nx * (ox - x) + nz * (oz - z) > 0 ? 1 : 2;
      }
      if (neighbours === 1) lateral = -1;
      if (neighbours === 2) lateral = 1;
    }
    const sides = side === 'left' ? [-offset] : side === 'right' ? [offset] :
      network && !signal.mapped ? [offset * lateral] : [offset * lateral, -offset * lateral];
    const clear = sides.find((s) => {
      const px = x + nx * s, pz = z + nz * s;
      if (!clearOfTracks(px, pz, seg.track.layer)) return false;
      if (signal.mapped || !blocks) return true;
      const ground = groundHeight(unproject(px, pz));
      return !blocks([px, ground, pz], [px, top, pz], 0.3, ground, seg.track.line.tags);
    });
    if (clear === undefined && !signal.mapped) continue;
    const s = inTrack ? 0 : clear ?? sides[0];
    const px = x + nx * s, pz = z + nz * s;
    const y0 = seg.track.bridge || inTrack ? deck : groundHeight(unproject(px, pz));
    const hx = overhead ? x : px, hz = overhead ? z : pz;
    const poleKey = `${px.toFixed(2)},${pz.toFixed(2)},${top.toFixed(2)}`;
    if (!drawnPoles.has(poleKey)) {
      drawnPoles.add(poleKey);
      member([px, y0, pz], [px, overhead ? top : base + 0.1, pz], STEEL, 0.16);
      if (overhead) member([px, top, pz], [x, top, z], STEEL, 0.15);
    }
    const frontX = -seg.dx * facing, frontZ = -seg.dz * facing;
    // Allow two opposed heads on one pole without overlapping their housings or lenses.
    const centerX = hx + 0.17 * frontX, centerZ = hz + 0.17 * frontZ;
    const half = 0.25, depth = 0.14;
    const facePoint = (u: number, v: number, w: number): Vec3 =>
      [centerX + nx * u + frontX * w, v, centerZ + nz * u + frontZ * w];
    const tri = (a: Vec3, b: Vec3, c: Vec3, ramp: number, n: Vec3) => {
      for (const p of [a, b, c]) { vertices.push(...p, ...n); ramps.push(ramp); }
    };
    const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, n: Vec3) => {
      tri(a, b, c, HEAD, n);
      tri(a, c, d, HEAD, n);
    };
    for (const f of [1, -1]) {
      const w = f * depth, u = f * half;
      quad(facePoint(-half, base, w), facePoint(half, base, w), facePoint(half, top, w), facePoint(-half, top, w), [frontX * f, 0, frontZ * f]);
      quad(facePoint(u, base, -depth), facePoint(u, base, depth), facePoint(u, top, depth), facePoint(u, top, -depth), [nx * f, 0, nz * f]);
    }
    quad(facePoint(-half, top, -depth), facePoint(half, top, -depth), facePoint(half, top, depth), facePoint(-half, top, depth), [0, 1, 0]);
    for (let i = 0; i < count; i++) {
      const y = base + 0.18 + 0.36 * i, w = depth + 0.012;
      const ramp = i === count - 1 && !signal.inactive ? selfLit(kind === 'distant' ? LENS_RGB.YELLOW : LENS_RGB.RED) : LENS_RGB.DARK;
      const edge = (k: number) => facePoint(Math.cos(k * Math.PI / 4) * 0.117, y + Math.sin(k * Math.PI / 4) * 0.117, w);
      const c = facePoint(0, y, w);
      for (let k = 0; k < 8; k++) tri(c, edge(k), edge(k + 1), ramp, [frontX, 0, frontZ]);
    }
  }
  return { vertices: new Float32Array(vertices), ramps: new Uint32Array(ramps), wires: new Float32Array(wires) };
}
