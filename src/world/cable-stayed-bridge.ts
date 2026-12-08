import { colourOf, LIGHT } from '../engine/palette';
import type { DeckRun, DeckStation } from './bridge-mesher';
import { bridgeAxis, RUSSKY, type BridgeProject } from './cable-stayed-sites';
import { SolidMesh } from './crane-mesher';
import { signedOutlineDistance } from './level-outline';
import { packMesh, type PackedMesh } from './mesh-buffers';
import type { LonLat, OsmArea } from './osm-types';
import { roadLayer } from './way-styles';

type XZ = [number, number];
type XYZ = [number, number, number];
type Surface = (x: number, z: number) => number;
type PlanPredicate = (x: number, z: number) => boolean;
type Axis = ReturnType<typeof bridgeAxis>;

// Pylon stations on the mapped bridge axis, based on the southern quay and the 737 m main span.
// Tower proportions and stay layout: https://gpsm.ru/files/1-A3-GPSM-07-2022-66site.pdf#page=10
const ZOLOTOY = {
  osm: 'Золотой мост',
  south: [131.896285, 43.106018] as LonLat,
  north: [131.896416, 43.112650] as LonLat,
  towerAboveDeck: 158.3,
  topHalfWidth: 27.35,
  backStayReach: 264,
  staysPerFan: 24,
} as const;

const PYLON_RAMP = colourOf([206, 205, 197]);
const STAY_RAMP = colourOf([203, 213, 222]);
const RUSSKY_STAY_RAMPS = [colourOf([222, 226, 228]), colourOf([105, 142, 198]), colourOf([189, 81, 80])];

/** A perpendicular slice through the fitted slab, including any widening to the mapped outline. */
function deckSection(runs: readonly DeckRun[], along: (p: XZ) => number, across: (p: XZ) => number, d: number): [XYZ, XYZ] | undefined {
  const hits: XYZ[] = [];
  const edge = (run: DeckRun, s: DeckStation, side: 1 | -1): XYZ => {
    const [x, z] = (side === 1 ? s.l : s.r) ?? [s.x + s.nx * s.half * side, s.z + s.nz * s.half * side];
    const y = run.level ? s.y : s.y - s.ground + (side === 1 ? s.groundL : s.groundR);
    return [x, y, z];
  };
  for (const run of runs) for (let i = 1; i < run.stations.length; i++) {
    const a = run.stations[i - 1], b = run.stations[i];
    const from = along([a.x, a.z]), to = along([b.x, b.z]);
    if (Math.abs(to - from) < 0.01 || d < Math.min(from, to) || d > Math.max(from, to)) continue;
    const f = (d - from) / (to - from);
    for (const side of [-1, 1] as const) {
      const p = edge(run, a, side), q = edge(run, b, side);
      hits.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f, p[2] + (q[2] - p[2]) * f]);
    }
  }
  if (hits.length < 2) return;
  hits.sort((a, b) => across([a[0], a[2]]) - across([b[0], b[2]]));
  return [hits[0], hits[hits.length - 1]];
}

function matchesSite(name: string, axis: Axis, run: DeckRun, halfWidth: number): boolean {
  return run.owner?.name === name && run.stations.some(({ x, z }) =>
    Math.abs(axis.across([x, z])) < halfWidth && Math.abs(axis.along([x, z]) - axis.length / 2) < axis.length / 2 + 400);
}

/** Apply support rules and fit the known sites' pylons and stays to the generated deck. */
export function buildCableStayedBridge(
  runs: DeckRun[], areas: readonly OsmArea[], project: BridgeProject,
  groundAt: Surface, isWater: PlanPredicate, ownsStation: PlanPredicate = () => true,
): (PackedMesh & { beacons: Float32Array }) | undefined {
  const outlines = areas.filter((a) => a.tags.man_made === 'bridge' && a.tags['bridge:structure'] === 'cable-stayed')
    .map(({ tags, rings }) => ({ tags, rings: rings.filter((ring) => ring.length >= 3).map((ring) => {
      const projected = ring.map((p) => project(...p));
      const [x, z] = projected[0], [endX, endZ] = projected.at(-1)!;
      if (x !== endX || z !== endZ) projected.push(projected[0]);
      return projected;
    }) }));
  const goldenAxis = bridgeAxis(ZOLOTOY.south, ZOLOTOY.north, project);
  const russkyAxis = bridgeAxis(RUSSKY.island, RUSSKY.mainland, project);
  const goldenRuns: DeckRun[] = [], russkyRuns: DeckRun[] = [];

  for (const run of runs) {
    const tags = run.owner;
    if (!run.bridge || run.solid || !tags) continue;
    // Existing PMTiles kept the bridge outline, name and ways, but omitted bridge:structure.
    const golden = matchesSite(ZOLOTOY.osm, goldenAxis, run, 25), russky = matchesSite(RUSSKY.name, russkyAxis, run, 35);
    const structure = tags['bridge:structure'];
    const cableStayed = structure === 'cable-stayed' || (structure === undefined && (golden || russky || outlines.some((a) =>
      (a.tags.layer === undefined || roadLayer(a.tags) === run.layer) && (!a.tags.name || !tags.name || a.tags.name === tags.name)
      && run.stations.some(({ x, z }) => signedOutlineDistance(a.rings, x, z) <= 0))));
    if (!cableStayed) continue;
    const blocked = run.blocked;
    const axis = russky ? russkyAxis : goldenAxis, margin = russky ? 8 : 5;
    run.blocked = (x, z) => {
      const d = axis.along([x, z]);
      return ((golden || russky) && d >= -margin && d <= axis.length + margin) || (!russky && isWater(x, z)) || !!blocked?.(x, z);
    };
    if (golden && tags.highway) goldenRuns.push(run);
    if (russky && tags.highway) {
      run.slabDepth = RUSSKY.slabDepth;
      russkyRuns.push(run);
    }
  }
  if (!goldenRuns.length && !russkyRuns.length) return;

  const solid = new SolidMesh();
  const beacons: number[] = [];
  if (goldenRuns.length) buildZolotoy(solid, beacons, goldenRuns, goldenAxis, groundAt, isWater);
  if (russkyRuns.length) buildRussky(solid, beacons, russkyRuns, russkyAxis, project, ownsStation);
  return solid.ramps.length ? { ...packMesh(solid), beacons: new Float32Array(beacons) } : undefined;
}

function buildZolotoy(solid: SolidMesh, beacons: number[], main: DeckRun[], axis: Axis, groundAt: Surface, isWater: PlanPredicate): void {
  const { length, dx, dz, along, across, at: point } = axis;
  for (const [d, direction] of [[0, 1], [length, -1]] as const) {
    const atPylon = deckSection(main, along, across, d);
    if (!atPylon) continue;
    const deckY = (atPylon[0][1] + atPylon[1][1]) / 2;
    const peakY = deckY + ZOLOTOY.towerAboveDeck;
    const legs = ([-1, 1] as const).map((side, i) => {
      const edge = atPylon[i];
      const offset = across([edge[0], edge[2]]) + side * 1.6;
      const footing = [[0, 0], [-4, -3], [-4, 3], [4, -3], [4, 3]].map(([l, w]) => point(d + l, offset + w, 0));
      return { side, i, offset, footing };
    });
    if (legs.some(({ footing }) => footing.some(([x, , z]) => isWater(x, z)))) continue;
    for (const { side, i, offset, footing } of legs) {
      const footY = Math.min(...footing.map(([x, , z]) => groundAt(x, z))) - 1;
      const ring = (u: number, y: number, depth: number, width: number): XYZ[] => [
        point(d - depth / 2, u - width / 2, y), point(d + depth / 2, u - width / 2, y),
        point(d + depth / 2, u + width / 2, y), point(d - depth / 2, u + width / 2, y),
      ];
      const tip = side * ZOLOTOY.topHalfWidth;
      const sections = [ring(offset, footY, 8, 6), ring(offset, deckY, 6, 4.5), ring(tip, peakY, 3.1, 3.3)];
      const normals: XYZ[] = [[dz, 0, -dx], [dx, 0, dz], [-dz, 0, dx], [-dx, 0, -dz]];
      for (let k = 1; k < sections.length; k++) {
        const a = sections[k - 1], b = sections[k];
        for (let j = 0; j < 4; j++) {
          const n = (j + 1) % 4;
          solid.face([a[j], a[n], b[n], b[j]], normals[j], PYLON_RAMP);
        }
      }
      solid.face(sections[2], [0, 1, 0], PYLON_RAMP);

      for (const [x, y, z] of sections[2]) beacons.push(x, y + 0.45, z, LIGHT.RED);
      const [lower, upper] = [sections[1], sections[2]];
      for (const fraction of [0.18, 0.51, 0.78]) {
        for (const [i, p] of lower.entries()) {
          const q = upper[i], n = normals[i], m = normals[(i + 3) % 4];
          beacons.push(p[0] + (q[0] - p[0]) * fraction + (n[0] + m[0]) * 0.2,
            p[1] + (q[1] - p[1]) * fraction,
            p[2] + (q[2] - p[2]) * fraction + (n[2] + m[2]) * 0.2, LIGHT.RED);
        }
      }

      for (const sign of [-1, 1]) {
        const reach = sign === direction ? length / 2 - 8 : ZOLOTOY.backStayReach;
        for (let j = 0; j < ZOLOTOY.staysPerFan; j++) {
          const t = j / (ZOLOTOY.staysPerFan - 1);
          const section = deckSection(main, along, across, d + sign * (24 + (reach - 24) * t));
          if (!section) continue;
          const [x, y, z] = section[i];
          const height = deckY + ZOLOTOY.towerAboveDeck * (0.53 + 0.43 * t);
          const lean = (height - deckY) / (peakY - deckY);
          const anchor = point(d + sign * (2.6 - lean), offset + (tip - offset) * lean, height);
          solid.beam(anchor, [x + dz * side * 0.35, y + 0.45, z - dx * side * 0.35], 0.22, 0.22, STAY_RAMP);
        }
      }
    }
  }
}

function buildRussky(solid: SolidMesh, beacons: number[], runs: DeckRun[], axis: Axis, project: BridgeProject, ownsStation: PlanPredicate): void {
  const { length, dx, dz, along, across, at } = axis;
  const shaftBase = 187.58;
  const footingTop = 4.9;
  // A perpendicular slice may hit clipped carriageways in two tiles. Use its centre to choose one.
  const localSection = (d: number): [XYZ, XYZ] | undefined => {
    const [x, , z] = at(d, 0, 0);
    if (ownsStation(x, z)) return deckSection(runs, along, across, d);
  };
  const normals: XYZ[] = [[dz, 0, -dx], [dx, 0, dz], [-dz, 0, dx], [-dx, 0, -dz]];
  const ring = (d: number, offset: number, y: number, depth: number, width: number): XYZ[] => [
    at(d - depth / 2, offset - width / 2, y), at(d + depth / 2, offset - width / 2, y),
    at(d + depth / 2, offset + width / 2, y), at(d - depth / 2, offset + width / 2, y),
  ];
  const join = (a: XYZ[], b: XYZ[]) => {
    for (let i = 0; i < 4; i++) {
      const next = (i + 1) % 4;
      solid.face([a[i], a[next], b[next], b[i]], normals[i], PYLON_RAMP);
    }
  };

  for (const [tower, d, inward] of [[0, 0, 1], [1, length, -1]] as const) {
    const section = localSection(d);
    if (section) {
      const deckY = (section[0][1] + section[1][1]) / 2;
      const [x, , z] = at(d, 0, deckY);
      const crossbeamY = deckY - 4;
      const feet = RUSSKY.foundations[tower].map((p) => project(...p));
      for (const foot of feet) {
        const offset = across(foot);
        solid.block(...foot, dx, dz, 17, 17, -8.2, footingTop, PYLON_RAMP);
        const leg = ring(along(foot), offset, footingTop, 11, 10);
        const mid = ring(d, offset * 0.65, crossbeamY, 9.5, 8.5);
        const shoulder = ring(d, Math.sign(offset) * 3.8, shaftBase, 9, 7.6);
        join(leg, mid);
        join(mid, shoulder);
      }
      const spread = Math.max(...feet.map((foot) => Math.abs(across(foot)))) * 1.3;
      solid.block(x, z, -dz, dx, spread, 8, crossbeamY - 3.5, crossbeamY + 3.5, PYLON_RAMP);
      const shoulder = ring(d, 0, shaftBase, 9, 15.2);
      const tip = ring(d, 0, RUSSKY.towerTop, 7, 9);
      join(shoulder, tip);
      solid.face(tip, [0, 1, 0], PYLON_RAMP);
      for (const [x, y, z] of tip) beacons.push(x, y + 0.45, z, LIGHT.RED);
      for (const t of [0.25, 0.65]) {
        for (const [i, p] of shoulder.entries()) {
          const q = tip[i], n = normals[i], m = normals[(i + 3) % 4];
          beacons.push(p[0] + (q[0] - p[0]) * t + (n[0] + m[0]) * 0.2,
            p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t + (n[2] + m[2]) * 0.2, LIGHT.RED);
        }
      }
    }

    // The deck anchor owns each stay, including when the pylon stands across a tile boundary.
    for (const sign of [-1, 1]) {
      const reach = sign === inward ? length / 2 - 9 : 315;
      const start = sign === inward ? 52 : 40;
      for (let j = 0; j < 21; j++) {
        const t = j / 20;
        const section = localSection(d + sign * (start + (reach - start) * t));
        if (!section) continue;
        const height = shaftBase + 5 + (RUSSKY.towerTop - shaftBase - 11) * t;
        for (const [i, [x, y, z]] of section.entries()) {
          const side = 2 * i - 1;
          const anchor = at(d + sign * (4.5 - t), side * (7.1 - 2.9 * t), height);
          solid.beam(anchor, [x + dz * side * 0.3, y + 0.45, z - dx * side * 0.3], 0.29, 0.29, RUSSKY_STAY_RAMPS[Math.floor(j / 7)]);
        }
      }
    }
  }
}
