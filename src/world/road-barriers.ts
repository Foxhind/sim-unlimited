import earcut from 'earcut';
import { colourOf, pointValue, snowy, type RGB } from '../engine/palette';
import { isPointBarrier, isSurfaceBarrier, WAY_BARRIER_VALUES, type PointBarrier } from './barrier-tags';
import { parseLength, taggedMaterialRamp } from './building-mesher';
import { clipPolyline, clipSegment } from './clip';
import { SolidMesh } from './crane-mesher';
import { enuToLatLon, latLonToEnu, tileBounds, tileCenter, type Tile, type TileBounds } from './geodesy';
import type { LonLat, OsmArea, OsmLine, OsmPoint } from './osm-types';
import type { HeightSampler } from './terrain-source';
import type { DeckHeightSampler } from './wall-mesher';
import { classifyLine, isTunnel, roadLayer } from './way-styles';

type XZ = [number, number];
type V3 = [number, number, number];
type Tags = Record<string, string>;

const STEEL: RGB = [137, 142, 143];
const DARK: RGB = [65, 70, 72];
const WHITE: RGB = [233, 230, 216];
const RED: RGB = [190, 52, 43];
const CONCRETE: RGB = [169, 166, 154];
const WOOD: RGB = [112, 88, 66];
const LOG: RGB = [153, 118, 75];
const PAINT = ['colour', 'color'];
const BOLLARD_SPACING_M = 1.65;
const ROAD_REACH_M = 7;
const RAIL_POST_SPACING_M = 3.5;
const SINK_M = 0.12;
const PROFILE_FACES = 8;

// Dimensions are the height, span across the path, and depth along it.
const SIZES: Record<PointBarrier, [number, number, number]> = {
  bollard: [0.9, 0.18, 0.18], lift_gate: [1.05, 4.4, 0.12], swing_gate: [1.1, 4, 0.09],
  block: [0.65, 0.9, 0.8], cycle_barrier: [1.05, 1.8, 0.07], cattle_grid: [0.035, 3.4, 1.8],
  stile: [1.1, 0.8, 1.35], kissing_gate: [1.1, 1.25, 1.15], chain: [0.85, 3.5, 0.05],
  log: [0.38, 2.2, 0.38], jersey_barrier: [0.85, 2.8, 0.58],
};

const positive = (value: string | undefined): number | undefined => {
  const m = parseLength(value);
  return m && Number.isFinite(m) ? m : undefined;
};
const mix = ([ax, az]: XZ, [bx, bz]: XZ, t: number): XZ => [ax + (bx - ax) * t, az + (bz - az) * t];

/** A tapered octagonal post or an exposed log. Cap only exposed ends. */
function cylinder(mesh: SolidMesh, a: V3, b: V3, side: V3, other: V3, r0: number, r1: number, ramp: number, endCap?: number, startCap?: number): void {
  const rim = (p: V3, r: number, i: number): V3 => {
    const θ = i * 2 * Math.PI / PROFILE_FACES;
    const c = r * Math.cos(θ), s = r * Math.sin(θ);
    return [p[0] + side[0] * c + other[0] * s, p[1] + side[1] * c + other[1] * s, p[2] + side[2] * c + other[2] * s];
  };
  const dir: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  for (let i = 0; i < PROFILE_FACES; i++) {
    const p = rim(a, r0, i), q = rim(a, r0, i + 1), r = rim(b, r1, i + 1), s = rim(b, r1, i);
    mesh.face([p, q, r, s], [p[0] + q[0] - 2 * a[0], p[1] + q[1] - 2 * a[1], p[2] + q[2] - 2 * a[2]], ramp);
    if (endCap !== undefined) mesh.face([b, s, r], dir, endCap);
    if (startCap !== undefined) mesh.face([a, q, p], [-dir[0], -dir[1], -dir[2]], startCap);
  }
}

interface RoadSegment {
  a: XZ;
  dx: number;
  dz: number;
  length: number;
  width: number;
  layer: number;
}

/** Index the paths around road barriers so orientation does not depend on a distant parallel way. */
function roadsNear(lines: ReadonlyArray<OsmLine>, project: (p: LonLat) => XZ, bounds: TileBounds) {
  const cellM = 32;
  const cells = new Map<string, RoadSegment[]>();
  const padLat = (2 * ROAD_REACH_M) / 111320;
  const padLon = padLat / Math.max(0.08, Math.cos((bounds.south + bounds.north) * Math.PI / 360));
  const reach = { west: bounds.west - padLon, east: bounds.east + padLon, south: bounds.south - padLat, north: bounds.north + padLat };
  for (const { points, tags } of lines) {
    if (!tags.highway || isTunnel(tags) || tags.location === 'underground') continue;
    const style = classifyLine(tags);
    if (!style) continue;
    const layer = roadLayer(tags);
    for (let i = 1; i < points.length; i++) {
      const start = points[i - 1], end = points[i];
      const clip = clipSegment(start, end, reach);
      if (!clip) continue;
      const a = project(mix(start, end, clip[0])), b = project(mix(start, end, clip[1]));
      const x = b[0] - a[0], z = b[1] - a[1], length = Math.hypot(x, z);
      if (length < 0.05) continue;
      const segment = { a, dx: x / length, dz: z / length, length, width: style.width, layer };
      for (let bx = Math.floor((Math.min(a[0], b[0]) - ROAD_REACH_M) / cellM); bx <= Math.floor((Math.max(a[0], b[0]) + ROAD_REACH_M) / cellM); bx++) {
        for (let bz = Math.floor((Math.min(a[1], b[1]) - ROAD_REACH_M) / cellM); bz <= Math.floor((Math.max(a[1], b[1]) + ROAD_REACH_M) / cellM); bz++) {
          const key = `${bx},${bz}`;
          const list = cells.get(key);
          if (list) list.push(segment);
          else cells.set(key, [segment]);
        }
      }
    }
  }
  return ([x, z]: XZ, layer: number | undefined): RoadSegment | undefined => {
    const cell = cells.get(`${Math.floor(x / cellM)},${Math.floor(z / cellM)}`);
    let best: RoadSegment | undefined, distance = ROAD_REACH_M;
    for (const s of cell ?? []) {
      if (layer !== undefined && s.layer !== layer) continue;
      const t = Math.max(0, Math.min(s.length, (x - s.a[0]) * s.dx + (z - s.a[1]) * s.dz));
      const d = Math.hypot(x - s.a[0] - t * s.dx, z - s.a[1] - t * s.dz);
      if (d < distance) { distance = d; best = s; }
    }
    return best;
  };
}

/** Solid roadside barriers on the fitted surface. Point features belong to one tile; rails are clipped. */
export function buildRoadBarriers(tile: Tile, data: { lines: OsmLine[]; points: OsmPoint[]; areas: OsmArea[] }, sampleHeight: HeightSampler, deckHeight?: DeckHeightSampler) {
  const mesh = new SolidMesh();
  const lines: number[] = [];
  const bounds = tileBounds(tile), center = tileCenter(tile);
  const owns = ([lon, lat]: LonLat) => lon >= bounds.west && lon < bounds.east && lat > bounds.south && lat <= bounds.north;
  const project = ([lon, lat]: LonLat): XZ => {
    const [east, north] = latLonToEnu(center, lat, lon, 0);
    return [east, -north];
  };
  const lonLat = ([x, z]: XZ): LonLat => {
    const p = enuToLatLon(center, x, -z, 0);
    return [p.lon, p.lat];
  };
  const terrainAt = (p: XZ, layer: number, at = lonLat(p)): number => {
    const ground = Math.max(0, sampleHeight(...at));
    return (layer > 0 ? deckHeight?.(...p, layer, ground) : undefined) ?? ground;
  };
  const points = data.points.filter(({ at, tags }) => isPointBarrier(tags.barrier) && isSurfaceBarrier(tags) && owns(at));
  const ways = data.lines.filter(({ tags, points }) => WAY_BARRIER_VALUES.has(tags.barrier) && isSurfaceBarrier(tags) && points.length >= 2);
  const roadAt = points.length || (deckHeight && ways.length) ? roadsNear(data.lines, project, bounds) : undefined;
  const bollards: [number, number, number][] = [];
  const spans: { kind: string; a: XZ; b: XZ; layer: number }[] = [];

  function draw(kind: PointBarrier, tags: Tags, [x, z]: XZ, [dx, dz]: XZ, layer: number, mappedSpan?: number, roadWidth?: number, at?: LonLat): void {
    const [defaultHeight, defaultSpan, defaultDepth] = SIZES[kind];
    const h = positive(tags.height) ?? (kind === 'bollard' && tags.bollard === 'low' ? 0.45 : defaultHeight);
    const followsRoad = kind === 'lift_gate' || kind === 'swing_gate' || kind === 'chain' || kind === 'cattle_grid';
    const fallbackSpan = followsRoad && roadWidth !== undefined ? Math.max(2, Math.min(8, roadWidth + (kind === 'cattle_grid' ? 0 : 0.35))) : defaultSpan;
    const w = mappedSpan ?? (kind === 'bollard' ? positive(tags.diameter) : undefined) ?? positive(tags.width) ?? fallbackSpan;
    const depth = positive(tags.length) ?? defaultDepth;
    const base = terrainAt([x, z], layer, at);
    const paint = taggedMaterialRamp(tags, PAINT, tags.material?.split(';')[0].trim().toLowerCase(), 0.5);
    const steel = paint ?? colourOf(STEEL), dark = colourOf(DARK), white = colourOf(WHITE), red = colourOf(RED);
    const brick = paint ?? colourOf(CONCRETE), wood = paint ?? colourOf(WOOD);
    const xy = (u: number, v: number): XZ => [x + dx * u - dz * v, z + dz * u + dx * v];
    const p = (u: number, v: number, y: number): V3 => {
      const [px, pz] = xy(u, v);
      return [px, base + y, pz];
    };
    const box = (u: number, v: number, span: number, d: number, lo: number, hi: number, ramp: number) =>
      mesh.block(...xy(u, v), dx, dz, span, d, base + lo, base + hi, ramp);
    const post = (u: number, v: number, top: number, size: number, ramp: number) => {
      const place = xy(u, v);
      mesh.block(...place, dx, dz, size, size, Math.min(base, terrainAt(place, layer)) - SINK_M, base + top, ramp);
    };
    const beam = (u0: number, v0: number, y0: number, u1: number, v1: number, y1: number, size: number, ramp: number) =>
      mesh.beam(p(u0, v0, y0), p(u1, v1, y1), size, size, ramp);
    const half = w / 2;
    switch (kind) {
      case 'bollard': {
        if (bollards.some(([bx, bz, bl]) => bl === layer && Math.hypot(bx - x, bz - z) < 0.18)) return;
        bollards.push([x, z, layer]);
        const shaft = paint ?? colourOf(tags.material === 'concrete' || tags.material === 'stone' ? CONCRETE : tags.bollard === 'flexible' ? RED : DARK);
        const topBand = h * 0.88, bottomBand = h * 0.74;
        const side: V3 = [1, 0, 0], other: V3 = [0, 0, 1];
        cylinder(mesh, p(0, 0, -SINK_M), p(0, 0, bottomBand), side, other, half, half, shaft);
        cylinder(mesh, p(0, 0, bottomBand), p(0, 0, topBand), side, other, half, half, paint ?? white);
        cylinder(mesh, p(0, 0, topBand), p(0, 0, h), side, other, half, half * 0.84, shaft, shaft);
        break;
      }
      case 'lift_gate':
      case 'swing_gate': {
        const lift = kind === 'lift_gate';
        const double = lift && tags['lift_gate:type'] === 'double';
        const size = lift ? 0.24 : 0.15;
        post(-half, 0, h, size, dark);
        post(half, 0, double ? h : h * 0.85, double ? size : 0.12, dark);
        const beamH = Math.min(h * 0.16, 0.12);
        const drawArm = (from: number, to: number) => {
          const strips = Math.max(3, Math.min(21, 2 * Math.floor((to - from) / 0.84) + 1));
          const step = (to - from) / strips;
          for (let i = 0; i < strips; i++) box(from + (i + 0.5) * step, 0, step, depth, h - beamH, h, paint ?? (i % 2 ? red : white));
        };
        if (double) {
          const gap = Math.min(0.04, w * 0.03);
          drawArm(-half, -gap);
          drawArm(gap, half);
        } else drawArm(-half, half);
        if (!lift) beam(-half, 0, h * 0.43, half, 0, h - beamH / 2, 0.055, steel);
        break;
      }
      case 'block':
        box(0, 0, w, depth, -SINK_M, h, brick);
        break;
      case 'cycle_barrier': {
        const style = tags.cycle_barrier;
        if (style === 'squeeze' || style === 'tilted') {
          const gap = Math.min(w, positive(tags.opening) ?? w * 0.32);
          for (const side of [-1, 1]) {
            post(side * half, 0, h * 0.6, 0.075, steel);
            beam(side * half, 0, h * 0.56, side * gap / 2, 0, h, 0.075, steel);
          }
          break;
        }
        const rows = style === 'triple' ? 3 : style === 'double' ? 2 : 1;
        const gap = positive(tags.spacing) ?? 1.15;
        const overlap = tags.overlap?.trim().startsWith('-') ? -(positive(tags.overlap.trim().slice(1)) ?? 0) : positive(tags.overlap);
        const clear = Math.max(0.08, Math.min(w * 0.8, positive(tags.opening) ?? (overlap !== undefined ? (w - overlap) / 2 : rows > 1 ? 0.65 : 0.85)));
        for (let row = 0; row < rows; row++) {
          const v = gap * (row - (rows - 1) / 2);
          const a = row % 2 ? -half + clear : -half, b = row % 2 ? half : half - clear;
          post(a, v, h, 0.07, steel);
          post(b, v, h, 0.07, steel);
          beam(a, v, h - 0.035, b, v, h - 0.035, 0.07, steel);
          beam(a, v, h * 0.42, b, v, h * 0.42, 0.055, steel);
        }
        break;
      }
      case 'cattle_grid': {
        const onGround = (u: number, v: number, rise: number): V3 => {
          const place = xy(u, v);
          return [place[0], terrainAt(place, layer) + rise, place[1]];
        };
        const d = depth / 2;
        const floor = [onGround(-half, -d, h), onGround(half, -d, h), onGround(half, d, h), onGround(-half, d, h)];
        mesh.face(floor, [0, 1, 0], dark);
        const bars = Math.max(3, Math.min(40, Math.round(depth / 0.17)));
        for (let i = 0; i < bars; i++) {
          const v = (i + 0.5) * depth / bars - d;
          mesh.beam(onGround(-half, v, h + 0.024), onGround(half, v, h + 0.024), Math.min(0.065, depth / (2 * bars)), 0.04, steel);
        }
        break;
      }
      case 'stile': {
        if (tags.stile === 'squeezer') {
          for (const u of [-half, half]) box(u, 0, 0.28, 0.52, -SINK_M, h, brick);
          break;
        }
        const ladder = tags.stile === 'ladder';
        const count = Math.min(8, Math.max(1, Number.parseInt(tags.step_count, 10) || (ladder ? 4 : 2)));
        for (const u of [-half, half]) {
          post(u, 0, h, 0.11, wood);
          if (ladder) for (const side of [-1, 1]) beam(u, 0, h, u, side * depth / 2, 0, 0.085, wood);
        }
        for (let i = 1; i <= count; i++) {
          const t = i / count, v = (1 - t) * depth / 2;
          for (const side of (v > 0 ? [-1, 1] : [1])) box(0, side * v, w, ladder ? 0.095 : 0.24, t * h * 0.73 - 0.06, t * h * 0.73, wood);
        }
        break;
      }
      case 'kissing_gate': {
        const d = depth / 2;
        for (const u of [-half, half]) {
          for (const v of [-d, d]) post(u, v, h, 0.1, wood);
          for (const y of [h * 0.42, h * 0.95]) beam(u, -d, y, u, d, y, 0.075, wood);
        }
        for (const y of [h * 0.42, h * 0.95]) beam(-half, -d, y, half, -d, y, 0.075, wood);
        for (const y of [h * 0.42, h * 0.95]) beam(-half, d, y, half * 0.3, 0, y, 0.075, wood);
        beam(half * 0.3, 0, h * 0.42, half * 0.3, 0, h * 0.95, 0.075, wood);
        break;
      }
      case 'chain': {
        for (const u of [-half, half]) post(u, 0, h, 0.10, dark);
        const sag = Math.min(0.35, h * 0.45, w * 0.10);
        const y = (t: number) => h - sag * 4 * t * (1 - t);
        for (let i = 0; i < 6; i++) {
          const a = i / 6, b = (i + 1) / 6;
          beam(w * a - half, 0, y(a), w * b - half, 0, y(b), depth, steel);
        }
        break;
      }
      case 'log': {
        const r = h / 2;
        const end = paint ?? colourOf(LOG);
        cylinder(mesh, p(-half, 0, r), p(half, 0, r), [0, 1, 0], [-dz, 0, dx], r, r, wood, end, end);
        break;
      }
      case 'jersey_barrier':
        jersey(xy(-half, 0), xy(half, 0), layer, h, depth, paint ?? colourOf(tags.material === 'plastic' ? RED : CONCRETE));
        break;
    }
  }

  /** A Jersey barrier's broad base, sloping shoulders and narrow crown. */
  function jersey(a: XZ, b: XZ, layer: number, height: number, thickness: number, ramp: number): void {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 0.05) return;
    const nx = (b[1] - a[1]) / length, nz = (a[0] - b[0]) / length;
    const baseA = terrainAt(a, layer), baseB = terrainAt(b, layer);
    const profile = [[-0.5, -SINK_M], [0.5, -SINK_M], [0.5, height * 0.18], [0.22, height * 0.56],
      [0.16, height], [-0.16, height], [-0.22, height * 0.56], [-0.5, height * 0.18]];
    const cap = (p: XZ, y: number): V3[] => profile.map(([u, h]) => [p[0] + nx * u * thickness, y + h, p[1] + nz * u * thickness]);
    const first = cap(a, baseA), last = cap(b, baseB);
    for (let i = 0; i < profile.length; i++) {
      const j = (i + 1) % profile.length;
      const [u0, y0] = profile[i], [u1, y1] = profile[j];
      mesh.face([first[i], first[j], last[j], last[i]], [nx * (y1 - y0), u0 - u1, nz * (y1 - y0)], i === 4 ? snowy(ramp) : ramp);
      if (i < 1 || i >= profile.length - 1) continue;
      const dir: V3 = [b[0] - a[0], 0, b[1] - a[1]];
      mesh.face([first[0], first[i], first[j]], [-dir[0], 0, -dir[2]], ramp);
      mesh.face([last[0], last[i], last[j]], dir, ramp);
    }
  }

  function blockArea(area: OsmArea): void {
    const h = positive(area.tags.height) ?? SIZES.block[0];
    const layer = roadLayer(area.tags);
    const ramp = taggedMaterialRamp(area.tags, PAINT, area.tags.material, 0.5) ?? colourOf(CONCRETE);
    const flat: number[] = [], holes: number[] = [], top: V3[] = [];
    for (const ring of area.rings) {
      const closed = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
      const body = (closed ? ring.slice(0, -1) : ring).map(project);
      if (body.length < 3) continue;
      if (flat.length) holes.push(flat.length / 2);
      const y = body.map((p) => terrainAt(p, layer));
      const ccw = body.reduce((s, [x, z], i) => s + x * body[(i + 1) % body.length][1] - z * body[(i + 1) % body.length][0], 0) > 0;
      const sign = ccw === (holes.length === 0) ? 1 : -1;
      for (let i = 0; i < body.length; i++) {
        const j = (i + 1) % body.length, [x, z] = body[i], [qx, qz] = body[j];
        flat.push(x, z);
        top.push([x, y[i] + h, z]);
        mesh.face([[x, y[i] - SINK_M, z], [qx, y[j] - SINK_M, qz], [qx, y[j] + h, qz], [x, y[i] + h, z]], [sign * (qz - z), 0, sign * (x - qx)], ramp);
      }
    }
    const triangles = earcut(flat, holes, 2);
    for (let i = 0; i < triangles.length; i += 3) mesh.face(triangles.slice(i, i + 3).map((k) => top[k]), [0, 1, 0], snowy(ramp));
  }

  // Register mapped spans before drawing points. A routing node on the same way represents the same barrier.
  for (const { points: path, tags } of ways) {
    const kind = tags.barrier;
    const layer = tags.layer !== undefined || tags.bridge !== undefined ? roadLayer(tags) : undefined;
    if (kind === 'bollard') continue;
    if (kind !== 'guard_rail' && kind !== 'jersey_barrier') {
      const a = project(path[0]), b = project(path[path.length - 1]);
      const mid = mix(path[0], path[path.length - 1], 0.5), p = project(mid);
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!isPointBarrier(kind) || length < 0.05) continue;
      const heightLayer = layer ?? roadAt?.(p, undefined)?.layer ?? 0;
      spans.push({ kind, a, b, layer: heightLayer });
      if (owns(mid)) draw(kind, tags, p, [(b[0] - a[0]) / length, (b[1] - a[1]) / length], heightLayer, length, undefined, mid);
      continue;
    }
    const paint = taggedMaterialRamp(tags, PAINT, tags.material, 0.5);
    const rail = kind === 'guard_rail';
    const ramp = paint ?? colourOf(rail ? STEEL : tags.material === 'plastic' ? RED : CONCRETE);
    const height = positive(tags.height) ?? (rail ? 0.8 : SIZES.jersey_barrier[0]);
    const thick = positive(tags.width) ?? (rail ? 0.1 : SIZES.jersey_barrier[2]);
    const lineValue = pointValue(colourOf(DARK));
    for (const piece of clipPolyline(path, bounds)) {
      for (let i = 1; i < piece.length; i++) {
        const a = project(piece[i - 1]), b = project(piece[i]);
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length < 0.05) continue;
        const heightLayer = layer ?? roadAt?.(mix(a, b, 0.5), undefined)?.layer ?? 0;
        if (!rail) spans.push({ kind, a, b, layer: heightLayer });
        const count = Math.ceil(length / RAIL_POST_SPACING_M);
        for (let j = 0; j < count; j++) {
          const p = mix(a, b, j / count), q = mix(a, b, (j + 1) / count);
          const y = terrainAt(p, heightLayer), end = terrainAt(q, heightLayer);
          if (rail) {
            const rib = Math.min(height * 0.28, 0.24);
            mesh.beam([p[0], y + height - rib / 2, p[1]], [q[0], end + height - rib / 2, q[1]], thick, rib, ramp);
            const mid = mix(p, q, 0.5), ground = terrainAt(mid, heightLayer);
            const top = (y + end) / 2 + height - rib / 3;
            mesh.block(...mid, b[0] - a[0], b[1] - a[1], 0.12, Math.max(0.12, thick), Math.min(ground, top - 0.02) - SINK_M, top, colourOf(DARK));
          } else jersey(p, q, heightLayer, height, thick, ramp);
          lines.push(p[0], y + height, p[1], lineValue, q[0], end + height, q[1], lineValue);
        }
      }
    }
  }

  for (const { at, tags } of points) {
    const kind = tags.barrier;
    if (!isPointBarrier(kind)) continue;
    const p = project(at);
    const layer = tags.layer !== undefined || tags.bridge !== undefined ? roadLayer(tags) : undefined;
    const road = roadAt?.(p, layer);
    const heightLayer = layer ?? road?.layer ?? 0;
    const onSpan = spans.some(({ kind: type, a, b, layer: spanLayer }) => {
      if (type !== kind || heightLayer !== spanLayer) return false;
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz)));
      const near = mix(a, b, t);
      return Math.hypot(near[0] - p[0], near[1] - p[1]) < 0.75;
    });
    if (!onSpan) draw(kind, tags, p, road ? [road.dz, -road.dx] : [1, 0], heightLayer, undefined, road?.width, at);
  }

  for (const { points: path, tags } of ways) {
    if (tags.barrier !== 'bollard') continue;
    const layer = tags.layer !== undefined || tags.bridge !== undefined ? roadLayer(tags) : undefined;
    for (let i = 1; i < path.length; i++) {
      const a = project(path[i - 1]), b = project(path[i]);
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 0.05) continue;
      const count = Math.ceil(length / BOLLARD_SPACING_M);
      for (let j = i === 1 ? 0 : 1; j <= count; j++) {
        const at = mix(path[i - 1], path[i], j / count);
        if (!owns(at)) continue;
        const p = project(at);
        draw('bollard', tags, p, [1, 0], layer ?? roadAt?.(p, undefined)?.layer ?? 0, undefined, undefined, at);
      }
    }
  }
  for (const area of data.areas) if (area.tags.barrier === 'block' && isSurfaceBarrier(area.tags)) blockArea(area);
  return { vertices: new Float32Array(mesh.verts), ramps: new Uint32Array(mesh.ramps), lines: new Float32Array(lines) };
}
