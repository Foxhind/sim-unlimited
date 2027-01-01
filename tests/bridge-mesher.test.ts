import { describe, expect, it } from 'vitest';
import { BARRIER_TEXTURE, colourOf, ELEVATED_SURFACE_FLAG, GROUND_SURFACE_RGB, LIGHT, RAMP, TIMBER_RAILING } from '../src/engine/palette';
import { buildDecks, deckJoint, insertAt, MITRE_LIMIT, PARAPET_M, PARAPET_THICK_M, PIER_MIN_CLEAR_M, SHARED_DECK, SLAB_THICK_M, type DeckRun, type DeckStation } from '../src/world/bridge-mesher';
import { DeckClearance } from '../src/world/deck-clearance';
import { buildCableStayedBridge } from '../src/world/cable-stayed-bridge';
import { bridgeAxis, RUSSKY, russkyDeckFloor } from '../src/world/cable-stayed-sites';
import { enuToLatLon, latLonToEnu } from '../src/world/geodesy';

const GROUND = 100;
const EARTH = 12345;

/** a straight run west to east, 90 m, stations every 10 m; left of the direction is north (-z) */
function run(y: number, bridge: boolean, blocked: (x: number, z: number) => boolean = () => false): DeckRun {
  const stations: DeckStation[] = [];
  for (let x = 0; x <= 90; x += 10) stations.push({ d: x, x, z: 0, y, ground: GROUND, groundL: GROUND, groundR: GROUND, nx: 0, nz: -1, half: 5 });
  return { stations, bridge, earth: EARTH, blocked };
}

function points(m: { vertices: Float32Array; ramps: Uint32Array }) {
  const out: { x: number; y: number; z: number; ramp: number }[] = [];
  for (let i = 0; i < m.ramps.length; i++) out.push({ x: m.vertices[i * 6], y: m.vertices[i * 6 + 1], z: m.vertices[i * 6 + 2], ramp: m.ramps[i] });
  return out;
}
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

describe('bridge bodies and embankments', () => {
  it('tests poles and arms against solid slabs, including the filled gap and a cut end', () => {
    const index = new DeckClearance();
    const a = { ...run(106, true), layer: 1, overhang: [3, 0] as [number, number] };
    const b = { ...run(106, true), layer: 1, stations: a.stations.map((s) => ({ ...s, z: s.z + 13 })) };
    buildDecks([a, b], (p, q, r, owner) => index.add(p, q, r, owner));
    expect(index.blocks([20, 100, 6.5], [20, 108, 6.5], 0.1, 100, {})).toBe(true);
    expect(index.blocks([20, 100, 6.5], [20, 104, 6.5], 0.1, 100, {})).toBe(false);
    expect(index.blocks([20, 106, 5], [20, 113, 5], 0.1, 106, {})).toBe(false);
    expect(index.blocks([20, 105.4, -7], [20, 105.9, -4], 0.1, 100, {})).toBe(true);
    expect(index.blocks([-2, 100, 3], [-2, 108, 3], 0.1, 100, {})).toBe(true);
    expect(index.blocks([-5, 100, 3], [-5, 108, 3], 0.1, 100, {})).toBe(false);
  });

  it('a bridge run has slab sides, a parapet and piers', () => {
    const m = buildDecks([run(106, true)]);
    const p = points(m);
    expect(m.vertices.length).toBe(m.ramps.length * 6);
    expect(p.some((v) => near(v.y, 106 - SLAB_THICK_M))).toBe(true);
    expect(p.some((v) => near(v.y, 106 + PARAPET_M))).toBe(true);
    expect(p.every((v) => (v.ramp & ~ELEVATED_SURFACE_FLAG) === RAMP.CONCRETE)).toBe(true);
    const deck = p.filter((v) => v.ramp & ELEVATED_SURFACE_FLAG);
    const piers = p.filter((v) => !(v.ramp & ELEVATED_SURFACE_FLAG));
    expect(Math.min(...deck.map((v) => v.y))).toBe(106 - SLAB_THICK_M);
    expect(Math.max(...piers.map((v) => v.y))).toBe(106 - SLAB_THICK_M);
    expect(deck.some((v) => near(v.y, 106 + PARAPET_M))).toBe(true);
    // the slab is as wide as the deck
    expect(Math.max(...p.map((v) => Math.abs(v.z)))).toBeCloseTo(5, 2);
    // piers reach under the ground, one every 30 m of the way
    const feet = new Set(p.filter((v) => v.y < GROUND).map((v) => Math.round(v.x / 10) * 10));
    expect([...feet].sort((a, b) => a - b)).toEqual([0, 30, 60, 90]);
    for (const v of m.vertices) expect(Number.isFinite(v)).toBe(true);
  });

  it('continues the concrete panel texture from the slab up the parapet', () => {
    const mesh = buildDecks([run(106, true)]);
    const levels = new Set<number>();
    points(mesh).forEach(({ x, y, z }, i) => {
      if (z !== 5 || mesh.vertices[6 * i + 5] !== 1) return;
      expect(mesh.attrs![5 * i + 4]).toBe(-BARRIER_TEXTURE.CONCRETE);
      expect(mesh.attrs![5 * i]).toBeCloseTo(x);
      expect(mesh.attrs![5 * i + 1]).toBeCloseTo(y);
      levels.add(Math.round(y * 10));
    });
    expect(levels).toEqual(new Set([1050, 1060, 1069]));
  });

  it.each(['footway', 'pedestrian', 'steps'])('fits open metal railings to both edges of a %s deck', highway => {
    const deck = run(106, true);
    deck.owner = { highway, bridge: 'yes', surface: 'concrete' };
    deck.stations = deck.stations.slice(1, 3);
    const mesh = buildDecks([deck]), attrs = mesh.attrs!, p = points(mesh);
    const steel = (colourOf(GROUND_SURFACE_RGB.metal) | ELEVATED_SURFACE_FLAG) >>> 0;
    expect(p.filter(v => v.y > 106).every(v => v.ramp === steel)).toBe(true);
    for (const side of [-1, 1]) {
      const panel = p.flatMap((v, i) => v.z * side > 0 && attrs[i * 5 + 3] < 0 ? [i] : []);
      expect(panel).toHaveLength(6);
      for (const i of panel) {
        const [u, v, span, height, pattern] = attrs.subarray(i * 5, i * 5 + 5);
        expect([u, span, pattern]).toEqual([p[i].x - 10, 10, 0]);
        expect(v).toBeCloseTo(p[i].y - 106);
        expect(height).toBeCloseTo(-PARAPET_M);
      }
    }
  });

  it('uses one cutout panel on each open timber edge', () => {
    const deck = { ...run(106, true), owner: { surface: 'wood' } };
    deck.stations = deck.stations.slice(0, 2);
    const mesh = buildDecks([deck]), p = points(mesh);
    const wood = (colourOf(GROUND_SURFACE_RGB.wood) | ELEVATED_SURFACE_FLAG) >>> 0;
    const attrs = mesh.attrs!;
    expect(attrs.length).toBe(p.length * 5);
    expect(p.some((v) => v.y > 106 && v.ramp !== wood)).toBe(false);
    for (const side of [-1, 1]) {
      const uv = p.flatMap((v, i) => Math.sign(v.z) === side && attrs[i * 5 + 4] === TIMBER_RAILING.SURFACE
        ? [[attrs[i * 5], Math.round(attrs[i * 5 + 1] * 10)]] : []);
      expect(uv).toHaveLength(6);
      for (const [i, v] of p.entries()) {
        if (attrs[i * 5 + 4] !== TIMBER_RAILING.SURFACE) continue;
        expect(attrs[i * 5]).toBeCloseTo(v.x);
        expect(attrs[i * 5 + 1]).toBeCloseTo(v.y - 106);
      }
    }
    const adjacent = { ...deck, stations: deck.stations.map((s) => ({ ...s, z: s.z + 11 })) };
    const openEdges = points(buildDecks([deck, adjacent])).filter((v) => v.ramp === wood && v.y > 106);
    expect(openEdges.some((v) => v.z < 0)).toBe(true);
    expect(openEdges.some((v) => v.z > 15)).toBe(true);
    expect(openEdges.every((v) => v.z < 0 || v.z > 15)).toBe(true);
    expect(Math.min(...p.filter((v) => v.ramp === wood).map((v) => v.y))).toBeCloseTo(105.92, 4);
    const pier = p.filter((v) => near(v.y, GROUND - 1) && Math.abs(v.x - 6) < 0.1 && v.z > 4.7);
    expect(pier.length).toBeGreaterThan(0);
    expect(pier.every((v) => v.ramp === colourOf(GROUND_SURFACE_RGB.wood))).toBe(true);
    expect(Math.max(...pier.map((v) => v.x)) - Math.min(...pier.map((v) => v.x))).toBeCloseTo(0.16);
    expect(Math.max(...pier.map((v) => v.z)) - Math.min(...pier.map((v) => v.z))).toBeCloseTo(0.16);
  });

  it('braces high timber supports six metres apart and leaves the crossing below open', () => {
    const timber = (y: number, blocked?: DeckRun['blocked']) => ({ ...run(y, true, blocked), owner: { surface: 'wood' } });
    const high = buildDecks([timber(106)]);
    const bases = points(high).filter((v) => near(v.y, GROUND - 1));
    expect([...new Set(bases.map((v) => Math.round(v.x)))].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 16 }, (_, i) => i * 6),
    );
    const braces = (mesh: ReturnType<typeof buildDecks>) => points(mesh).filter((v, i) =>
      v.ramp === colourOf(GROUND_SURFACE_RGB.wood) && Math.abs(mesh.vertices[i * 6 + 4]) > 0.1 && Math.abs(mesh.vertices[i * 6 + 4]) < 0.999);
    expect(braces(high).some((v) => v.x < 6.1 && v.y > GROUND + 0.3 && v.y < GROUND + 1)).toBe(true);
    expect(braces(buildDecks([timber(102)]))).toEqual([]);
    const crossing = buildDecks([timber(106, (x) => Math.abs(x - 3) < 0.8)]);
    expect(braces(crossing).every((v) => v.x > 5.9)).toBe(true);
  });

  it('shares one concrete support where concrete and timber spans meet', () => {
    const concrete = run(106, true);
    concrete.stations = concrete.stations.slice(0, 2);
    concrete.owner = { bridge: 'yes' };
    const timber = { ...run(106, true), owner: { bridge: 'yes', surface: 'wood' } };
    timber.stations = timber.stations.slice(0, 2).map((s) => ({ ...s, x: s.x + 10 }));
    concrete.blocked = (_x, _z, joined) => !joined?.has(timber.owner);
    const underJoint = (runs: DeckRun[]) => points(buildDecks(runs)).filter((v) => near(v.y, GROUND - 1) && Math.abs(v.x - 10) <= 0.51);
    const foot = underJoint([concrete, timber]);
    expect(new Set(foot.map(p => [p.x, p.z].join())).size).toBe(4);
    const seats = points(buildDecks([concrete, timber])).filter(v => v.ramp === RAMP.CONCRETE);
    expect(Math.max(...seats.filter(p => near(p.x, 9.5)).map(p => p.y))).toBeCloseTo(105);
    expect(Math.max(...seats.filter(p => near(p.x, 10.5)).map(p => p.y))).toBeCloseTo(105.92);
    expect(foot.every((v) => v.ramp === RAMP.CONCRETE)).toBe(true);
    expect(Math.max(...foot.map((v) => v.x)) - Math.min(...foot.map((v) => v.x))).toBeCloseTo(1);
    const upper = { ...timber, stations: timber.stations.map((s) => ({ ...s, y: 110 })) };
    expect(underJoint([concrete, upper]).every((v) => v.ramp === colourOf(GROUND_SURFACE_RGB.wood))).toBe(true);
  });
  it.each(['way', 'outline'])('keeps footings out of water when the %s is tagged cable-stayed', (source) => {
    const tag = { 'bridge:structure': 'cable-stayed' };
    const deck = { ...run(106, true), owner: source === 'way' ? tag : {} };
    const areas = source === 'outline' ? [{ tags: { ...tag, man_made: 'bridge' }, rings: [[[-1, -5], [91, -5], [91, 5], [-1, 5]] as [number, number][]] }] : [];
    buildCableStayedBridge([deck], areas, (x, z) => [x, z], () => GROUND, (x, z) => x > 29 && (x < 50 || (x < 61 && z > 1)));
    const feet = points(buildDecks([deck])).filter((v) => v.y < GROUND);
    expect(new Set(feet.map((v) => Math.round(v.x / 30) * 30))).toEqual(new Set([0, 90]));
  });

  it('fits two pairs of pylons and their stays to the divided Golden Bridge deck from legacy tiles', () => {
    const origin = { lat: 43.10935, lon: 131.89635 };
    const enu = (lon: number, lat: number): [number, number] => {
      const [x, n] = latLonToEnu(origin, lat, lon, 0);
      return [x, -n];
    };
    const y = 66;
    const decks = [-7, 7].map((x): DeckRun => ({
      bridge: true, level: true, earth: EARTH, owner: { highway: 'primary', name: 'Золотой мост' },
      stations: [700, 350, 0, -350, -700].map((z) => ({ x, z, d: 700 - z, y, ground: 2, groundL: 2, groundR: 2, nx: -1, nz: 0, half: 7 })),
    }));
    const water = (_x: number, z: number) => z > -300 && z < 360;
    const mesh = buildCableStayedBridge(decks, [], enu, () => 2, water);
    expect(mesh).toBeDefined();
    const vertices = points(mesh!);
    const feet = vertices.filter((p) => p.y < 2);
    expect(new Set(feet.map((p) => `${Math.sign(p.x)},${Math.sign(p.z)}`)).size).toBe(4);
    expect(feet.every((p) => !water(p.x, p.z))).toBe(true);
    expect(Math.max(...vertices.map((p) => p.y))).toBeCloseTo(224.3, 3);
    expect(vertices.some((p) => Math.abs(p.z) < 20 && p.y > y && p.y < y + 1)).toBe(true);
    expect(decks.every((r) => r.blocked?.(0, 0) && !r.blocked?.(0, 600))).toBe(true);
    const beacons = mesh!.beacons;
    expect(beacons.filter((_, i) => i % 4 === 3)).toEqual(new Float32Array(64).fill(LIGHT.RED));
    expect(new Set(beacons.filter((_, i) => i % 4 === 1).map(Math.round)).size).toBe(4);
  });

  it('keeps the Russky Bridge span clear and fits stays across tile cuts in legacy tiles', () => {
    const [lon, lat] = RUSSKY.island, origin = { lon, lat };
    const project = (lon: number, lat: number): [number, number] => {
      const [x, n] = latLonToEnu(origin, lat, lon, 0);
      return [x, -n];
    };
    const axis = bridgeAxis(RUSSKY.island, RUSSKY.mainland, project);
    const { length, at, dx, dz } = axis;
    const deck = (distances: number[]): DeckRun => ({
      bridge: true, level: true, earth: EARTH, owner: { highway: 'trunk', name: RUSSKY.name },
      stations: distances.map((d) => {
        const [x, , z] = at(d, 0, 0);
        const { lon, lat } = enuToLatLon(origin, x, -z, 0);
        return { d: d + 350, x, z, y: russkyDeckFloor(lon, lat), ground: 0, groundL: 0, groundR: 0, nx: -dz, nz: dx, half: 12 };
      }),
    });
    const main = deck([-90, 0, length / 2, length, length + 350]);
    const islandApproach = deck([-350, -70]);
    const mainTile = (x: number, z: number) => axis.along([x, z]) >= -80;
    const build = (run: DeckRun, ownsStation?: typeof mainTile) => buildCableStayedBridge([run], [], project, () => 0, () => true, ownsStation)!;
    const mesh = build(main, mainTile), approachMesh = build(islandApproach, (x, z) => !mainTile(x, z));
    const whole = build(deck([-350, 0, length / 2, length, length + 350]));
    expect(mesh.ramps.length + approachMesh.ramps.length).toBe(whole.ramps.length);
    expect(mesh.beacons.filter((_, i) => i % 4 === 3)).toEqual(new Float32Array(24).fill(LIGHT.RED));
    expect(approachMesh.beacons.length).toBe(0);
    expect(Math.max(...points(mesh).map((p) => p.y))).toBeCloseTo(RUSSKY.towerTop, 3);
    expect(points(approachMesh).some((p) => p.y > 300)).toBe(true);
    expect(main.blocked?.(main.stations[2].x, main.stations[2].z)).toBe(true);
    expect(islandApproach.blocked?.(islandApproach.stations[0].x, islandApproach.stations[0].z)).toBe(false);
    const midspan = at(length / 2, 0, 0);
    const soffit = points(buildDecks([main])).filter((p) => Math.hypot(p.x - midspan[0], p.z - midspan[2]) < 13);
    expect(Math.min(...soffit.map((p) => p.y))).toBeCloseTo(RUSSKY.navigationClearance, 3);
  });

  it('closes the parapets at the slab\'s cut ends', () => {
    const p = points(buildDecks([run(106, true)]));
    // at each end (x 0 and 90) a face across each parapet's thickness, from the deck to its top
    for (const x of [0, 90]) {
      for (const z of [-5, 5]) {
        const cap = p.filter((v) => near(v.x, x) && Math.abs(v.z) >= 4.69 && Math.sign(v.z) === Math.sign(z));
        expect(cap.some((v) => near(v.y, 106 + PARAPET_M) && near(Math.abs(v.z), 4.7))).toBe(true);
        expect(cap.some((v) => near(v.y, 106) && near(Math.abs(v.z), 4.7))).toBe(true);
      }
    }
  });

  it('a solid deck (a footbridge\'s ramp): walls straight down into the ground under its edges, no slab underside, no piers', () => {
    const p = points(buildDecks([{ ...run(106, true), solid: true }]));
    // no wider than the deck; nothing at the slab's underside; its walls and cut ends under the ground
    expect(Math.max(...p.map((v) => Math.abs(v.z)))).toBeCloseTo(5, 2);
    expect(p.filter((v) => near(v.y, 106 - SLAB_THICK_M))).toEqual([]);
    const feet = p.filter((v) => v.y < GROUND);
    expect(feet.every((v) => near(v.y, GROUND - 1) && (near(Math.abs(v.z), 5) || near(v.z, 0)))).toBe(true);
    expect(new Set(feet.map((v) => v.x)).size).toBe(10);
    // the walls' feet follow the ground under each edge
    const low = points(buildDecks([{ ...run(106, true), solid: true, groundAt: (_x, z) => (z > 0 ? GROUND - 2 : GROUND) }]));
    expect(Math.min(...low.filter((v) => v.z > 0).map((v) => v.y))).toBeCloseTo(GROUND - 3, 2);
    expect(Math.min(...low.filter((v) => v.z < 0).map((v) => v.y))).toBeCloseTo(GROUND - 1, 2);
  });

  it('no parapet where another bridge deck lies beside the edge: a viaduct\'s tracks side by side, its crossovers', () => {
    const shift = (r: DeckRun, dz: number): DeckRun => ({ ...r, stations: r.stations.map((s) => ({ ...s, z: s.z + dz })) });
    const tops = (m: { vertices: Float32Array; ramps: Uint32Array }) => points(m).filter((v) => near(v.y, 106 + PARAPET_M));
    // tracks 9 m apart (5 m half widths): the parapets only on the viaduct's outer edges, z −5 and 14
    const pair = tops(buildDecks([run(106, true), shift(run(106, true), 9)]));
    expect(new Set(pair.map((v) => Math.round(v.z * 10) / 10))).toEqual(new Set([-5, -4.7, 13.7, 14]));
    // a deck crossing over them at its own height higher up keeps its parapets
    expect(tops(buildDecks([run(106, true), shift(run(106, true), 9)])).length).toBe(pair.length);
    const over = points(buildDecks([run(106, true), { ...shift(run(106, true), 4), stations: shift(run(106, true), 4).stations.map((s) => ({ ...s, y: 116 })) }]));
    expect(over.filter((v) => near(v.y, 116 + PARAPET_M)).length).toBeGreaterThan(0);
    expect(over.filter((v) => near(v.y, 106 + PARAPET_M)).length).toBeGreaterThan(0);
  });

  it('the gap to a deck of its layer beside it decked over, under the ribbons; none to one of another layer', () => {
    const shift = (r: DeckRun, dz: number): DeckRun => ({ ...r, stations: r.stations.map((s) => ({ ...s, z: s.z + dz })) });
    // a carriageway and a pavement 3 m apart (5 m half widths: z -5..5 and 8..18)
    const gap = (m: { vertices: Float32Array; ramps: Uint32Array }) => points(m).filter((v) => v.z > 5 - 1e-3 && v.z < 8 + 1e-3 && near(v.y, 106 - 0.03));
    const filled = gap(buildDecks([{ ...run(106, true), layer: 2 }, { ...shift(run(106, true), 13), layer: 2 }]));
    // edge to edge all along: its corners on both edges, from one end to the other
    expect(filled.length).toBeGreaterThan(0);
    expect(new Set(filled.map((v) => Math.round(v.z * 100) / 100))).toEqual(new Set([5, 8]));
    expect(Math.min(...filled.map((v) => v.x))).toBeCloseTo(0, 3);
    expect(Math.max(...filled.map((v) => v.x))).toBeCloseTo(90, 3);
    // a deck of another layer beside it: no deck over the gap, a parapet on each edge of it
    const apart = buildDecks([{ ...run(106, true), layer: 1 }, { ...shift(run(106, true), 13), layer: 2 }]);
    expect(gap(apart).length).toBe(0);
    // the decked gap's underside at the slab's: more of the gap's edges down there than the slabs' own
    const under = (m: { vertices: Float32Array; ramps: Uint32Array }) => points(m).filter((v) => v.z > 5 - 1e-3 && v.z < 8 + 1e-3 && near(v.y, 106 - SLAB_THICK_M)).length;
    expect(under(buildDecks([{ ...run(106, true), layer: 2 }, { ...shift(run(106, true), 13), layer: 2 }]))).toBeGreaterThan(under(apart));
    expect(points(apart).filter((v) => near(v.y, 106 + PARAPET_M) && (near(v.z, 5) || near(v.z, 8))).length).toBeGreaterThan(0);
    // one further out than SHARED_DECK.GAP_M: none either
    expect(gap(buildDecks([{ ...run(106, true), layer: 2 }, { ...shift(run(106, true), 10 + SHARED_DECK.GAP_M + 1), layer: 2 }])).length).toBe(0);
  });

  it('closes the slab at deck height between the parapets without a recessed duplicate surface', () => {
    const mesh = buildDecks([run(106, true, () => true)]);
    const p = points(mesh);
    const top = p.filter((v, i) => near(v.y, 106) && mesh.vertices[i * 6 + 4] > 0.99);
    expect(top.length).toBeGreaterThan(0);
    expect(Math.max(...top.map((v) => Math.abs(v.z)))).toBeCloseTo(5 - PARAPET_THICK_M, 2);
    expect(p.some(v => near(v.y, 106 - 0.03))).toBe(false);
  });

  it('spans a wider verge only between runs of the same shared deck', () => {
    const group = {}, road = { ...run(106, true), group, layer: 2 };
    const side = { ...run(106, true), layer: 1 };
    side.stations = side.stations.map((s) => ({ ...s, z: 15.5 }));
    const hasSlabOverVerge = (r: DeckRun): boolean => points(buildDecks([road, r])).some((v) => near(v.z, 10.5) && near(v.y, 106 - 0.03));
    expect(hasSlabOverVerge(side)).toBe(false);
    expect(hasSlabOverVerge({ ...side, group })).toBe(true);
  });

  it('deckJoint: two decks at a right angle meet in a mitre, each corner shared; straight on or alone, square', () => {
    // one leg east, one south (z grows south), both 2 m half wide
    const [e, s] = deckJoint([10, 20], [{ dir: [1, 0], half: 2 }, { dir: [0, 1], half: 2 }]);
    // east leg: its left is north; the corner outside the bend (north-west) and inside it (south-east)
    expect(e.l).toEqual([8, 18]);
    expect(e.r).toEqual([12, 22]);
    // the south leg's left is east: the same two corners, the other way round
    expect(s.l).toEqual(e.r);
    expect(s.r).toEqual(e.l);
    // the parapets' inner edges: the same mitre, a parapet's thickness in
    const [ei] = deckJoint([10, 20], [{ dir: [1, 0], half: 2 }, { dir: [0, 1], half: 2 }], PARAPET_THICK_M);
    expect(ei.l[0]).toBeCloseTo(8 + PARAPET_THICK_M, 9);
    expect(ei.l[1]).toBeCloseTo(18 + PARAPET_THICK_M, 9);
    // straight on, and a leg alone: square
    const [narrow, wide] = deckJoint([0, 0], [{ dir: [1, 0], half: 2 }, { dir: [-1, 0], half: 3 }]);
    expect(narrow).toEqual({ l: [0, -2.5], r: [0, 2.5] });
    expect(wide).toEqual({ l: narrow.r, r: narrow.l });
    expect(deckJoint([0, 0], [{ dir: [1, 0], half: 2 }])[0]).toEqual({ l: [0, -2], r: [0, 2] });
  });

  it('keeps a shallow joint with narrow stairs wide enough for an opening between the parapets', () => {
    const angle = Math.PI / 60;
    const legs = [{ dir: [1, 0] as [number, number], half: 1 }, { dir: [-Math.cos(angle), Math.sin(angle)] as [number, number], half: 0.25 }];
    const [deck, stairs] = deckJoint([0, 0], legs);
    expect(deck.l).toEqual(stairs.r);
    expect(deck.r).toEqual(stairs.l);
    for (const [x, z] of [deck.l, deck.r]) {
      expect(Math.abs(x)).toBeLessThan(0.1);
      expect(Math.abs(z)).toBeGreaterThan(0.5);
    }
    const [inside] = deckJoint([0, 0], [legs[1]], PARAPET_THICK_M);
    expect(Math.hypot(...inside.l)).toBeCloseTo(0.15);
  });

  it('deckJoint: three decks: each corner the two neighbours\'; a sharp turn\'s mitre cut short', () => {
    // a T: west and east legs straight through, one north
    const legs = [{ dir: [-1, 0] as [number, number], half: 2 }, { dir: [1, 0] as [number, number], half: 2 }, { dir: [0, -1] as [number, number], half: 1 }];
    const [w, e, n] = deckJoint([0, 0], legs);
    // south of the through way: straight, square
    expect(w.l).toEqual([0, 2]);
    expect(e.r).toEqual([0, 2]);
    // north: each through leg's corner with the branch
    expect(w.r).toEqual([-1, -2]);
    expect(n.l).toEqual(w.r);
    expect(e.l).toEqual([1, -2]);
    expect(n.r).toEqual(e.l);
    // a hairpin (10° between the legs): no further from the node than MITRE_LIMIT half widths
    const a = (10 * Math.PI) / 180;
    const [h] = deckJoint([0, 0], [{ dir: [1, 0], half: 2 }, { dir: [Math.cos(a), Math.sin(a)], half: 2 }]);
    expect(Math.hypot(...h.l)).toBeCloseTo(MITRE_LIMIT * 2, 6);
    expect(Math.hypot(...h.r)).toBeLessThanOrEqual(MITRE_LIMIT * 2 + 1e-9);
  });

  it('a deck with prescribed corners closes even if its neighbour is missing', () => {
    // a ramp west to east whose start meets another deck at 45°: its edges there skewed
    const r: DeckRun = { ...run(106, true), solid: true, joined: [true, false] };
    r.stations[0] = { ...r.stations[0], l: [-5, -5], r: [5, 5], li: [-4.7, -4.7], ri: [4.7, 4.7] };
    const p = points(buildDecks([r]));
    // the wall and the parapet from the given corners, top to foot
    for (const [x, z] of [[-5, -5], [5, 5]]) {
      const at = p.filter((v) => near(v.x, x) && near(v.z, z));
      expect(at.some((v) => near(v.y, 106 + PARAPET_M))).toBe(true);
      expect(at.some((v) => near(v.y, GROUND - 1))).toBe(true);
    }
    expect(p.some((v) => near(v.x, -4.7) && near(v.z, -4.7) && near(v.y, 106 + PARAPET_M))).toBe(true);
    // The deck and bottom both reach the centre of the section.
    const node = p.filter((v) => near(v.x, 0) && near(v.z, 0));
    expect(node.some((v) => near(v.y, 106))).toBe(true);
    expect(node.some((v) => near(v.y, GROUND - 1))).toBe(true);
    expect(p.some(v => near(v.x, -4.7) && near(v.z, -4.7) && near(v.y, 106))).toBe(true);
    // the far end, not joined: cut square, its parapets closed
    expect(p.some((v) => near(v.x, 90) && near(Math.abs(v.z), 4.7) && near(v.y, 106))).toBe(true);
  });

  it('no pier where blocked', () => {
    const p = points(buildDecks([run(106, true, (x) => Math.abs(x - 30) < 10)]));
    expect(p.filter((v) => v.y < 104 && Math.abs(v.x - 30) < 10)).toEqual([]);
    expect(p.some((v) => v.y < GROUND && Math.abs(v.x - 60) < 2)).toBe(true);
  });

  it('no pier whose corner is blocked', () => {
    // the pier at x = 30 is 6 m wide across the deck (z from -3 to 3): something along its northern side
    const p = points(buildDecks([run(106, true, (x, z) => Math.abs(x - 30) < 2 && z < -2)]));
    expect(p.filter((v) => v.y < 104 && Math.abs(v.x - 30) < 10)).toEqual([]);
  });

  it('insertAt puts one array into another', () => {
    expect(Array.from(insertAt(new Float32Array([1, 2, 3, 4]), new Float32Array([9, 9]), 2))).toEqual([1, 2, 9, 9, 3, 4]);
    expect(Array.from(insertAt(new Uint32Array([1, 2]), new Uint32Array([7]), 0))).toEqual([7, 1, 2]);
    expect(Array.from(insertAt(new Uint32Array([1, 2]), new Uint32Array([]), 2))).toEqual([1, 2]);
    expect(insertAt(new Uint32Array([1]), new Uint32Array([7]), 1)).toBeInstanceOf(Uint32Array);
  });

  it('no piers under a low deck', () => {
    const y = GROUND + SLAB_THICK_M + PIER_MIN_CLEAR_M - 0.5;
    expect(points(buildDecks([run(y, true)])).filter((v) => v.y < GROUND)).toEqual([]);
  });

  it('an approach run has embankment slopes down to the ground', () => {
    const all = points(buildDecks([run(104, false)]));
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((v) => v.ramp === EARTH)).toBe(true);
    // the run's cut ends reach into the ground: the slopes are what lies between them
    expect(Math.min(...all.map((v) => v.y))).toBeLessThan(GROUND);
    const p = all.filter((v) => v.x > 5 && v.x < 85);
    const far = Math.max(...p.map((v) => Math.abs(v.z)));
    // the slope runs on FOOT_M (1 m) into the ground
    expect(far).toBeCloseTo(5 + 1.5 * 5, 2);
    expect(p.filter((v) => near(Math.abs(v.z), far)).every((v) => near(v.y, GROUND - 1))).toBe(true);
    expect(Math.max(...p.map((v) => v.y))).toBeCloseTo(104, 2);
  });

  it('sloping ground: each side from its own edge height to its own ground', () => {
    const r = run(104, false);
    for (const s of r.stations) { s.groundL = 102; s.groundR = 98; }
    const p = points(buildDecks([r])).filter((v) => v.x > 5 && v.x < 85);
    // left is north (-z): the deck's edge there is 2 m over the centre's, its toe on 102
    expect(Math.max(...p.filter((v) => v.z < 0).map((v) => v.y))).toBeCloseTo(106, 2);
    expect(Math.min(...p.filter((v) => v.z < -5.5).map((v) => v.y))).toBeCloseTo(101, 2);
    expect(Math.min(...p.filter((v) => v.z > 5.5).map((v) => v.y))).toBeCloseTo(97, 2);
  });

  it('a level deck askew over a bank: its slab and parapets level across, as its ribbon, whatever the ground under each edge', () => {
    // a footbridge over a canal's mouth (Fethiye, 36.6379 N 29.1210 E): one edge over the bank (3.4 m),
    // the other over the water (0 m); its ribbon is level at the centre line's height
    const r = run(106, true);
    for (const s of r.stations) { s.groundL = 103.4; s.groundR = 100; }
    r.level = true;
    const p = points(buildDecks([r]));
    for (const side of [-1, 1]) {
      // the parapet's top and the slab's underside at the same height on both edges
      const edge = p.filter((v) => near(Math.abs(v.z), 5) && Math.sign(v.z) === side);
      expect(Math.max(...edge.map((v) => v.y))).toBeCloseTo(106 + PARAPET_M, 2);
      expect(Math.min(...edge.filter((v) => v.y > GROUND + 1).map((v) => v.y))).toBeCloseTo(106 - SLAB_THICK_M, 2);
    }
    // not level, each edge follows its own ground (an embankment's road on a cross slope)
    r.level = false;
    const q = points(buildDecks([r])).filter((v) => near(Math.abs(v.z), 5));
    expect(Math.max(...q.filter((v) => v.z < 0).map((v) => v.y))).toBeCloseTo(106 + 3.4 + PARAPET_M, 2);
  });

  it('an embankment of its own slope: steeper, or walls straight down', () => {
    const ramp = points(buildDecks([{ ...run(106, false), slope: 0.5 }]));
    expect(Math.max(...ramp.map((v) => Math.abs(v.z)))).toBeCloseTo(5 + 0.5 * 7, 2);
    const walls = points(buildDecks([{ ...run(106, false), slope: 0 }]));
    // no wider than the deck, and its walls reach under the ground
    expect(Math.max(...walls.map((v) => Math.abs(v.z)))).toBeCloseTo(5, 2);
    expect(Math.min(...walls.map((v) => v.y))).toBeLessThan(GROUND);
  });

  it('a switchback: every slope within its reach of the deck, none crossing over it', () => {
    // up north 20 m, back south-east 15 m, on east: two hairpins (the stations' own normals point anywhere there)
    const pts: [number, number][] = [[0, 0], [0, -10], [0, -20], [3, -6], [6, 8], [16, 8]];
    const stations: DeckStation[] = pts.map(([x, z], i) => ({ d: i * 10, x, z, y: 104, ground: GROUND, groundL: GROUND, groundR: GROUND, nx: 0, nz: -1, half: 1.5 }));
    const p = points(buildDecks([{ stations, bridge: false, earth: EARTH, slope: 0.5 }]));
    const reach = 1.5 + 0.5 * 5 + 1e-6;
    const dist = (x: number, z: number) => Math.min(...pts.slice(1).map(([bx, bz], i) => {
      const [ax, az] = pts[i], dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      return Math.hypot(x - ax - dx * t, z - az - dz * t);
    }));
    expect(p.length).toBeGreaterThan(0);
    expect(p.filter((v) => dist(v.x, v.z) > reach)).toEqual([]);
    // nothing over the deck
    expect(Math.max(...p.map((v) => v.y))).toBeCloseTo(104, 2);
  });

  it('the slope meets the ground where it lies (groundAt), not the ground under the deck edge', () => {
    // the ground falls away from the deck: 2 m lower 3 m out
    const r = { ...run(104, false), slope: 0.5, groundAt: (_x: number, z: number) => (Math.abs(z) > 5.5 ? GROUND - 2 : GROUND) };
    const p = points(buildDecks([r])).filter((v) => v.x > 5 && v.x < 85);
    expect(Math.min(...p.map((v) => v.y))).toBeCloseTo(GROUND - 3, 2);
  });

  it('empty and degenerate input', () => {
    expect(buildDecks([]).ramps.length).toBe(0);
    const one = run(106, true);
    one.stations.length = 1;
    expect(buildDecks([one]).ramps.length).toBe(0);
  });
});
