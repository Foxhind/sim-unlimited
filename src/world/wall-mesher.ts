import { BARRIER_TEXTURE, CHAIN_LINK_FENCE, colourOf, FENCE_GRID, GATE_GRID, pointValue, rgbOf, snowy, WOOD_FENCE, WOOD_FLAG, type RGB } from '../engine/palette';
import { parseLength, taggedMaterialRamp, wallTextureOf } from './building-mesher';
import { clipSegment } from './clip';
import { latLonToEnu, tileBounds, tileCenter, type Tile } from './geodesy';
import type { LonLat, OsmLine, OsmPoint } from './osm-types';
import type { HeightSampler } from './terrain-source';
import type { RoadSurface } from './road-pull';
import { tunnelWallGrade } from './road-tunnels';
import { roadLayer } from './way-styles';
import { isSurfaceBarrier } from './barrier-tags';

/**
 * Walls (barrier=wall | retaining_wall | city_wall): a garden's or a field's wall following the
 * ground; a retaining wall from the lower ground (on the right of the line, as OSM maps it) up to
 * the higher; a town's wall high and thick, crenellated (Gemiler island's Byzantine one). Fences
 * (barrier=fence) and gates: cutout panels with opaque posts and bars. Each band follows the line with
 * mitred joints, clipped to the tile so heights are always sampled on its own terrain, and subdivided
 * along undulating ground or raised decks. A 1 px line along a wall's top or a fence's upper rail
 * keeps thin barriers visible from above and far away.
 * Barriers on a raised layer follow the deck where one supports them. Hedges and kerbs are left out.
 */
export const WALL = {
  /** height, thickness by kind (`height` and `width` tags over them) */
  HEIGHT_M: { wall: 1.8, retaining_wall: 1.5, city_wall: 6, fence: 1.5, gate: 1.5 } as Record<WallKind, number>,
  THICK_M: { wall: 0.3, retaining_wall: 0.5, city_wall: 2.5, fence: 0.06, gate: 0.1 } as Record<WallKind, number>,
  /** a dry-stone wall: lower and thicker */
  DRY: { HEIGHT_M: 1.2, THICK_M: 0.6 },
  /** into the ground under it */
  SINK_M: 0.3,
  /** a retaining wall's top over the higher ground, and where it reads that ground (either side) */
  RETAIN_OVER_M: 0.3,
  RETAIN_PROBE_M: 3,
  /** a city wall's merlons: every, long, high, as a share of its thickness (to the outer face) */
  MERLON: { EVERY_M: 2.6, LONG_M: 1.3, HIGH_M: 0.9, SHARE: 0.45 },
  MITER_LIMIT: 2,
  COLOURS: {
    dry_stone: [176, 164, 140], chain_link: [138, 142, 144], bars: [96, 98, 102], railing: [96, 98, 102],
    wire: [138, 142, 144], mesh: [138, 142, 144],
  } as Readonly<Partial<Record<string, RGB>>>,
  /** the line along a wall's top: its colour × this */
  LINE_SHADE: 0.45,
  /** a fence without a known fence_type or material: painted metal */
  FENCE: [118, 122, 126] as RGB,
  GATE: [76, 85, 82] as RGB,
  STONE: [184, 174, 152] as RGB,
  CONCRETE: [180, 178, 172] as RGB,
} as const;

export type WallKind = 'wall' | 'retaining_wall' | 'city_wall' | 'fence' | 'gate';

export function wallKind(tags: Record<string, string>): WallKind | undefined {
  const b = tags.barrier;
  return b === 'wall' || b === 'retaining_wall' || b === 'city_wall' || b === 'fence' || b === 'gate' ? b : undefined;
}

const COLOUR_KEYS = ['colour', 'color'];
const MATERIAL_BY_TYPE: Readonly<Partial<Record<string, string>>> = {
  stone: 'dry_stone',
  split_rail: 'wood', pole: 'wood', picket: 'wood', wooden: 'wood', boards: 'wood', plank: 'wood', planks: 'wood', palisade: 'wood', slat: 'wood', lath: 'wood',
  corrugated_metal: 'metal_sheet', sheet_metal: 'metal_sheet',
};
const CHAIN_LINK_TYPES = new Set([
  'chain_link', 'wire_mesh', 'mesh', 'wire', 'net', 'chain', 'cyclone', 'hurricane', 'welded_wire', 'barbed_wire',
]);
const SOLID_FENCE_TYPES = new Set([
  'concrete', 'brick', 'stone', 'wall', 'corrugated_metal', 'metal_sheet', 'sheet_metal', 'panel',
]);
const SOLID_FENCE_MATERIALS = new Set([
  'concrete', 'cement', 'concrete_block', 'cement_block', 'reinforced_concrete',
  'brick', 'stone', 'dry_stone', 'sandstone', 'limestone', 'granite', 'metal_sheet',
]);
const TEXTURE_BY_MATERIAL: Readonly<Partial<Record<string, number>>> = {
  stone: BARRIER_TEXTURE.STONE, dry_stone: BARRIER_TEXTURE.STONE, sandstone: BARRIER_TEXTURE.STONE,
  limestone: BARRIER_TEXTURE.STONE, granite: BARRIER_TEXTURE.STONE, marble: BARRIER_TEXTURE.STONE,
  concrete: BARRIER_TEXTURE.CONCRETE, cement: BARRIER_TEXTURE.CONCRETE,
  concrete_block: BARRIER_TEXTURE.CONCRETE, cement_block: BARRIER_TEXTURE.CONCRETE, reinforced_concrete: BARRIER_TEXTURE.CONCRETE,
  metal: BARRIER_TEXTURE.METAL, steel: BARRIER_TEXTURE.METAL, metal_sheet: BARRIER_TEXTURE.METAL,
  tin: BARRIER_TEXTURE.METAL, aluminium: BARRIER_TEXTURE.METAL, zinc: BARRIER_TEXTURE.METAL, copper: BARRIER_TEXTURE.METAL,
};
const tagValue = (value: string | undefined): string => value?.split(';')[0].trim().toLowerCase() ?? '';

function finish(tags: Record<string, string>, material: string, fallback: RGB) {
  const ramp = taggedMaterialRamp(tags, COLOUR_KEYS, material, 0.25) ?? colourOf(fallback);
  const texture = wallTextureOf(material) || (Object.hasOwn(TEXTURE_BY_MATERIAL, material) ? TEXTURE_BY_MATERIAL[material]! : 0);
  const [r, g, b] = rgbOf(ramp);
  const shade = (v: number) => Math.round(v * WALL.LINE_SHADE);
  return { ramp, texture, lineValue: pointValue(colourOf([shade(r), shade(g), shade(b)])) };
}

export interface WallData {
  /** pos + normal (stride 6) with face colours, as the building mesh */
  vertices: Float32Array;
  ramps: Uint32Array;
  /** Surface coordinates and texture in the building mesh's attribute layout. */
  attrs: Float32Array;
  /** Along the cap or upper rail: GL line vertex pairs of x, y, z, colour value (palette pointValue). */
  lines: Float32Array;
}

type V3 = [number, number, number];
type XZ = [number, number];
export type DeckHeightSampler = (x: number, z: number, layer: number, ground: number) => number | undefined;

/** Resample barriers along a deck or undulating terrain even if OSM draws a long straight segment. */
const GRADE_SAMPLE_M = 5;
/** Maximum vertical chord error before inserting a ground-following vertex on a straight barrier. */
const GROUND_TOL_M = 0.05;
const DEFAULT_GATE_WIDTH_M = 4;
/** Allow for separately quantized point and line coordinates in a vector tile. */
const GATE_SNAP_M = 0.9;

type Gate = { at: LonLat; width: number; height?: number; finish: ReturnType<typeof finish> };
type GateStation = { t: number; gate: Gate };

/** Prefer shared vertices. Allow one projected match when a vector tile simplified the fence. */
function mappedGates(lines: ReadonlyArray<OsmLine>, points: ReadonlyArray<OsmPoint>, toXZ: (at: LonLat) => XZ) {
  const atVertex = new Map<string, Gate>();
  const onEdge = new Map<OsmLine, Map<number, GateStation[]>>();
  for (const { at, tags } of points) {
    if (tags.barrier !== 'gate' || !isSurfaceBarrier(tags)) continue;
    atVertex.set(at.join(','), {
      at,
      width: parseLength(tags.width) || DEFAULT_GATE_WIDTH_M,
      height: parseLength(tags.height) || undefined,
      finish: finish(tags, tagValue(tags.material), WALL.GATE),
    });
  }
  if (!atVertex.size) return { atVertex, onEdge };

  const fences = lines.filter((l) => l.tags.barrier === 'fence' && isSurfaceBarrier(l.tags));
  const unmatched = new Map(atVertex);
  for (const line of fences) for (const p of line.points) unmatched.delete(p.join(','));
  if (!unmatched.size) return { atVertex, onEdge };
  const paths = fences.map((line) => ({ line, points: line.points.map(toXZ) }));
  for (const gate of unmatched.values()) {
    const [x, z] = toXZ(gate.at);
    let best: { line: OsmLine; i: number; t: number } | undefined;
    let dist = GATE_SNAP_M;
    for (const path of paths) {
      for (let i = 1; i < path.points.length; i++) {
        const [ax, az] = path.points[i - 1], [bx, bz] = path.points[i];
        if (x < Math.min(ax, bx) - dist || x > Math.max(ax, bx) + dist || z < Math.min(az, bz) - dist || z > Math.max(az, bz) + dist) continue;
        const dx = bx - ax, dz = bz - az;
        const t = ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz);
        if (!(t > 0 && t < 1)) continue;
        const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
        if (d >= dist) continue;
        dist = d;
        best = { line: path.line, i, t };
      }
    }
    if (!best) continue;
    let edges = onEdge.get(best.line);
    if (!edges) onEdge.set(best.line, edges = new Map());
    const gates = edges.get(best.i) ?? [];
    if (!gates.length) edges.set(best.i, gates);
    gates.push({ t: best.t, gate });
  }
  return { atVertex, onEdge };
}

/** the walls among `lines` (the whole lines, not clipped), the pieces whose middle `tile` holds */
export function buildWalls(tile: Tile, lines: ReadonlyArray<OsmLine>, sampleHeight: HeightSampler, roads?: RoadSurface, deckHeight?: DeckHeightSampler, nodes: ReadonlyArray<OsmPoint> = []): WallData {
  const center = tileCenter(tile);
  const b = tileBounds(tile);
  const owns = ([lon, lat]: LonLat) => lon >= b.west && lon < b.east && lat > b.south && lat <= b.north;
  const verts: number[] = [];
  const attrs: number[] = [];
  const tops: number[] = [];
  const ramps: number[] = [];
  const rampGrade = tunnelWallGrade(roads);
  const toXZ = ([lon, lat]: LonLat): XZ => {
    const [e, n] = latLonToEnu(center, lat, lon, 0);
    return [e, -n];
  };
  const gates = mappedGates(lines, nodes, toXZ);
  /** a flat face of its own plane's normal, turned to the side of `hint` */
  const face = (p: V3[], uv: XZ[], hint: V3, ramp: number, surface: V3) => {
    const [a, bb, c] = p;
    let nx = (bb[1] - a[1]) * (c[2] - a[2]) - (bb[2] - a[2]) * (c[1] - a[1]);
    let ny = (bb[2] - a[2]) * (c[0] - a[0]) - (bb[0] - a[0]) * (c[2] - a[2]);
    let nz = (bb[0] - a[0]) * (c[1] - a[1]) - (bb[1] - a[1]) * (c[0] - a[0]);
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) return;
    const s = (nx * hint[0] + ny * hint[1] + nz * hint[2] < 0 ? -1 : 1) / l;
    nx *= s; ny *= s; nz *= s;
    for (const [i, j, k] of p.length === 4 ? [[0, 1, 2], [0, 2, 3]] : [[0, 1, 2]]) {
      const q = [p[i], p[j], p[k]];
      const cx = (q[1][1] - q[0][1]) * (q[2][2] - q[0][2]) - (q[1][2] - q[0][2]) * (q[2][1] - q[0][1]);
      const cy = (q[1][2] - q[0][2]) * (q[2][0] - q[0][0]) - (q[1][0] - q[0][0]) * (q[2][2] - q[0][2]);
      const cz = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[1][1] - q[0][1]) * (q[2][0] - q[0][0]);
      for (const at of cx * nx + cy * ny + cz * nz < 0 ? [i, k, j] : [i, j, k]) {
        verts.push(...p[at], nx, ny, nz);
        attrs.push(...uv[at], ...surface);
      }
      ramps.push(ramp, ramp, ramp);
    }
  };
  /** a T-shaped open fence panel: one two-sided centerline web, a top-rail flange, and end-post faces */
  const tPanel = (
    p0: XZ, p1: XZ, l0: XZ, l1: XZ, edgeDir: XZ, edgeLeft: XZ,
    ya0: number, yb0: number, ya1: number, yb1: number, yRailA: number, yRailB: number,
    thick: number, ramp: number, texture: number, from: number, to: number, baseA: number, baseB: number,
    fence: { length: number; height: number; gate: boolean; style?: 'picket' | 'wood' | 'chain_link' },
    openStart = false, openEnd = false,
  ) => {
    const pattern = !fence.gate && fence.style === 'chain_link' ? CHAIN_LINK_FENCE.SURFACE : 0;
    const webSurface: V3 = [fence.gate ? -fence.length : fence.length, -fence.height, pattern || (texture ? -texture : 0)];
    const topSurface: V3 = [fence.gate ? -fence.length : fence.length, -fence.height, pattern];
    const sidePt = (p: XZ, l: XZ, s: number, y: number): V3 => [p[0] + l[0] * s * thick / 2, y, p[1] + l[1] * s * thick / 2];
    // Single vertical web along the centerline (drawn two-sided: no doubled mesh or pickets).
    face(
      [[p0[0], ya0, p0[1]], [p1[0], yb0, p1[1]], [p1[0], yb1, p1[1]], [p0[0], ya1, p0[1]]],
      [[from, ya0 - baseA], [to, yb0 - baseB], [to, yb1 - baseB], [from, ya1 - baseA]],
      [edgeLeft[0], 0, edgeLeft[1]], ramp, webSurface,
    );
    // Horizontal top-rail flange for thickness from above and oblique angles.
    face(
      [sidePt(p0, l0, 1, yRailA), sidePt(p1, l1, 1, yRailB), sidePt(p1, l1, -1, yRailB), sidePt(p0, l0, -1, yRailA)],
      [[from, yRailA - baseA], [to, yRailB - baseB], [to, yRailB - baseB], [from, yRailA - baseA]],
      [0, 1, 0], ramp, topSurface,
    );
    if (!openStart) {
      face(
        [sidePt(p0, l0, -1, ya0), sidePt(p0, l0, 1, ya0), sidePt(p0, l0, 1, ya1), sidePt(p0, l0, -1, ya1)],
        [[from, ya0 - baseA], [from, ya0 - baseA], [from, ya1 - baseA], [from, ya1 - baseA]],
        [-edgeDir[0], 0, -edgeDir[1]], ramp, webSurface,
      );
    }
    if (!openEnd) {
      face(
        [sidePt(p1, l1, 1, yb0), sidePt(p1, l1, -1, yb0), sidePt(p1, l1, -1, yb1), sidePt(p1, l1, 1, yb1)],
        [[to, yb0 - baseB], [to, yb0 - baseB], [to, yb1 - baseB], [to, yb1 - baseB]],
        [edgeDir[0], 0, edgeDir[1]], ramp, webSurface,
      );
    }
  };

  /** a closed box from its eight corners: bottom then top, each counter-clockwise from above */
  const block = (
    c: V3[], ramp: number, texture: number, from: number, to: number, baseA: number, baseB: number,
    fence?: { length: number; height: number; gate: boolean; style?: 'picket' | 'wood' | 'chain_link' }, openStart = false, openEnd = false,
  ) => {
    const uv = c.map((p, i): XZ => i % 4 === 0 || i % 4 === 3 ? [from, p[1] - baseA] : [to, p[1] - baseB]);
    const mid: V3 = [c.reduce((s, p) => s + p[0], 0) / 8, c.reduce((s, p) => s + p[1], 0) / 8, c.reduce((s, p) => s + p[2], 0) / 8];
    const out = (p: V3[]): V3 => {
      const m = [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length, p.reduce((s, q) => s + q[2], 0) / p.length];
      return [m[0] - mid[0], m[1] - mid[1], m[2] - mid[2]];
    };
    for (const indices of [[4, 5, 6, 7], [0, 1, 2, 3], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]) {
      const f = indices.map((i) => c[i]), top = indices[0] === 4;
      // A cut inserted at a tile border or to follow the ground/deck grade has no exposed end face.
      if (indices[0] === 3 && openStart || indices[0] === 1 && openEnd) continue;
      const pattern = fence && !fence.gate
        ? fence.style === 'wood' ? WOOD_FENCE.SURFACE : fence.style === 'chain_link' ? CHAIN_LINK_FENCE.SURFACE : 0
        : 0;
      const surface: V3 = [fence ? (fence.gate ? -fence.length : fence.length) : 0, fence ? -fence.height : 0,
        pattern || (texture && !top ? -texture : 0)];
      face(f, indices.map((i) => uv[i]), out(f), top && !fence ? snowy(ramp) : ramp, surface);
    }
  };

  for (const l of lines) {
    const kind = wallKind(l.tags);
    if (!kind || l.points.length < 2 || !isSurfaceBarrier(l.tags)) continue;
    const type = tagValue(kind === 'fence' ? l.tags.fence_type : l.tags.wall);
    const inferred = kind === 'fence' && Object.hasOwn(MATERIAL_BY_TYPE, type) ? MATERIAL_BY_TYPE[type] : type;
    const material = tagValue(l.tags.material) || inferred || '';
    const isChainLink = kind === 'fence' && (CHAIN_LINK_TYPES.has(type) || CHAIN_LINK_TYPES.has(material));
    const isSolidFence = kind === 'fence' && !isChainLink && (SOLID_FENCE_TYPES.has(type) || SOLID_FENCE_MATERIALS.has(material));
    const dry = material === 'dry_stone' || (kind === 'fence' && material === 'stone');
    const height = parseLength(l.tags.height);
    const taggedHeight = height && Number.isFinite(height) ? height : undefined;
    // A gate's width is across the entrance. Its thickness is independent of that width.
    const defaultThick = dry ? WALL.DRY.THICK_M : isSolidFence && material !== 'metal_sheet' ? 0.15 : WALL.THICK_M[kind];
    const T = (kind === 'gate' ? undefined : parseLength(l.tags.width)) ?? defaultThick;
    const fallback = Object.hasOwn(WALL.COLOURS, material) ? WALL.COLOURS[material]! :
      isChainLink ? WALL.COLOURS.chain_link! :
      kind === 'gate' ? WALL.GATE : kind === 'fence' ? WALL.FENCE : kind === 'wall' ? WALL.CONCRETE : WALL.STONE;
    const surface = finish(l.tags, material, fallback);
    const layer = roadLayer(l.tags);
    const sampleDeck = layer > 0 ? deckHeight : undefined;
    const cutGates = kind === 'fence' && gates.atVertex.size > 0;
    const rawPts = l.points.map(toXZ);
    const rawN = rawPts.length;
    const rawLengths: number[] = [];
    const rawAlong = [0];
    for (let i = 1; i < rawN; i++) {
      const len = Math.hypot(rawPts[i][0] - rawPts[i - 1][0], rawPts[i][1] - rawPts[i - 1][1]);
      rawLengths.push(len);
      rawAlong.push(rawAlong[i - 1] + len);
    }
    const M = WALL.MERLON;
    const merlonHeight = taggedHeight === undefined ? M.HIGH_M : Math.min(M.HIGH_M, taggedHeight / 3);
    const crenellated = kind === 'city_wall' && rawLengths.some((len) => len > (M.EVERY_M + M.LONG_M) / 2);
    const H = taggedHeight === undefined ? dry ? WALL.DRY.HEIGHT_M : WALL.HEIGHT_M[kind] : taggedHeight - (crenellated ? merlonHeight : 0);
    const closed = rawN > 3 && rawPts[0][0] === rawPts[rawN - 1][0] && rawPts[0][1] === rawPts[rawN - 1][1];
    // per original vertex: the unit left of the line (x east, z south: the left of (dx, dz) is (dz, −dx)) mitred at a joint
    const rawDir = (e: number): XZ => {
      const a = rawPts[e], c = rawPts[e + 1], len = rawLengths[e] || 1;
      return [(c[0] - a[0]) / len, (c[1] - a[1]) / len];
    };
    const rawLeft = rawPts.map((_, i): XZ => {
      const before = i > 0 ? rawDir(i - 1) : closed ? rawDir(rawN - 2) : undefined;
      const after = i < rawN - 1 ? rawDir(i) : closed ? rawDir(0) : undefined;
      const d0 = before ?? after!, d1 = after ?? before!;
      const l0: XZ = [d0[1], -d0[0]], l1: XZ = [d1[1], -d1[0]];
      let mx = l0[0] + l1[0], mz = l0[1] + l1[1];
      const ml = Math.hypot(mx, mz);
      if (ml < 1e-6) return l1;
      mx /= ml; mz /= ml;
      const k = Math.min(WALL.MITER_LIMIT, 1 / Math.max(1e-3, mx * l1[0] + mz * l1[1]));
      return [mx * k, mz * k];
    });

    for (let i = 1; i < rawN; i++) {
      const e = i - 1;
      const aLL = l.points[e], bLL = l.points[i];
      const edgeClip = clipSegment(aLL, bLL, b);
      if (!edgeClip || edgeClip[0] >= edgeClip[1]) continue;
      const edgeLen = rawLengths[e];
      if (edgeLen < 0.05) continue;
      const edgeDir = rawDir(e);
      const edgeLeft: XZ = [edgeDir[1], -edgeDir[0]];
      const llAt = (t: number): LonLat => t === 0 ? aLL : t === 1 ? bLL : [aLL[0] + (bLL[0] - aLL[0]) * t, aLL[1] + (bLL[1] - aLL[1]) * t];
      const leftAt = (t: number): XZ => t === 0 ? rawLeft[e] : t === 1 ? rawLeft[i] : edgeLeft;
      /** a retaining wall: its bottom on the lower side's ground, its top over the higher side's */
      const spanAt = (t: number) => {
        const ll = llAt(t), xz = toXZ(ll), lv = leftAt(t);
        const [lon, lat] = ll;
        const ground = Math.max(0, sampleHeight(lon, lat));
        const deck = sampleDeck?.(xz[0], xz[1], layer, ground);
        if (deck !== undefined) return { t, xz, left: lv, y0: deck - WALL.SINK_M, top: deck + H };
        if (kind !== 'retaining_wall') return { t, xz, left: lv, y0: ground - WALL.SINK_M, top: ground + H };
        const P = WALL.RETAIN_PROBE_M, kx = 1 / (111320 * Math.cos((lat * Math.PI) / 180)), ky = 1 / 111320;
        // world (x east, z south) to lon/lat offsets: z south is −lat
        const side = (s: number) => Math.max(0, sampleHeight(lon + lv[0] * P * s * kx, lat - lv[1] * P * s * ky));
        const high = side(1), low = side(-1);
        const cut = rampGrade?.(lon, lat, -lv[1], -lv[0]);
        const base = Math.min(low, ground, cut?.floor ?? Infinity);
        if (taggedHeight !== undefined) return { t, xz, left: lv, y0: base - WALL.SINK_M, top: base + H };
        return { t, xz, left: lv, y0: base - WALL.SINK_M, top: cut ? Math.max(cut.rim, high) + WALL.RETAIN_OVER_M : Math.max(high + WALL.RETAIN_OVER_M, low + H) };
      };

      const intervals: { from: number; to: number; gate?: Gate }[] = [];
      const stations = cutGates ? [...(gates.onEdge.get(l)?.get(i) ?? [])] : [];
      if (cutGates) {
        const start = gates.atVertex.get(aLL.join(',')), end = gates.atVertex.get(bLL.join(','));
        if (start) stations.push({ t: 0, gate: start });
        if (end) stations.push({ t: 1, gate: end });
      }
      if (!stations.length) {
        intervals.push({ from: 0, to: 1 });
      } else {
        stations.sort((a, c) => a.t - c.t);
        let from = 0;
        for (let j = 0; j < stations.length; j++) {
          const { t, gate } = stations[j];
          const next = stations[j + 1]?.t;
          const half = gate.width / (2 * edgeLen);
          const start = Math.max(from, t - half);
          const end = Math.min(next === undefined ? 1 : (t + next) / 2, t + half);
          if (start > from) intervals.push({ from, to: start });
          if (end > start) intervals.push({ from: start, to: end, gate });
          from = end;
        }
        if (1 > from) intervals.push({ from, to: 1 });
      }

      for (const { from: segFrom, to: segTo, gate } of intervals) {
        const segLen = (segTo - segFrom) * edgeLen;
        if (segLen < 0.05) continue;
        const clipFrom = Math.max(segFrom, edgeClip[0]);
        const clipTo = Math.min(segTo, edgeClip[1]);
        const clipLen = (clipTo - clipFrom) * edgeLen;
        if (clipLen < 1e-4 || !owns(llAt((clipFrom + clipTo) / 2))) continue;

        const steps = Math.max(1, Math.ceil(clipLen / GRADE_SAMPLE_M));
        const samples = Array.from({ length: steps + 1 }, (_, k) =>
          spanAt(k === 0 ? clipFrom : k === steps ? clipTo : clipFrom + (clipTo - clipFrom) * k / steps));
        let kept = samples;
        if (!sampleDeck && steps > 1) {
          const indices = [0];
          const simplify = (a: number, c: number) => {
            let best = -1, maxErr = GROUND_TOL_M;
            const sA = samples[a], sC = samples[c], dt = sC.t - sA.t;
            for (let k = a + 1; k < c; k++) {
              const f = (samples[k].t - sA.t) / dt;
              const err = Math.max(
                Math.abs(samples[k].y0 - (sA.y0 + (sC.y0 - sA.y0) * f)),
                Math.abs(samples[k].top - (sA.top + (sC.top - sA.top) * f)),
              );
              if (err > maxErr) { maxErr = err; best = k; }
            }
            if (best !== -1) {
              simplify(a, best);
              indices.push(best);
              simplify(best, c);
            }
          };
          simplify(0, steps);
          indices.push(steps);
          kept = indices.map((k) => samples[k]);
        }

        const { ramp, texture, lineValue } = gate?.finish ?? surface;
        const pieceHeight = gate?.height ?? H;
        const thick = gate ? WALL.THICK_M.gate : T;
        const isGate = kind === 'gate' || gate !== undefined;
        const style: 'picket' | 'wood' | 'chain_link' = (ramp & WOOD_FLAG) !== 0 ? 'wood' : isChainLink ? 'chain_link' : 'picket';
        const fence = isGate
          ? { length: segLen, height: pieceHeight, gate: true }
          : kind === 'fence' && !isSolidFence ? { length: segLen, height: pieceHeight, gate: false, style } : undefined;
        const corner = (s: typeof kept[number], side: number, y: number): V3 =>
          [s.xz[0] + s.left[0] * side * thick / 2, y, s.xz[1] + s.left[1] * side * thick / 2];

        for (let k = 0; k + 1 < kept.length; k++) {
          const s0 = kept[k], s1 = kept[k + 1];
          const ya0 = s0.y0, yb0 = s1.y0;
          const ya1 = s0.top + (pieceHeight - H), yb1 = s1.top + (pieceHeight - H);
          const uFrom = fence ? (s0.t - segFrom) * edgeLen : rawAlong[e] + s0.t * edgeLen;
          const uTo = fence ? (s1.t - segFrom) * edgeLen : rawAlong[e] + s1.t * edgeLen;
          const railOffset = !fence ? 0
            : isGate ? pieceHeight * (1 - GATE_GRID.HIGH)
            : fence.style === 'chain_link' ? pieceHeight * (1 - CHAIN_LINK_FENCE.TOP_WIRE)
            : fence.style === 'wood' ? 0
            : pieceHeight * (1 - FENCE_GRID.RAIL_HEIGHTS[2]);
          if (fence && fence.style !== 'wood') {
            tPanel(s0.xz, s1.xz, s0.left, s1.left, edgeDir, edgeLeft, ya0, yb0, ya1, yb1,
              ya1 - railOffset, yb1 - railOffset, thick, ramp, texture, uFrom, uTo,
              ya0 + WALL.SINK_M, yb0 + WALL.SINK_M, fence, s0.t > segFrom, s1.t < segTo);
          } else {
            block([corner(s0, 1, ya0), corner(s1, 1, yb0), corner(s1, -1, yb0), corner(s0, -1, ya0),
              corner(s0, 1, ya1), corner(s1, 1, yb1), corner(s1, -1, yb1), corner(s0, -1, ya1)],
            ramp, texture, uFrom, uTo, ya0 + WALL.SINK_M, yb0 + WALL.SINK_M, fence, s0.t > segFrom, s1.t < segTo);
          }
          tops.push(s0.xz[0], ya1 - railOffset, s0.xz[1], lineValue, s1.xz[0], yb1 - railOffset, s1.xz[1], lineValue);
          if (!crenellated) continue;
          const pieceFrom = s0.t * edgeLen, pieceTo = s1.t * edgeLen, pieceLen = pieceTo - pieceFrom;
          if (pieceLen < 1e-4) continue;
          // merlons on its left half, every EVERY_M from the segment's own start along this piece
          const [dx, dz] = edgeDir, lx = dz, lz = -dx;
          const first = Math.max(0, Math.ceil((pieceFrom - M.EVERY_M / 2) / M.EVERY_M));
          for (let d = M.EVERY_M / 2 + first * M.EVERY_M; d < pieceTo && d + M.LONG_M / 2 < edgeLen; d += M.EVERY_M) {
            const t0 = (d - M.LONG_M / 2 - pieceFrom) / pieceLen, t1 = (d + M.LONG_M / 2 - pieceFrom) / pieceLen;
            const at = (t: number, s: number, up: number): V3 => {
              const x = s0.xz[0] + (s1.xz[0] - s0.xz[0]) * t, z = s0.xz[1] + (s1.xz[1] - s0.xz[1]) * t;
              const y = ya1 + (yb1 - ya1) * t;
              return [x + lx * s, y + up, z + lz * s];
            };
            const o = T / 2, inner = T / 2 - T * M.SHARE;
            const mFrom = rawAlong[e] + d - M.LONG_M / 2, mTo = rawAlong[e] + d + M.LONG_M / 2;
            block([at(t0, o, -0.05), at(t1, o, -0.05), at(t1, inner, -0.05), at(t0, inner, -0.05),
              at(t0, o, merlonHeight), at(t1, o, merlonHeight), at(t1, inner, merlonHeight), at(t0, inner, merlonHeight)],
            ramp, texture, mFrom, mTo, ya0 + WALL.SINK_M + (yb0 - ya0) * t0, ya0 + WALL.SINK_M + (yb0 - ya0) * t1);
          }
        }
      }
    }
    // the ends of an open wall are its blocks' end faces already
  }
  return { vertices: new Float32Array(verts), ramps: new Uint32Array(ramps), attrs: new Float32Array(attrs), lines: new Float32Array(tops) };
}
