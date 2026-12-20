import earcut from 'earcut';
import { colourOf, pointValue, snowy, type RGB } from '../engine/palette';
import { isAntenna } from './mast-mesher';
import { buildingAnchor, clipSegment } from './clip';
import { SolidMesh } from './crane-mesher';
import { latLonToEnu, tileBounds, tileCenter, type Tile } from './geodesy';
import { signedOutlineDistance } from './level-outline';
import { pushDishAntenna } from './dish-mesher';
import { isDishAntenna, isSurfacePipeline, manMadeKind, type ManMadeStructure } from './man-made-tags';
import type { LonLat, OsmTileData } from './osm-types';
import { parseLength } from './osm-length';
import { pipeCrossingRoads, pipeCrossings } from './pipe-crossings';
import { taggedMaterialRamp } from './building-mesher';
import { isPowerLine } from './power-mesher';
import { STRUCTURE, type StructureKind } from './structure-kinds';
import type { HeightSampler } from './terrain-source';

type XZ = [number, number];
type V3 = [number, number, number];
type Tags = Record<string, string>;
type Section = { y: number; scale: number };

const STEEL: RGB = [153, 157, 157];
const CONCRETE: RGB = [179, 173, 161];
const BRICK: RGB = [156, 96, 75];
const WOOD: RGB = [109, 92, 73];
const SHADOW: RGB = [54, 52, 49];
const FLAG: RGB = [160, 68, 58];
const COLOUR_KEYS = ['colour', 'color', 'building:colour', 'building:color'];
const SINK_M = 0.3;
const ROUND_SIDES = 16;
const PIPE_SIDES = 8;
const PIPE_STATION_M = 12;
const PIPE_OVERHEAD_M = 4.8;
const PIPE_ROAD_CLEARANCE_M = 5;

/** Untagged height and diameter or width, in metres. */
const SIZE: Record<ManMadeStructure, readonly [number, number]> = {
  storage_tank: [9, 15], silo: [16, 7], tower: [14, 4.2], water_tower: [22, 8], chimney: [24, 2.8],
  utility_pole: [7, 0.22], flagpole: [8, 0.13], obelisk: [10, 2.4],
};
const KIND: Record<ManMadeStructure, StructureKind> = {
  storage_tank: STRUCTURE.TANK, silo: STRUCTURE.TANK, tower: STRUCTURE.TOWER, water_tower: STRUCTURE.TOWER,
  chimney: STRUCTURE.CHIMNEY, utility_pole: STRUCTURE.POWER, flagpole: STRUCTURE.MAN_MADE,
  obelisk: STRUCTURE.OBELISK,
};

const rampFrom = (tags: Tags, fallback: RGB) => taggedMaterialRamp(tags, COLOUR_KEYS, tags.material ?? tags['building:material'], 0.5) ?? colourOf(fallback);
function size(value: string | undefined): number | undefined {
  const m = parseLength(value);
  return m && Number.isFinite(m) ? m : undefined;
}

function circularPlan(x: number, z: number, radius: number, sides: number): XZ[] {
  return Array.from({ length: sides }, (_, i) => {
    const a = i * 2 * Math.PI / sides;
    return [x + Math.cos(a) * radius, z + Math.sin(a) * radius];
  });
}

/** A structure's visible skin between scaled copies of its outline. */
function profile(mesh: SolidMesh, rings: XZ[][], [x, z]: XZ, sections: Section[], ramp: number, cap?: number, inside = false): void {
  const at = (p: XZ, s: Section): V3 => [x + (p[0] - x) * s.scale, s.y, z + (p[1] - z) * s.scale];
  for (const [ri, ring] of rings.entries()) {
    let area = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      area += (a[0] - x) * (b[1] - z) - (b[0] - x) * (a[1] - z);
    }
    const sign = ((area > 0) === (ri === 0)) !== inside ? 1 : -1;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const outward: V3 = [(b[1] - a[1]) * sign, 0, (a[0] - b[0]) * sign];
      for (let j = 1; j < sections.length; j++) {
        const lo = sections[j - 1], hi = sections[j];
        const p = at(a, lo), q = at(b, lo), r = at(b, hi), s = at(a, hi);
        if (hi.scale === 0) mesh.face([p, q, r], outward, ramp);
        else mesh.face([p, q, r, s], outward, ramp);
      }
    }
  }
  const top = sections[sections.length - 1];
  if (cap === undefined || top.scale === 0) return;
  const vertices = rings.flat(), holes: number[] = [];
  let n = rings[0].length;
  for (const ring of rings.slice(1)) { holes.push(n); n += ring.length; }
  const tris = earcut(vertices.flat(), holes, 2);
  for (let i = 0; i < tris.length; i += 3) mesh.face(tris.slice(i, i + 3).map((j) => at(vertices[j], top)), [0, 1, 0], cap);
}

function outlinePlan(rings: LonLat[][], project: (p: LonLat) => XZ): XZ[][] {
  return rings.map((ring) => {
    const first = ring[0], last = ring[ring.length - 1];
    const closed = ring.length > 1 && first[0] === last[0] && first[1] === last[1];
    return (closed ? ring.slice(0, -1) : ring).map(project);
  }).filter((ring) => ring.length >= 3);
}

function model(mesh: SolidMesh, kind: ManMadeStructure, tags: Tags, p: XZ, ground: number, outline?: XZ[][], low = ground): void {
  const [x, z] = p;
  const [defaultHeight, defaultWidth] = SIZE[kind];
  const shaftHeight = kind === 'obelisk' ? size(tags['obelisk:height']) : undefined;
  const h = size(tags.height) ?? (shaftHeight === undefined ? defaultHeight : shaftHeight / 0.84);
  const radius = outline?.[0].reduce((r, [px, pz]) => Math.max(r, Math.hypot(px - x, pz - z)), 0);
  const diameter = size(tags.diameter) ?? size(tags.width) ?? (radius ? radius * 2 : defaultWidth);
  const top = ground + h, foot = low - SINK_M;
  const square = kind === 'obelisk'
    ? [[x - diameter / 2, z - diameter / 2], [x + diameter / 2, z - diameter / 2],
      [x + diameter / 2, z + diameter / 2], [x - diameter / 2, z + diameter / 2]] as XZ[] : undefined;
  const rings = outline ?? [square ?? circularPlan(x, z, diameter / 2, kind === 'utility_pole' || kind === 'flagpole' ? 8 : ROUND_SIDES)];
  const solid = (sections: Section[], ramp: number, cap?: number) => profile(mesh, rings, p, sections, ramp, cap);
  const plain = (ramp: number, cap = snowy(ramp)) => solid([{ y: foot, scale: 1 }, { y: top, scale: 1 }], ramp, cap);

  switch (kind) {
    case 'obelisk': {
      const base = ground + (shaftHeight && shaftHeight < h ? h - shaftHeight : 0.16 * h);
      const material = tags['obelisk:material'] ?? tags.material;
      const stone = taggedMaterialRamp(tags, COLOUR_KEYS, material, 0.5) ?? colourOf([194, 183, 162]);
      solid([{ y: foot, scale: 1 }, { y: base, scale: 1 }], stone, snowy(stone));
      solid([{ y: base, scale: 0.74 }, { y: top - (top - base) * 0.11, scale: 0.52 }, { y: top, scale: 0 }], stone);
      break;
    }
    case 'storage_tank':
    case 'silo': {
      const ramp = rampFrom(tags, kind === 'silo' ? STEEL : CONCRETE);
      const shape = tags['roof:shape'];
      const taggedRoof = parseLength(tags['roof:height']);
      const roof = Math.min(h * 0.46, taggedRoof ?? (shape === 'flat' || (kind === 'storage_tank' && !shape) ? 0 : h * 0.16));
      const wall = [{ y: foot, scale: 1 }, { y: top - roof, scale: 1 }];
      const roofRamp = taggedMaterialRamp(tags, ['roof:colour', 'roof:color'], tags['roof:material'], 0.5);
      if (roof <= 0 || shape === 'flat') { plain(ramp, snowy(roofRamp ?? ramp)); break; }
      // Tapered roofs are safe on convex footprints. Preserve concave areas as flat caps.
      const ring = rings[0];
      const turns = ring.map((a, i) => {
        const b = ring[(i + 1) % ring.length], c = ring[(i + 2) % ring.length];
        return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      });
      if (rings.length > 1 || (turns.some((n) => n > 0.001) && turns.some((n) => n < -0.001))) { plain(ramp, snowy(roofRamp ?? ramp)); break; }
      solid(wall, ramp);
      const sections = [{ y: top - roof, scale: 1 }];
      if (shape === 'dome') sections.push({ y: top - roof * 0.46, scale: 0.85 }, { y: top - roof * 0.13, scale: 0.52 });
      sections.push({ y: top, scale: 0 });
      solid(sections, roofRamp ?? colourOf(STEEL));
      break;
    }
    case 'chimney': {
      const ramp = rampFrom(tags, BRICK), soot = colourOf(SHADOW);
      if (rings.length > 1) { plain(ramp); break; }
      const rim = outline ? 1 : 0.68;
      solid([{ y: foot, scale: 1 }, { y: top, scale: rim }], ramp);
      const throat = [{ y: top - Math.min(h * 0.2, 2), scale: rim * 0.69 }, { y: top, scale: rim * 0.69 }];
      profile(mesh, rings, p, throat, soot, undefined, true);
      solid([throat[0]], soot, soot);
      const wall = rings[0], rimPoint = ([a, b]: XZ, scale: number): V3 => [x + (a - x) * scale, top, z + (b - z) * scale];
      for (let i = 0; i < wall.length; i++) {
        const a = wall[i], b = wall[(i + 1) % wall.length];
        mesh.face([rimPoint(a, rim), rimPoint(b, rim), rimPoint(b, rim * 0.69), rimPoint(a, rim * 0.69)], [0, 1, 0], ramp);
      }
      break;
    }
    case 'water_tower': {
      const ramp = rampFrom(tags, CONCRETE);
      const offset = ground + h * 0.68;
      if (tags['tower:construction'] === 'lattice' || tags['tower:construction'] === 'guyed_lattice') {
        const legs = circularPlan(x, z, diameter * 0.32, 4);
        for (let i = 0; i < legs.length; i++) {
          const a: V3 = [legs[i][0], foot, legs[i][1]], b: V3 = [legs[i][0], offset, legs[i][1]], next = legs[(i + 1) % legs.length];
          mesh.beam(a, b, 0.24, 0.24, ramp);
          mesh.beam(a, [next[0], offset, next[1]], 0.1, 0.1, ramp);
        }
      } else solid([{ y: foot, scale: 0.42 }, { y: offset, scale: 0.3 }], ramp);
      solid([{ y: offset - h * 0.06, scale: 0.3 }, { y: offset, scale: 0.55 }, { y: ground + h * 0.78, scale: 1 },
        { y: ground + h * 0.94, scale: 1 }, { y: top, scale: 0.72 }], ramp, snowy(ramp));
      break;
    }
    case 'tower': {
      const type = tags['tower:type'], construction = tags['tower:construction'];
      const ramp = rampFrom(tags, CONCRETE);
      if (construction === 'lattice' || construction === 'guyed_lattice') {
        mesh.truss([x, foot, z], [x, top, z], diameter, diameter, Math.max(1.5, h / 8), Math.min(0.16, diameter * 0.09), ramp);
      } else if (type === 'observation' || type === 'bell_tower') {
        solid([{ y: foot, scale: 0.74 }, { y: ground + h * 0.76, scale: 0.74 }, { y: ground + h * 0.8, scale: 1 },
          { y: ground + h * 0.91, scale: 1 }, { y: top, scale: type === 'bell_tower' ? 0 : 0.86 }], ramp, snowy(ramp));
      } else if (type === 'lighting') {
        solid([{ y: foot, scale: 0.35 }, { y: top - h * 0.05, scale: 0.18 }], ramp);
        mesh.block(x, z, 1, 0, diameter * 0.8, diameter * 0.25, top - h * 0.05, top, ramp);
      } else plain(ramp);
      break;
    }
    case 'utility_pole': {
      const ramp = rampFrom(tags, WOOD);
      solid([{ y: foot, scale: 1 }, { y: top, scale: 0.57 }], ramp, ramp);
      mesh.block(x, z, 1, 0, Math.max(0.38, diameter * 2.4), 0.12, top - h * 0.07, top - h * 0.05, colourOf(STEEL));
      break;
    }
    case 'flagpole': {
      const ramp = rampFrom(tags, STEEL);
      solid([{ y: foot, scale: 1 }, { y: top, scale: 0.52 }], ramp, ramp);
      const length = Math.min(h * 0.33, 3.8), depth = length * 0.55;
      const dx = Math.cos(x * 0.02 + z * 0.01), dz = Math.sin(x * 0.02 + z * 0.01);
      const flagRamp = colourOf(FLAG), normal: V3 = [-dz, 0, dx];
      const flagAt = (t: number, bottom: boolean): V3 => [x + dx * length * t - dz * Math.sin(t * Math.PI * 2) * length * 0.08,
        top - h * 0.05 - depth * (bottom ? 1 : 0) - t * depth * 0.18,
        z + dz * length * t + dx * Math.sin(t * Math.PI * 2) * length * 0.08];
      for (let i = 0; i < 4; i++) {
        const a = i / 4, b = (i + 1) / 4;
        const face = [flagAt(a, false), flagAt(b, false), flagAt(b, true), flagAt(a, true)];
        mesh.face(face, normal, flagRamp);
        mesh.face(face, [dz, 0, -dx], flagRamp);
      }
      break;
    }
  }
}

/** OSM pipeline diameters without a unit are in millimetres. */
function pipeDiameter(value: string | undefined): number {
  if (!value) return 0.45;
  const token = value.trim().replace(',', '.');
  const metric = /^(\d+(?:\.\d+)?)\s*(mm|cm)?$/i.exec(token);
  const diameter = metric ? Number(metric[1]) / (metric[2]?.toLowerCase() === 'cm' ? 100 : 1000) : size(token);
  return diameter ? Math.min(5, Math.max(0.025, diameter)) : 0.45;
}

/** A shared cross-section at a bend, widened along the bisector to keep the bore continuous. */
function pipeMitre(a: XZ, b: XZ | undefined): XZ {
  if (!b) return a;
  const scale = 1 + a[0] * b[0] + a[1] * b[1];
  return scale > 0.35 ? [(a[0] + b[0]) / scale, (a[1] + b[1]) / scale] : a;
}

type PipeSection = { side: XZ; pitch?: number };

function pipeSpan(mesh: SolidMesh, a: V3, b: V3, radius: number, ramp: number, normal: XZ, start: PipeSection, end: PipeSection, caps: [boolean, boolean] = [false, false]): void {
  const rim = (p: V3, { side: [nx, nz], pitch = 0 }: PipeSection, i: number): V3 => {
    const angle = i * 2 * Math.PI / PIPE_SIDES;
    const c = radius * Math.cos(angle), s = radius * Math.sin(angle);
    return [p[0] + nx * c + nz * s * pitch, p[1] + s, p[2] + nz * c - nx * s * pitch];
  };
  const vertical = a[0] === b[0] && a[2] === b[2];
  for (let i = 0; i < PIPE_SIDES; i++) {
    const angle = (i + 0.5) * 2 * Math.PI / PIPE_SIDES, c = Math.cos(angle), s = Math.sin(angle);
    const p = rim(a, start, i), q = rim(a, start, i + 1), r = rim(b, end, i + 1), last = rim(b, end, i);
    const turn = vertical ? Math.sign(b[1] - a[1]) * s : 0;
    mesh.face([p, q, r, last], [normal[0] * c + normal[1] * turn, vertical ? 0 : s, normal[1] * c - normal[0] * turn], ramp);
    if (caps[0]) mesh.face([a, q, p], [normal[1], 0, -normal[0]], ramp);
    if (caps[1]) mesh.face([b, last, r], [-normal[1], 0, normal[0]], ramp);
  }
}

/** Standalone man-made solids use the existing building pass and leave terrain and road heights alone. */
export function buildManMade(tile: Tile, data: OsmTileData, sampleHeight: HeightSampler) {
  const bounds = tileBounds(tile), center = tileCenter(tile);
  const owns = ([lon, lat]: LonLat) => lon >= bounds.west && lon < bounds.east && lat > bounds.south && lat <= bounds.north;
  const project = ([lon, lat]: LonLat): XZ => {
    const [x, n] = latLonToEnu(center, lat, lon, 0);
    return [x, -n];
  };
  const ground = ([lon, lat]: LonLat) => Math.max(0, sampleHeight(lon, lat));
  const meshes = new Map<StructureKind, SolidMesh>();
  const meshOf = (kind: StructureKind) => {
    let mesh = meshes.get(kind);
    if (!mesh) meshes.set(kind, mesh = new SolidMesh());
    return mesh;
  };
  const aboveGround = (tags: Tags) => !['underground', 'underwater', 'indoor'].includes(tags.location) && tags.indoor !== 'yes' &&
    !(Number(tags.layer) < 0) && (!tags.tunnel || tags.tunnel === 'no');
  const kindOf = (tags: Tags) => manMadeKind(tags.man_made) ?? manMadeKind(tags['building:part']) ?? manMadeKind(tags.building);
  type ModelKind = ManMadeStructure | 'dish';
  const modelKindOf = (tags: Tags): ModelKind | undefined => isDishAntenna(tags) ? 'dish' : manMadeKind(tags.man_made);
  const buildingKindOf = (tags: Tags): ModelKind | undefined => isDishAntenna(tags) ? 'dish' : kindOf(tags);
  const structureKindOf = (kind: ModelKind, tags: Tags): StructureKind =>
    kind === 'dish' ? (tags.man_made === 'tower' ? STRUCTURE.TOWER : STRUCTURE.MAN_MADE) : KIND[kind];
  const specialized = (tags: Tags) => isAntenna(tags) || tags['tower:type'] === 'minaret';
  const footprints = new Map<ModelKind, XZ[][][]>();
  const remember = (kind: ModelKind, plan: XZ[][]) => {
    const found = footprints.get(kind);
    if (found) found.push(plan); else footprints.set(kind, [plan]);
  };
  for (const b of data.buildings) {
    const kind = buildingKindOf(b.tags);
    if (kind && aboveGround(b.tags)) remember(kind, b.rings.map((r) => r.map(project)));
  }
  for (const a of data.areas) {
    const kind = modelKindOf(a.tags);
    if (!kind || !aboveGround(a.tags) || specialized(a.tags) || !a.rings[0]?.length) continue;
    const at = buildingAnchor(a.rings[0]), plan = outlinePlan(a.rings, project);
    if (!plan.length) continue;
    const p = project(at);
    const duplicate = footprints.get(kind)?.some((rings) => signedOutlineDistance(rings, ...p) <= 0);
    remember(kind, a.rings.map((r) => r.map(project)));
    if (!owns(at) || duplicate) continue;
    let high = kind === 'dish' ? ground(at) : -Infinity, low = kind === 'dish' ? ground(at) : Infinity;
    for (const vertex of a.rings[0]) {
      const y = ground(vertex);
      high = Math.max(high, y); low = Math.min(low, y);
    }
    if (kind === 'dish') {
      const radius = plan[0].reduce((r, [px, pz]) => Math.max(r, Math.hypot(px - p[0], pz - p[1])), 0);
      pushDishAntenna(meshOf(structureKindOf(kind, a.tags)), a.tags, at, p, high, radius ? radius * 2 : undefined, low);
    } else {
      model(meshOf(KIND[kind]), kind, a.tags, p, high, plan, low);
    }
  }

  const powerNodes = new Map<string, XZ[]>();
  const poles = data.points.some((p) => p.tags.man_made === 'utility_pole');
  const poleCell = (x: number, z: number) => `${Math.floor(x / 2)},${Math.floor(z / 2)}`;
  if (poles) for (const l of data.lines) {
    if (!isPowerLine(l.tags)) continue;
    for (const at of l.points) {
      const p = project(at), k = poleCell(...p), list = powerNodes.get(k);
      if (list) list.push(p); else powerNodes.set(k, [p]);
    }
  }
  const lines: number[] = [];
  for (const { at, tags } of data.points) {
    const kind = modelKindOf(tags);
    if (!kind || !owns(at) || !aboveGround(tags) || specialized(tags)) continue;
    const p = project(at);
    if (footprints.get(kind)?.some((rings) => signedOutlineDistance(rings, ...p) <= 0.6)) continue;
    if (kind === 'utility_pole') {
      const nearby = new Set<XZ[]>();
      for (const dx of [-1, 1]) for (const dz of [-1, 1]) {
        const cell = powerNodes.get(poleCell(p[0] + dx, p[1] + dz));
        if (cell) nearby.add(cell);
      }
      if ([...nearby].some((cell) => cell.some(([x, z]) => Math.hypot(x - p[0], z - p[1]) <= 1))) continue;
    }
    if (kind === 'dish') {
      pushDishAntenna(meshOf(structureKindOf(kind, tags)), tags, at, p, ground(at));
    } else {
      model(meshOf(KIND[kind]), kind, tags, p, ground(at));
    }
  }

  const pipeLineValue = pointValue(colourOf(STEEL));
  const pipelines = data.lines.filter(({ tags }) => isSurfacePipeline(tags));
  const crossingRoads = pipelines.length ? pipeCrossingRoads(data.lines, project) : [];
  for (const { points, tags } of pipelines) {
    const mesh = meshOf(STRUCTURE.MAN_MADE), ramp = rampFrom(tags, STEEL);
    const radius = pipeDiameter(tags.diameter) / 2;
    const clearance = size(tags.min_height) ?? (tags.location === 'overhead' ? PIPE_OVERHEAD_M : tags.location === 'surface' ? 0.04 : 0.55);
    const rise = clearance >= PIPE_OVERHEAD_M ? 0 : PIPE_ROAD_CLEARANCE_M - clearance;
    const path = points.map(project);
    const distances = [0];
    for (let i = 1; i < path.length; i++) {
      distances.push(distances[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
    }
    const crossings = pipeCrossings(path, distances, crossingRoads, radius);
    const normalAt = (i: number): XZ | undefined => {
      const a = path[i - 1], b = path[i];
      if (!a || !b) return undefined;
      const dx = b[0] - a[0], dz = b[1] - a[1], length = distances[i] - distances[i - 1];
      return length >= 0.01 ? [dz / length, -dx / length] : undefined;
    };
    const runs: { i: number; from: number; to: number; overRoad: boolean }[] = [];
    for (let i = 1; i < points.length; i++) {
      const d = distances[i - 1], length = distances[i] - d;
      if (length < 0.01) continue;
      let start = 0;
      for (const [from, to] of crossings) {
        const lo = Math.max(0, (from - d) / length), hi = Math.min(1, (to - d) / length);
        if (lo >= hi) continue;
        if (lo > start) runs.push({ i, from: start, to: lo, overRoad: false });
        runs.push({ i, from: lo, to: hi, overRoad: true });
        start = hi;
      }
      if (start < 1) runs.push({ i, from: start, to: 1, overRoad: false });
    }
    for (const [j, run] of runs.entries()) {
      const { i, from, to, overRoad } = run;
      const a = points[i - 1], b = points[i], clip = clipSegment(a, b, bounds);
      if (!clip) continue;
      const normal = normalAt(i)!;
      const llAt = (t: number): LonLat => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const station = (t: number, raised = overRoad): V3 => {
        const ll = llAt(t), [x, z] = project(ll);
        return [x, ground(ll) + clearance + radius + (raised ? rise : 0), z];
      };
      const prev = runs[j - 1]?.overRoad ?? overRoad, next = runs[j + 1]?.overRoad ?? overRoad;
      // The same slanted ring joins the upright and horizontal spans at each elbow.
      const pitch = Math.min(1, rise / (2 * radius));
      const entry = { side: from === 0 ? pipeMitre(normal, normalAt(i - 1)) : normal, pitch: pitch * (Number(overRoad) - Number(prev)) };
      const exit = { side: to === 1 ? pipeMitre(normal, normalAt(i + 1)) : normal, pitch: pitch * (Number(next) - Number(overRoad)) };
      const emit = (start: V3, end: V3, s: PipeSection, e: PipeSection, caps?: [boolean, boolean]) => {
        pipeSpan(mesh, start, end, radius, ramp, normal, s, e, caps);
        lines.push(...start, pipeLineValue, ...end, pipeLineValue);
      };
      if (entry.pitch && owns(llAt(from))) emit(station(from, prev), station(from), entry, entry);
      const lo = Math.max(from, clip[0]), hi = Math.min(to, clip[1]);
      if (lo >= hi) continue;
      const steps = Math.ceil((distances[i] - distances[i - 1]) / PIPE_STATION_M);
      for (let k = Math.floor(lo * steps); k < Math.ceil(hi * steps); k++) {
        const u = Math.max(lo, k / steps), v = Math.min(hi, (k + 1) / steps);
        if (v - u < 1e-9) continue;
        const start = station(u), end = station(v);
        emit(start, end, u === from ? entry : { side: normal }, v === to ? exit : { side: normal },
          [u === 0 && j === 0, v === 1 && j === runs.length - 1]);
        const supportT = (k + 0.5) / steps;
        if (overRoad || clearance <= 0.1 || supportT < u || supportT >= v) continue;
        const supportAt = llAt(supportT);
        if (!owns(supportAt)) continue;
        const t = (supportT - u) / (v - u), [x, z] = project(supportAt);
        const y = start[1] + (end[1] - start[1]) * t;
        const foot = Math.min(y - radius, ground(supportAt)) - SINK_M;
        const w = Math.max(0.18, radius * 0.8);
        mesh.block(x, z, 1, 0, w, w, foot, y, colourOf(CONCRETE));
      }
    }
  }
  return {
    parts: [...meshes].map(([kind, mesh]) => [{ vertices: new Float32Array(mesh.verts), ramps: new Uint32Array(mesh.ramps) }, kind] as const),
    lines: new Float32Array(lines),
  };
}
