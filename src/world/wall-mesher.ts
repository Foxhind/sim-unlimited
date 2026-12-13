import { BARRIER_TEXTURE, CHAIN_LINK_FENCE, colourOf, FENCE_GRID, GATE_GRID, pointValue, rgbOf, snowy, WOOD_FENCE, WOOD_FLAG, type RGB } from '../engine/palette';
import { parseLength, taggedMaterialRamp, wallTextureOf } from './building-mesher';
import { clipSegment } from './clip';
import { enuToLatLon, latLonToEnu, tileBounds, tileCenter, type Tile } from './geodesy';
import type { LonLat, OsmLine, OsmPoint } from './osm-types';
import type { HeightSampler } from './terrain-source';
import type { RoadSurface } from './road-pull';
import { tunnelWallGrade } from './road-tunnels';
import { roadLayer } from './way-styles';
import { isEnclosurePoint, isSurfaceBarrier, isWallBarrier, type WallBarrier } from './barrier-tags';
import { indexFenceBarriers, isEnclosureLine, positive, roadsNear } from './barrier-fences';
import { cutBarrierEntrances } from './barrier-entrances';

/**
 * Walls (barrier=wall | retaining_wall | city_wall): a garden's or a field's wall following the
 * ground; a retaining wall from the lower ground (on the right of the line, as OSM maps it) up to
 * the higher; a town's wall high and thick, crenellated (Gemiler island's Byzantine one). Fences
 * (barrier=fence) and gates: cutout panels with opaque posts and bars. Each band follows the line with
 * mitred joints, clipped to the tile so heights are always sampled on its own terrain, and subdivided
 * along undulating ground or raised decks. A 1 px line along a wall's top or a fence's upper rail
 * keeps thin barriers visible from above and far away.
 * Hedges use the same joins, grade and openings, with a faceted canopy instead of a wall face.
 * Barriers on a raised layer follow the deck where one supports them.
 */
export const WALL = {
  /** height, thickness by kind (`height` and `width` tags over them) */
  HEIGHT_M: { wall: 1.8, retaining_wall: 1.5, city_wall: 6, fence: 1.5, gate: 1.5, hedge: 1.55 } as Record<WallKind, number>,
  THICK_M: { wall: 0.3, retaining_wall: 0.5, city_wall: 2.5, fence: 0.06, gate: 0.1, hedge: 1.2 } as Record<WallKind, number>,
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

export type WallKind = WallBarrier;

export function wallKind(tags: Record<string, string>): WallKind | undefined {
  const b = tags.barrier;
  return isWallBarrier(b) ? b : undefined;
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
const HEDGE_STEP_M = 3;
const HEDGE_BANK = { height: 2.6, width: 2.5, ramp: colourOf([112, 94, 66]) };
const HEDGE_FOLIAGE = {
  broadleaved: [80, 106, 59] as RGB, needleleaved: [56, 84, 61] as RGB, deciduous: [87, 110, 59] as RGB,
};

function hedgeFinish(tags: Record<string, string>) {
  const bank = tags.hedge === 'hedge_bank' || tags.hedge === 'cornish';
  const [r, g, b] = tags.leaf_type === 'needleleaved' ? HEDGE_FOLIAGE.needleleaved
    : tags.leaf_cycle === 'deciduous' ? HEDGE_FOLIAGE.deciduous : HEDGE_FOLIAGE.broadleaved;
  const ramps = [0.78, 0.94, 1.04, 1.16].map((s) => colourOf([Math.round(r * s), Math.round(g * s), Math.round(b * s)]));
  return { bank, ramps, ramp: ramps[0], texture: 0, lineValue: pointValue(ramps[0]) };
}

/** Foliage undulates in geographic coordinates so adjacent tiles agree at their border. */
function hedgeWave(lon: number, lat: number): number {
  const x = lon * Math.cos(lat * Math.PI / 180);
  return 0.5 + 0.3 * Math.sin(x * 119391 + lat * 71387) + 0.2 * Math.sin(x * 179471 - lat * 143333);
}

type Gate = { at: LonLat; width: number; height?: number; finish: ReturnType<typeof finish> };

/** the walls among `lines` (the whole lines, not clipped), the pieces whose middle `tile` holds */
export function buildWalls(tile: Tile, lines: ReadonlyArray<OsmLine>, sampleHeight: HeightSampler, roads?: RoadSurface, deckHeight?: DeckHeightSampler, nodes: ReadonlyArray<OsmPoint> = []): WallData {
  const center = tileCenter(tile);
  const b = tileBounds(tile);
  const owns = ([lon, lat]: LonLat) => lon >= b.west && lon < b.east && lat > b.south && lat <= b.north;
  const padLat = 12 / 111320;
  const padLon = padLat / Math.max(0.08, Math.cos((center.lat * Math.PI) / 180));
  const paddedB = { west: b.west - padLon, east: b.east + padLon, south: b.south - padLat, north: b.north + padLat };
  const verts: number[] = [];
  const attrs: number[] = [];
  const tops: number[] = [];
  const ramps: number[] = [];
  const rampGrade = tunnelWallGrade(roads);
  const toXZ = ([lon, lat]: LonLat): XZ => {
    const [e, n] = latLonToEnu(center, lat, lon, 0);
    return [e, -n];
  };
  const toLL = ([x, z]: XZ): LonLat => {
    const p = enuToLatLon(center, x, -z, 0);
    return [p.lon, p.lat];
  };
  const hasNodes = nodes.some(({ tags }) => isEnclosurePoint(tags));
  const roadAt = hasNodes ? roadsNear(lines, toXZ, b) : undefined;
  const barrierLines = cutBarrierEntrances(lines, nodes, toXZ, roadAt);
  const fenceBarriers = hasNodes ? indexFenceBarriers(barrierLines, nodes, toXZ, roadAt) : undefined;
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

  const hedgePrism = (a: V3[], c: V3[], dir: XZ, left: XZ, finish: ReturnType<typeof hedgeFinish>,
    shade: number, capStart: boolean, capEnd: boolean): void => {
    const { bank, ramps } = finish;
    // Profile runs from the left foot over the crown to the right foot.
    const uvs: XZ[] = [[0, 0], [0, 0], [0, 0], [0, 0]];
    const plain: V3 = [0, 0, 0];
    for (let i = 0; i + 1 < a.length; i++) {
      const ground = i === 0 || i === a.length - 2;
      const crown = i >= 2 && i <= 3;
      const side = i < 3 ? 1 : -1;
      const ramp = ground && bank ? HEDGE_BANK.ramp : ground ? ramps[0] : ramps[shade + Number(crown)];
      face([a[i], a[i + 1], c[i + 1], c[i]], uvs, [side * left[0], Number(crown), side * left[1]], crown ? snowy(ramp) : ramp, plain);
    }
    for (const [cap, profile, side] of [[capStart, a, -1], [capEnd, c, 1]] as const) {
      if (!cap) continue;
      const centre: V3 = [(profile[0][0] + profile[6][0]) / 2, (profile[0][1] + profile[3][1]) / 2, (profile[0][2] + profile[6][2]) / 2];
      for (let j = 0; j < profile.length; j++) {
        face([centre, profile[j], profile[(j + 1) % profile.length]], uvs, [side * dir[0], 0, side * dir[1]], ramps[0], plain);
      }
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

  for (const l of barrierLines) {
    const kind = wallKind(l.tags);
    if (!kind || l.points.length < 2 || !isSurfaceBarrier(l.tags)) continue;
    const hedge = kind === 'hedge' ? hedgeFinish(l.tags) : undefined;
    const type = tagValue(kind === 'fence' ? l.tags.fence_type : l.tags.wall);
    const inferred = kind === 'fence' && Object.hasOwn(MATERIAL_BY_TYPE, type) ? MATERIAL_BY_TYPE[type] : type;
    const material = tagValue(l.tags.material) || inferred || '';
    const isChainLink = kind === 'fence' && (CHAIN_LINK_TYPES.has(type) || CHAIN_LINK_TYPES.has(material));
    const isSolidFence = kind === 'fence' && !isChainLink && (SOLID_FENCE_TYPES.has(type) || SOLID_FENCE_MATERIALS.has(material));
    const dry = material === 'dry_stone' || (kind === 'fence' && material === 'stone');
    // With min_height, height is the top elevation relative to the same base.
    const minHeight = positive(l.tags.min_height) ?? 0;
    const height = positive(l.tags.height);
    const taggedHeight = height === undefined ? undefined : height - minHeight;
    if (taggedHeight !== undefined && taggedHeight <= 0) continue;
    const sink = minHeight > 0 ? 0 : WALL.SINK_M;
    const bottomOffset = minHeight - sink;
    // A gate's width is across the entrance. Its thickness is independent of that width.
    const defaultThick = hedge?.bank ? HEDGE_BANK.width : dry ? WALL.DRY.THICK_M : isSolidFence && material !== 'metal_sheet' ? 0.15 : WALL.THICK_M[kind];
    const width = kind === 'gate' ? undefined : parseLength(l.tags.width);
    const T = hedge ? (width || defaultThick) : (width ?? defaultThick);
    const fallback = Object.hasOwn(WALL.COLOURS, material) ? WALL.COLOURS[material]! :
      isChainLink ? WALL.COLOURS.chain_link! :
      kind === 'gate' ? WALL.GATE : kind === 'fence' ? WALL.FENCE : kind === 'wall' ? WALL.CONCRETE : WALL.STONE;
    const surface = hedge ?? finish(l.tags, material, fallback);
    const layer = roadLayer(l.tags);
    const sampleDeck = layer > 0 ? deckHeight : undefined;
    const lineCutouts = isEnclosureLine(l.tags) ? fenceBarriers?.cutouts.get(l) : undefined;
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
    const H = taggedHeight === undefined ? hedge?.bank ? HEDGE_BANK.height : dry ? WALL.DRY.HEIGHT_M : WALL.HEIGHT_M[kind]
      : taggedHeight - (crenellated ? merlonHeight : 0);
    const topOffset = minHeight + H;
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
      const stations = lineCutouts?.get(i);
      const edgeClip = clipSegment(aLL, bLL, stations?.length ? paddedB : b);
      if (!edgeClip || edgeClip[0] >= edgeClip[1]) continue;
      const edgeLen = rawLengths[e];
      if (edgeLen < 0.05) continue;
      const edgeDir = rawDir(e);
      const aXZ = rawPts[e], bXZ = rawPts[i];
      const llAt = (t: number): LonLat => t === 0 ? aLL : t === 1 ? bLL : [aLL[0] + (bLL[0] - aLL[0]) * t, aLL[1] + (bLL[1] - aLL[1]) * t];

      const intervals: { from: number; to: number; gate?: Gate; startXZ?: XZ; endXZ?: XZ; cutStart: boolean; cutEnd: boolean }[] = [];
      if (!stations?.length) {
        intervals.push({ from: 0, to: 1, cutStart: false, cutEnd: false });
      } else {
        const sorted = [...stations].sort((a, c) => a.t - c.t);
        let from = 0;
        let fromXZ: XZ | undefined;
        let fromCut = false;
        for (let j = 0; j < sorted.length; j++) {
          const s = sorted[j];
          const next = sorted[j + 1]?.t;
          const halfT = s.halfAlongM / edgeLen;
          const start = Math.max(from, s.t - halfT);
          const end = Math.min(next === undefined ? 1 : (s.t + next) / 2, s.t + halfT);
          if (start > from) {
            intervals.push({
              from, to: start,
              startXZ: fromXZ,
              endXZ: !s.gate && s.t === 1 ? s.attachXZ : undefined,
              cutStart: fromCut,
              cutEnd: !s.gate,
            });
          }
          if (s.gate && end > start) {
            intervals.push({
              from: start, to: end,
              gate: {
                at: s.gate.at,
                width: s.halfAlongM * 2,
                height: parseLength(s.gate.tags.height) || undefined,
                finish: finish(s.gate.tags, tagValue(s.gate.tags.material), WALL.GATE),
              },
              cutStart: false,
              cutEnd: false,
            });
          }
          from = end;
          fromXZ = !s.gate && s.t === 0 ? s.attachXZ : undefined;
          fromCut = !s.gate;
        }
        if (1 > from) intervals.push({ from, to: 1, startXZ: fromXZ, cutStart: fromCut, cutEnd: false });
      }

      for (const { from: segFrom, to: segTo, gate, startXZ, endXZ, cutStart, cutEnd } of intervals) {
        const segAXZ: XZ = startXZ ?? [aXZ[0] + (bXZ[0] - aXZ[0]) * segFrom, aXZ[1] + (bXZ[1] - aXZ[1]) * segFrom];
        const segBXZ: XZ = endXZ ?? [aXZ[0] + (bXZ[0] - aXZ[0]) * segTo, aXZ[1] + (bXZ[1] - aXZ[1]) * segTo];
        const segDx = segBXZ[0] - segAXZ[0], segDz = segBXZ[1] - segAXZ[1];
        const segLen = Math.hypot(segDx, segDz);
        if (segLen < 0.05 || segDx * edgeDir[0] + segDz * edgeDir[1] <= 0.01) continue;
        const segDir: XZ = [segDx / segLen, segDz / segLen];
        const segLeft: XZ = [segDir[1], -segDir[0]];
        const segALL: LonLat = startXZ ? toLL(startXZ) : llAt(segFrom);
        const segBLL: LonLat = endXZ ? toLL(endXZ) : llAt(segTo);
        const segClip = clipSegment(segALL, segBLL, b);
        if (!segClip || segClip[0] >= segClip[1]) continue;
        const [clipU0, clipU1] = segClip;
        const clipLen = (clipU1 - clipU0) * segLen;
        const segLLAt = (u: number): LonLat => u === 0 ? segALL : u === 1 ? segBLL : [segALL[0] + (segBLL[0] - segALL[0]) * u, segALL[1] + (segBLL[1] - segALL[1]) * u];
        if (clipLen < 1e-4 || !owns(segLLAt((clipU0 + clipU1) / 2))) continue;

        const segLeftAt = (u: number): XZ => {
          if (u === 0 && !cutStart && segFrom === 0 && rawLeft[e][0] * segLeft[0] + rawLeft[e][1] * segLeft[1] > 0.1) return rawLeft[e];
          if (u === 1 && !cutEnd && segTo === 1 && rawLeft[i][0] * segLeft[0] + rawLeft[i][1] * segLeft[1] > 0.1) return rawLeft[i];
          return segLeft;
        };
        /** a retaining wall: its bottom on the lower side's ground, its top over the higher side's */
        const segSpanAt = (u: number) => {
          const ll = segLLAt(u);
          const xz: XZ = u === 0 ? segAXZ : u === 1 ? segBXZ : toXZ(ll);
          const lv = segLeftAt(u);
          const [lon, lat] = ll;
          const ground = Math.max(0, sampleHeight(lon, lat));
          const deck = sampleDeck?.(xz[0], xz[1], layer, ground);
          if (deck !== undefined) return { u, xz, left: lv, y0: deck + bottomOffset, top: deck + topOffset };
          if (kind !== 'retaining_wall') return { u, xz, left: lv, y0: ground + bottomOffset, top: ground + topOffset };
          const P = WALL.RETAIN_PROBE_M, kx = 1 / (111320 * Math.cos((lat * Math.PI) / 180)), ky = 1 / 111320;
          // world (x east, z south) to lon/lat offsets: z south is −lat
          const side = (s: number) => Math.max(0, sampleHeight(lon + lv[0] * P * s * kx, lat - lv[1] * P * s * ky));
          const high = side(1), low = side(-1);
          const cut = rampGrade?.(lon, lat, -lv[1], -lv[0]);
          const base = Math.min(low, ground, cut?.floor ?? Infinity);
          if (taggedHeight !== undefined) return { u, xz, left: lv, y0: base + bottomOffset, top: base + topOffset };
          const top = cut ? Math.max(cut.rim, high) + WALL.RETAIN_OVER_M : Math.max(high + WALL.RETAIN_OVER_M, low + H);
          return { u, xz, left: lv, y0: base + bottomOffset, top: top + minHeight };
        };

        const steps = Math.max(1, Math.ceil(clipLen / (hedge && !gate ? HEDGE_STEP_M : GRADE_SAMPLE_M)));
        const samples = Array.from({ length: steps + 1 }, (_, k) =>
          segSpanAt(k === 0 ? clipU0 : k === steps ? clipU1 : clipU0 + (clipU1 - clipU0) * k / steps));
        if (hedge && !gate) {
          const wide = hedge.bank || T >= 2;
          const profile = (s: typeof samples[number]): V3[] => {
            const [lon, lat] = segLLAt(s.u);
            const wave = hedgeWave(lon, lat);
            const half = T / 2 * (1 - (wide ? 0.22 : 0.10) * wave);
            const top = s.top - H * (wide ? 0.22 : 0.11) * wave;
            const shoulder = top - H * (wide ? 0.26 : 0.18);
            const base = s.y0 + sink;
            const point = (w: number, y: number): V3 => [s.xz[0] + half * w * s.left[0], y, s.xz[1] + half * w * s.left[1]];
            const crown = wide ? 0.45 : 0.64;
            return [point(wide ? 0.86 : 0.62, s.y0), point(1, hedge.bank ? base + H * 0.27 : shoulder),
              point(crown, top - H * 0.05), point(0, top), point(-crown, top - H * 0.06),
              point(-1, hedge.bank ? base + H * 0.27 : shoulder), point(wide ? -0.86 : -0.62, s.y0)];
          };
          let a = profile(samples[0]);
          for (let k = 1; k < samples.length; k++) {
            const s0 = samples[k - 1], s1 = samples[k], c = profile(s1);
            const [lon, lat] = segLLAt((s0.u + s1.u) / 2);
            const shade = hedgeWave(lon, lat) > 0.55 ? 2 : 1;
            const capStart = s0.u === 0 && (cutStart || segFrom > 0 || e === 0 && !closed);
            const capEnd = s1.u === 1 && (cutEnd || segTo < 1 || i === rawN - 1 && !closed);
            hedgePrism(a, c, segDir, segLeft, hedge, shade, capStart, capEnd);
            tops.push(...a[3], hedge.lineValue, ...c[3], hedge.lineValue);
            a = c;
          }
          continue;
        }
        let kept = samples;
        if (!sampleDeck && steps > 1) {
          const indices = [0];
          const simplify = (a: number, c: number) => {
            let best = -1, maxErr = GROUND_TOL_M;
            const sA = samples[a], sC = samples[c], du = sC.u - sA.u;
            for (let k = a + 1; k < c; k++) {
              const f = (samples[k].u - sA.u) / du;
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
        const pieceHeight = gate?.height ?? (gate && hedge ? WALL.HEIGHT_M.gate : H);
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
          const uFrom = fence ? s0.u * segLen : rawAlong[e] + (segFrom + s0.u * (segTo - segFrom)) * edgeLen;
          const uTo = fence ? s1.u * segLen : rawAlong[e] + (segFrom + s1.u * (segTo - segFrom)) * edgeLen;
          const railOffset = !fence ? 0
            : isGate ? pieceHeight * (1 - GATE_GRID.HIGH)
            : fence.style === 'chain_link' ? pieceHeight * (1 - CHAIN_LINK_FENCE.TOP_WIRE)
            : fence.style === 'wood' ? 0
            : pieceHeight * (1 - FENCE_GRID.RAIL_HEIGHTS[2]);
          if (fence && fence.style !== 'wood') {
            tPanel(s0.xz, s1.xz, s0.left, s1.left, segDir, segLeft, ya0, yb0, ya1, yb1,
              ya1 - railOffset, yb1 - railOffset, thick, ramp, texture, uFrom, uTo,
              ya0 + sink, yb0 + sink, fence, s0.u > 0, s1.u < 1);
          } else {
            block([corner(s0, 1, ya0), corner(s1, 1, yb0), corner(s1, -1, yb0), corner(s0, -1, ya0),
              corner(s0, 1, ya1), corner(s1, 1, yb1), corner(s1, -1, yb1), corner(s0, -1, ya1)],
            ramp, texture, uFrom, uTo, ya0 + sink, yb0 + sink, fence, s0.u > 0, s1.u < 1);
          }
          tops.push(s0.xz[0], ya1 - railOffset, s0.xz[1], lineValue, s1.xz[0], yb1 - railOffset, s1.xz[1], lineValue);
          if (!crenellated) continue;
          const pieceFrom = s0.u * edgeLen, pieceTo = s1.u * edgeLen, pieceLen = pieceTo - pieceFrom;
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
