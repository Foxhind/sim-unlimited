/**
 * A footbridge and the paths that climb to it: structures of one kind (decks on walls, the ground
 * under them left as it was), met in mitres; the rest of a long pavement a way on the ground
 */
import { describe, expect, it } from 'vitest';
import { TIMBER_DECK_UV, TIMBER_RAILING } from '../src/engine/palette';
import { deckJoint, METAL_HANDRAIL_WIDTH_M, PARAPET_M, PARAPET_THICK_M } from '../src/world/bridge-mesher';
import { latLonToEnu, tileCenter } from '../src/world/geodesy';
import { buildOsmMesh, classifyLine } from '../src/world/osm-mesher';
import type { LonLat } from '../src/world/osm-types';
import { buildRoadNet } from '../src/world/road-net';
import { bridgeDecks, DECK_CLEAR_M } from '../src/world/road-pull';
import { roadSurfaceOf } from '../src/world/surface-tin';
import { areaOf, data, demOf, GRID, M, osmMeshOf, rail, road, TILE } from './roads-helpers';

const flat = () => 100;
const c = tileCenter(TILE);
const enu = ([lon, lat]: LonLat): [number, number] => {
  const [e, n] = latLonToEnu(c, lat, lon, 0);
  return [e, -n];
};

/**
 * A footbridge (layer 1) west to east over a street, a pavement from its west end 4 cells (some
 * 110 m) south, a second pavement on from there, and one far from any bridge
 */
function fixture() {
  const street = road({ highway: 'tertiary' }, [[30, 10], [30, 50]]);
  const bridge = road({ highway: 'footway', bridge: 'yes', layer: '1' }, [[29.5, 30], [30.5, 30]]);
  const ramp = road({ highway: 'footway' }, [[29.5, 30], [29.5, 34]]);
  const on = road({ highway: 'footway' }, [[29.5, 34], [29.5, 40]]);
  const steps = road({ highway: 'steps' }, [[30.5, 30], [30.5, 30.5]]);
  const far = road({ highway: 'footway' }, [[10, 10], [14, 10]]);
  return { street, bridge, ramp, on, steps, far, d: data([street, bridge, ramp, on, steps, far]) };
}

describe('a footbridge and its approaches', () => {
  it.each([false, true])('brings a rising timber deck down to the path fork without a step (reversed: %s)', reversed => {
    // A short link branches off a promenade beside the bridge, as at the
    // circular boardwalk in Fethiye. Keep the rise distributed over the span.
    const at = (x: number, y: number): [number, number] => [32 + x * M, 50 + y * M];
    const trail = road({ highway: 'footway' }, [at(-10, 0), at(0, 0), at(65, 0)]);
    const link = road({ highway: 'footway', material: 'wood' }, [at(0, 0), at(3, 0.45)]);
    const span = road({ highway: 'footway', bridge: 'yes', material: 'wood' }, [at(3, 0.45), at(6, 0.9), at(55, 8.25)]);
    if (reversed) span.points.reverse();
    const street = road({ highway: 'residential' }, [at(49, -10), at(49, 20)]);
    const d = data([trail, link, span, street]), net = buildRoadNet(d.lines);
    const roads = roadSurfaceOf(TILE, d, net, demOf(net, flat));
    const approach = net.ways[1], first = net.ways[2].first, last = first + net.ways[2].count - 1;
    const landing = reversed ? last : first;
    expect(roads.z[landing]).toBeCloseTo(roads.z[approach.first + approach.count - 1], 5);
    expect(roads.z[landing]).toBeLessThan(100.3);
    expect(roads.z[reversed ? first : last]).toBeGreaterThan(105);
    for (let i = first; i < last; i++) {
      expect(Math.abs(roads.z[i + 1] - roads.z[i])).toBeLessThan(0.2 * (net.samples[i + 1].d - net.samples[i].d));
    }
    const decks = bridgeDecks(TILE, GRID, roads, enu);
    expect(decks.get(link)).toEqual([]);
    const runs = decks.get(span)!;
    expect(runs).toHaveLength(1);
    expect(runs[0][0]).toBe(0);
    expect(runs[0][1]).toBeCloseTo(net.samples[last].d, 1);
  });

  it('passes along-deck plank coordinates and railing cutouts to the tile meshes', () => {
    const { d, bridge } = fixture();
    bridge.tags.surface = 'wood';
    const { opts, cover } = osmMeshOf(d, flat);
    const mesh = buildOsmMesh({ ...opts, cover });
    const start = enu(bridge.points[0]);
    let vertices = 0;
    for (let i = 0; i < mesh.roads.vertexCount; i++) {
      if (mesh.roadAttrs[i * 5 + 4] !== TIMBER_DECK_UV) continue;
      // The board coordinate is measured on the centre line, including at a mitred end.
      if (Math.abs(mesh.roads.vertices[i * 6 + 2] - start[1]) > 0.01) continue;
      vertices++;
      expect(mesh.roadAttrs[i * 5]).toBeCloseTo(mesh.roads.vertices[i * 6] - start[0], 2);
    }
    expect(vertices).toBeGreaterThan(0);
    expect(mesh.bridges.attrs?.some((v, i) => i % 5 === 4 && v === TIMBER_RAILING.SURFACE)).toBe(true);
  });

  it('keeps a side link at an interior deck node above the terrain', () => {
    const bridge = road({ highway: 'footway', bridge: 'yes', layer: '1' }, [[30, 31], [31, 31], [32, 31]]);
    const link = road({ highway: 'footway', layer: '1' }, [[31, 31], [31, 31 + 4 * M]]);
    const track = rail([[30.5, 28], [30.5, 34]]);
    const { opts } = osmMeshOf(data([track, bridge, link]), flat);
    const roads = opts.roads!;
    const joint = bridge.points[1];
    expect(roads.net.ways.find((w) => w.line === link)?.approach).toBe(true);
    expect(bridgeDecks(TILE, GRID, roads, enu).get(link)?.[0][0]).toBe(0);
    expect(opts.sampleHeight(...joint)).toBeCloseTo(100, 2);
  });

  it('meshes a short set of steps mapped from the ground up to the deck', () => {
    const at = (x: number, y: number): [number, number] => [44 + x * M, 48 + y * M];
    const bridge = road({ highway: 'footway', bridge: 'yes', layer: '1' }, [at(0, 0), at(0, 17)]);
    const steps = road({ highway: 'steps' }, [at(0, 26), at(0, 17)]);
    const path = road({ highway: 'footway' }, [at(0, 26), at(0, 32)]);
    const track = rail([at(-30, 12), at(30, 12)]);
    const { opts, cover } = osmMeshOf(data([track, bridge, steps, path]), flat);
    const roads = opts.roads!, stairway = roads.net.ways.find((w) => w.line === steps)!;
    expect(stairway.count).toBe(2);
    expect(roads.lift![stairway.first]).toBe(0);
    expect(bridgeDecks(TILE, GRID, roads, enu).get(steps)![0][1]).toBeLessThan(roads.net.samples[stairway.first + 1].d);

    const mesh = buildOsmMesh({ ...opts, cover }).bridges;
    const [x, z] = enu(steps.points[0]);
    const landing: number[] = [];
    for (let i = 0; i < mesh.vertices.length; i += 6) {
      if (Math.hypot(mesh.vertices[i] - x, mesh.vertices[i + 2] - z) < 1.1) landing.push(mesh.vertices[i + 1]);
    }
    expect(Math.min(...landing)).toBeLessThan(100);
    expect(Math.max(...landing)).toBeCloseTo(100 + PARAPET_M, 2);
  });

  it('lands a bridge mapped as two paths on a street and on the approach at the other bank', () => {
    const at = (x: number, y: number): [number, number] => [32 + x * M, 32 + y * M];
    const street = road({ highway: 'residential' }, [at(-23, -18), at(-23, 0), at(-23, 18)]);
    const tags = { highway: 'path', bridge: 'yes', layer: '1', width: '1.5' };
    const west = road(tags, [at(-23, 0), at(-17, 5), at(-15, 0), at(0, 0)]);
    const east = road(tags, [at(0, 0), at(14, 0)]);
    const ramp = road({ highway: 'footway', width: '1.5' }, [at(14, 0), at(22, 0), at(32, 0)]);
    const sidewalk = road({ highway: 'footway' }, [at(-23, 0), at(-30, 0)]);
    const water = areaOf({ natural: 'water' }, [at(-9, -40), at(9, -40), at(9, 40), at(-9, 40)]);
    const d = data([street, west, east, ramp, sidewalk], [water]);
    const net = buildRoadNet(d.lines);
    const roads = roadSurfaceOf(TILE, d, net, demOf(net, flat));
    const firstOf = (line: typeof west) => net.ways.find((w) => w.line === line)!.first;
    const lastOf = (line: typeof west) => {
      const way = net.ways.find((w) => w.line === line)!;
      return way.first + way.count - 1;
    };

    expect(roads.z[firstOf(west)]).toBeCloseTo(roads.z[firstOf(sidewalk)], 6);
    expect(roads.z[firstOf(west)]).toBeCloseTo(100, 6);
    expect(roads.z[lastOf(west)]).toBeGreaterThanOrEqual(103.99);
    expect(roads.z[lastOf(west)]).toBeCloseTo(roads.z[firstOf(east)], 6);
    expect(roads.z[lastOf(east)]).toBeCloseTo(roads.z[firstOf(ramp)], 6);
    expect(roads.z[lastOf(ramp)]).toBeCloseTo(100, 6);
    const decks = bridgeDecks(TILE, GRID, roads, enu);
    expect(decks.get(ramp)?.[0]?.[0]).toBe(0);
    expect(decks.get(ramp)?.[0]?.[1]).toBeLessThan(net.samples[lastOf(ramp)].d);
  });

  it('the network: the urban paths within reach of a footbridge\'s end along the paths are its approaches, structures like it', () => {
    const f = fixture();
    const net = buildRoadNet(f.d.lines);
    const way = (l: unknown) => net.ways.find((w) => w.line === l)!;
    expect([way(f.bridge).bridge, way(f.bridge).approach]).toEqual([true, undefined]);
    for (const l of [f.ramp, f.steps]) expect([way(l).bridge, way(l).approach]).toEqual([true, true]);
    // the pavement on from the ramp's foot begins further than the reach from the bridge: a way like any
    for (const l of [f.on, f.far, f.street]) expect([way(l).bridge, way(l).approach]).toEqual([false, undefined]);
    // a ramp mapped in two pieces: the second an approach too
    const half = [road({ highway: 'footway' }, [[29.5, 30], [29.5, 31]]), road({ highway: 'footway' }, [[29.5, 31], [29.5, 34]])];
    const net2 = buildRoadNet([f.street, f.bridge, ...half]);
    expect(net2.ways.filter((w) => w.approach).map((w) => w.line)).toEqual(half);
  });

  it('an approach is a deck only where the bridge\'s lift holds it up: from the bridge down to DECK_CLEAR_M, not all along the pavement', () => {
    const f = fixture();
    const net = buildRoadNet(f.d.lines), roads = roadSurfaceOf(TILE, f.d, net, demOf(net, flat));
    const decks = bridgeDecks(TILE, GRID, roads, enu);
    const wi = net.ways.findIndex((w) => w.line === f.ramp), w = net.ways[wi];
    const run = decks.get(f.ramp)!;
    expect(run.length).toBe(1);
    expect(run[0][0]).toBe(0);
    // its end: where the lift falls under DECK_CLEAR_M, well before the pavement's own
    const len = net.samples[w.first + w.count - 1].d;
    // (down at PATH_GRADE, 45°, between the network's samples, 10 m apart at most)
    expect(run[0][1]).toBeGreaterThan(4);
    expect(run[0][1]).toBeLessThan(10);
    expect(len).toBeGreaterThan(100);
    const lift = roads.lift!;
    let i = w.first;
    while (net.samples[i + 1].d < run[0][1]) i++;
    const t = (run[0][1] - net.samples[i].d) / (net.samples[i + 1].d - net.samples[i].d);
    expect(lift[i] + (lift[i + 1] - lift[i]) * t).toBeCloseTo(DECK_CLEAR_M, 1);
    // without the lift (a surface made by hand): no deck of an approach at all
    expect(bridgeDecks(TILE, GRID, { net, z: roads.z, dem: roads.dem }, enu).get(f.ramp)).toEqual([]);
  });

  it('meets the ramp and bridge railings at a shared mitre above the retaining walls', () => {
    const f = fixture();
    const { opts, cover } = osmMeshOf(f.d, flat);
    const b = buildOsmMesh({ ...opts, cover }).bridges;
    const v: { x: number; y: number; z: number }[] = [];
    for (let i = 0; i < b.vertexCount; i++) v.push({ x: b.vertices[i * 6], y: b.vertices[i * 6 + 1], z: b.vertices[i * 6 + 2] });
    const node = enu(f.ramp.points[0]);
    // the ramp down from the bridge (its stretch to the next vertex of its line): its walls at its edges (1 m each side), from under the ground to the top of the railing
    const at30 = v.filter((p) => p.z - node[1] > 0.5 && p.z - node[1] < 12 && Math.abs(p.x - node[0]) < 3);
    expect(at30.length).toBeGreaterThan(0);
    expect(Math.max(...at30.map((p) => Math.abs(p.x - node[0])))).toBeCloseTo(1, 1);
    expect(Math.min(...at30.map((p) => p.y))).toBeLessThan(100);
    const top = Math.max(...at30.map((p) => p.y));
    expect(top).toBeGreaterThan(100 + 1 + PARAPET_M);
    expect(top).toBeLessThan(100 + 6 + PARAPET_M + 0.01);
    // nothing built along the pavement past the deck's end
    expect(v.filter((p) => p.z - node[1] > 15 && Math.abs(p.x - node[0]) < 3)).toEqual([]);
    // Both runs share the deck corners, the post centres and the inside of the handrail.
    const legs = [{ dir: [1, 0] as [number, number], half: 1 }, { dir: [0, 1] as [number, number], half: 1 }];
    // On this right-angle turn the rail width is measured along the diagonal mitre.
    const inset = METAL_HANDRAIL_WIDTH_M / Math.SQRT2;
    const corners = [node, ...[0, inset / 2, inset, PARAPET_THICK_M].flatMap(d => deckJoint(node, legs, d).flatMap(e => [e.l, e.r]))];
    const deck = opts.roads!.z[opts.roads!.net.ways.find(w => w.line === f.bridge)!.first];
    const round = v.filter((p) => Math.hypot(p.x - node[0], p.z - node[1]) < 1.6 && p.y > deck - 0.01);
    expect(round.length).toBeGreaterThan(12);
    for (const p of round) expect(Math.min(...corners.map((q) => Math.hypot(p.x - q[0], p.z - q[1])))).toBeLessThan(0.02);
    // The handrail runs through both outside corners.
    for (const q of deckJoint(node, legs)[0] ? [deckJoint(node, legs)[0].l, deckJoint(node, legs)[0].r] : []) {
      expect(round.some((p) => Math.hypot(p.x - q[0], p.z - q[1]) < 0.02 && Math.abs(p.y - (deck + PARAPET_M)) < 0.02)).toBe(true);
    }
  });
});

describe('a cycle track\'s link across a road bridge', () => {
  it('goes under the carriageway on the deck, not over its paint', () => {
    // a road bridge west to east over a street, and a short cycleway bridge from its middle to its edge, askew
    const street = road({ highway: 'tertiary' }, [[30, 10], [30, 50]]);
    const deck = road({ highway: 'secondary', bridge: 'yes', layer: '1' }, [[28, 30], [32, 30]]);
    const link = road({ highway: 'cycleway', bridge: 'yes', layer: '1' }, [[30, 30], [30.3, 29.7]]);
    const { opts, cover } = osmMeshOf(data([street, deck, link]), flat);
    const m = buildOsmMesh({ ...opts, cover });
    const path = classifyLine(link.tags)!.ramp;
    const [x0, z0] = enu(link.points[0]);
    // near the road's axis (within its half width) every vertex of the link lies under the road's top there
    let roadTop = -Infinity, linkTop = -Infinity, n = 0;
    for (let i = 0; i < m.roads.vertexCount; i++) {
      const x = m.roads.vertices[i * 6], y = m.roads.vertices[i * 6 + 1], z = m.roads.vertices[i * 6 + 2];
      if (Math.hypot(x - x0, z - z0) > 3) continue;
      if ((m.roads.ramps[i] & 0xffff) === (path & 0xffff)) { linkTop = Math.max(linkTop, y); n++; } else roadTop = Math.max(roadTop, y);
    }
    expect(n).toBeGreaterThan(0);
    expect(roadTop - linkTop).toBeGreaterThan(0.01);
  });
});
