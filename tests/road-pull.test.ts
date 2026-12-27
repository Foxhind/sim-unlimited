import { expect, it } from 'vitest';
import { buildRoadNet, type RoadNet } from '../src/world/road-net';
import { BANK_M, BED_MARGIN_M, buildRoadPull, ROAD_BED_REACH_M, ROAD_EDGE_M } from '../src/world/road-pull';
import { buildSurfaceTin, roadSurfaceOf } from '../src/world/surface-tin';
import { buildGroundCover } from '../src/world/ground-cover';
import { roadWindow, solveRoadHeights } from '../src/world/road-heights';
import { tileCenter } from '../src/world/geodesy';
import { tinLatticeSampler } from '../src/world/terrain-tin';
import { demOf, GRID, lattice, M, road, TILE } from './roads-helpers';

const flatAt = (h: number) => (net: RoadNet) => ({ net, z: new Float64Array(net.samples.length).fill(h) });
it('is the road’s height on its bed and the base beyond its band', () => {
  const net = buildRoadNet([road({ highway: 'primary' }, [[4, 32], [60, 32]])]); // bed 9.5 m, band 45 m
  const pull = buildRoadPull(TILE, GRID, flatAt(520)(net));
  for (const off of [0, 5, 9]) expect(pull.height(32, 32 + off * M, 500)).toBeCloseTo(520, 6);
  expect(pull.height(32, 32 + 60 * M, 500)).toBeCloseTo(500, 6);
  expect(pull.weight(32, 32 + 60 * M)).toBe(0);
});
it('falls off smoothly and monotonically across the band', () => {
  const net = buildRoadNet([road({ highway: 'primary' }, [[4, 32], [60, 32]])]);
  const pull = buildRoadPull(TILE, GRID, flatAt(520)(net));
  let prev = 520;
  for (let off = 9.5; off <= 54.5; off += 1) { const h = pull.height(32, 32 + off * M, 500); expect(h).toBeLessThanOrEqual(prev + 1e-9); expect(prev - h).toBeLessThan(1.2); prev = h; }
});
it('keeps each bed at its own road where another runs in its band at another height', () => {
  const lo = road({ highway: 'residential' }, [[4, 32], [60, 32]]), hi = road({ highway: 'primary' }, [[4, 32 + 25 * M], [60, 32 + 25 * M]]);
  const net = buildRoadNet([lo, hi]);
  const z = Float64Array.from(net.samples, (s) => (s.way === 0 ? 500 : 508));
  const pull = buildRoadPull(TILE, GRID, { net, z });
  expect(pull.height(32, 32, 504)).toBeCloseTo(500, 6);
  expect(pull.height(32, 32 + 25 * M, 504)).toBeCloseTo(508, 6);
});
it('gives the senior road’s height where beds overlap', () => {
  const main = road({ highway: 'primary' }, [[4, 32], [60, 32]]), side = road({ highway: 'residential' }, [[32, 32], [32, 60]]);
  const net = buildRoadNet([side, main]);
  const z = Float64Array.from(net.samples, (s) => (s.way === 0 ? 503 : 500)); // the side road 3 m up
  const pull = buildRoadPull(TILE, GRID, { net, z });
  expect(pull.height(32, 32 + 5 * M, 500)).toBeCloseTo(500, 6); // on the primary's bed, on the side road's axis
});
it('does not pull to a bridge or a tunnel, nor to a road without a height', () => {
  const net = buildRoadNet([road({ highway: 'primary', bridge: 'yes' }, [[4, 32], [60, 32]]), road({ highway: 'primary' }, [[4, 50], [60, 50]])]);
  const z = Float64Array.from(net.samples, (s) => (s.way === 0 ? 520 : NaN));
  const pull = buildRoadPull(TILE, GRID, { net, z });
  expect(pull.weight(32, 32)).toBe(0);
  expect(pull.weight(32, 50)).toBe(0);
  expect(pull.beds.length).toBe(0);
});
it('cuts the approach to a vehicle tunnel, leaving the road over it at ground level', () => {
  const approach = road({ highway: 'primary' }, [[4, 32], [28, 32]]);
  const tunnel = road({ highway: 'primary', tunnel: 'yes', layer: '-1' }, [[28, 32], [44, 32]]);
  const over = road({ highway: 'secondary' }, [[36, 16], [36, 49]]);
  const side = road({ highway: 'residential' }, [[28, 32], [28, 16]]);
  const lines = [approach, tunnel, over, side];
  const net = buildRoadNet(lines);
  const surface = roadSurfaceOf(TILE, { lines, areas: [] }, net, new Float64Array(net.samples.length).fill(100));
  const pull = buildRoadPull(TILE, GRID, surface);
  const mouth = surface.tunnels?.mouths.get(approach.points[1].join(','));
  expect(mouth?.floor).toBeCloseTo(93.8, 6);
  expect(mouth?.cut).toBe(true);
  const near = pull.height(28 - 12 * M, 32, 100);
  const far = pull.height(28 - 70 * M, 32, 100);
  expect(near).toBeGreaterThan(mouth!.floor);
  expect(far).toBeGreaterThan(near);
  expect(far).toBeLessThan(100);
  expect(pull.height(36, 32, 100)).toBeCloseTo(100, 6);
  expect(pull.height(28, 31, 100)).toBeCloseTo(100, 6);
  expect(pull.height(20, 32, 100)).toBeCloseTo(100, 6);
  const cover = buildGroundCover(TILE, GRID, { lines, areas: [], points: [] }, surface);
  expect(cover.shapes[cover.locate(28 - 2 * M, 32)]?.kind).toBe('carriageway');
  expect(cover.shapes[cover.locate(28 + 7 * M, 32)]?.kind).toBeUndefined();
});
it('keeps the original road grade where the mountain supplies cover further into the tunnel', () => {
  const approach = road({ highway: 'primary' }, [[4, 32], [28, 32]]);
  const tunnel = road({ highway: 'primary', tunnel: 'yes', layer: '-1' }, [[28, 32], [44, 32]]);
  const lines = [approach, tunnel], net = buildRoadNet(lines);
  const relief = (x: number) => 100 + Math.max(0, x - 28 / M) * 0.22;
  const dem = demOf(net, relief);
  const original = solveRoadHeights(net, dem, roadWindow(tileCenter(TILE).lat));
  const surface = roadSurfaceOf(TILE, { lines, areas: [] }, net, dem);
  const mouth = surface.tunnels?.mouths.get(approach.points[1].join(','));
  expect(mouth?.cut).toBe(false);
  expect(surface.tunnels?.drop).toBeUndefined();
  expect(surface.z).toEqual(original);
  expect(mouth?.floor).toBeCloseTo(100, 6);
});
it('lowers both branches of a subway turnout to their shared portal', () => {
  const tags = { railway: 'subway' };
  const lines = [
    road(tags, [[4, 32], [28, 32]]),
    road({ ...tags, service: 'yard' }, [[4, 34], [28, 32]]),
    road({ ...tags, location: 'underground' }, [[28, 32], [44, 32]]),
    road({ ...tags, service: 'yard' }, [[25, 32 + 5 * M], [28, 32 + 5 * M]]),
  ];
  const net = buildRoadNet(lines);
  const surface = roadSurfaceOf(TILE, { lines, areas: [] }, net, new Float64Array(net.samples.length).fill(100));
  const mouth = surface.tunnels?.mouths.get(lines[2].points[0].join(','));
  expect(surface.tunnels?.mouths.size).toBe(1);
  expect(mouth?.cut).toBe(true);
  expect(mouth!.floor).toBeLessThan(95);
  for (const w of net.ways.slice(0, 2)) {
    expect(surface.z[w.first]).toBeCloseTo(100, 6);
    expect(surface.z[w.first + w.count - 1]).toBeCloseTo(mouth!.floor, 6);
  }
  const spur = net.ways[3];
  expect(surface.z[spur.first + spur.count - 1]).toBeCloseTo(mouth!.floor, 3);
  const pull = buildRoadPull(TILE, GRID, surface, true);
  expect(pull.surface(28, 32, 100)).toBeCloseTo(mouth!.floor, 3);
});
it('outlines each bed within 0.2 m of the road’s height along it', () => {
  const net = buildRoadNet([road({ highway: 'secondary' }, [[4, 30], [20, 34], [44, 28], [60, 33]])]);
  const z = Float64Array.from(net.samples, (s) => 500 + 6 * Math.sin(s.d / 50));
  const pull = buildRoadPull(TILE, GRID, { net, z });
  expect(pull.beds[0].edges.length).toBeGreaterThanOrEqual(2);
  for (const line of pull.beds[0].edges) for (let k = 1; k < line.length; k++) for (let t = 0; t <= 1; t += 0.1) {
    const x = line[k - 1].x + (line[k].x - line[k - 1].x) * t, y = line[k - 1].y + (line[k].y - line[k - 1].y) * t;
    // the relief there (base) about the road's own height: the outline runs just off the bed
    const chord = pull.height(line[k - 1].x, line[k - 1].y, 500) * (1 - t) + pull.height(line[k].x, line[k].y, 500) * t;
    expect(Math.abs(pull.height(x, y, 500) - chord)).toBeLessThanOrEqual(0.2);
  }
});
it('cuts a junior bed’s outline out of a senior bed, and every outline out of the tile', () => {
  const main = road({ highway: 'primary' }, [[-10, 32], [74, 32]]), side = road({ highway: 'residential' }, [[32, 32], [32, 60]]);
  const net = buildRoadNet([side, main]);
  const pull = buildRoadPull(TILE, GRID, flatAt(500)(net));
  expect(pull.beds.map((b) => b.way)).toEqual([1, 0]);
  // the residential's outline ends on the primary's (BED_MARGIN_M beyond its bed's edge)
  for (const p of pull.beds[1].edges.flat()) expect(Math.abs(p.y - 32) / M).toBeGreaterThan(9.5 + BED_MARGIN_M - 0.05);
  for (const p of pull.beds.flatMap((b) => b.edges.flat())) {
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.x).toBeLessThanOrEqual(GRID);
  }
});
it('has a height on the bed past a dead end', () => {
  const net = buildRoadNet([road({ highway: 'primary' }, [[4, 32], [32, 32]])]);
  const pull = buildRoadPull(TILE, GRID, flatAt(520)(net));
  expect(pull.height(32 + 8 * M, 32, 500)).toBeCloseTo(520, 6);
});
it('outlines a straight road on an even grade with few vertices (no more than one in 60 m)', () => {
  const net = buildRoadNet([road({ highway: 'primary' }, [[6, 10], [58, 40]])]);
  const z = Float64Array.from(net.samples, (s) => 500 + 0.05 * s.d);
  const pull = buildRoadPull(TILE, GRID, { net, z });
  const len = net.samples[net.samples.length - 1].d;
  for (const e of pull.beds[0].edges) expect(e.length).toBeLessThanOrEqual(Math.ceil(len / 60) * 2 + 2);
});
it('lets a road outrank a river beside it: its band is the road’s alone, the water keeps its own bed', () => {
  // a primary at 506 m and a canal 30 m off it at 500 m (water 2.5 m down in its channel)
  const main = road({ highway: 'primary' }, [[4, 32], [60, 32]]), canal = road({ waterway: 'canal' }, [[4, 32 + 30 * M], [60, 32 + 30 * M]]);
  const both = buildRoadNet([main, canal]), alone = buildRoadNet([main]);
  const zOf = (net: RoadNet) => Float64Array.from(net.samples, (s) => (net.ways[s.way].water ? 497.5 : 506));
  const pb = buildRoadPull(TILE, GRID, { net: both, z: zOf(both) }), pa = buildRoadPull(TILE, GRID, { net: alone, z: zOf(alone) });
  // between the road's bed and the water's: as without the canal
  for (const off of [12, 15, 18]) expect(pb.height(32, 32 + off * M, 503)).toBeCloseTo(pa.height(32, 32 + off * M, 503), 9);
  // on the water: its own level, though in the road's band
  expect(pb.height(32, 32 + 30 * M, 503)).toBeCloseTo(497.5, 9);
});
it('keeps a road’s outline at the road’s height where a river’s bed runs under it', () => {
  // a canal (18 m wide) whose bed reaches over the road's edge
  const main = road({ highway: 'residential' }, [[4, 32], [60, 32]]), canal = road({ waterway: 'canal', width: '18' }, [[4, 32 + 10 * M], [60, 32 + 10 * M]]);
  const net = buildRoadNet([main, canal]);
  const pull = buildRoadPull(TILE, GRID, { net, z: Float64Array.from(net.samples, (s) => (net.ways[s.way].water ? 497.5 : 506)) });
  for (const p of pull.beds.find((b) => b.way === 0)!.edges.flat()) expect(pull.height(p.x, p.y, 503)).toBeCloseTo(506, 2);
});
it('keeps the outline at the end of an approach to a bridge at the road’s height, over a river under it', () => {
  const s = 6;
  const approach = road({ highway: 'residential' }, [[4, 32], [32 - s * M, 32]]), bridge = road({ highway: 'residential', bridge: 'yes', layer: '1' }, [[32 - s * M, 32], [32 + s * M, 32]]);
  const canal = road({ waterway: 'canal' }, [[32, 4], [32, 60]]);
  const net = buildRoadNet([approach, bridge, canal]);
  const pull = buildRoadPull(TILE, GRID, { net, z: Float64Array.from(net.samples, (p) => (net.ways[p.way].water ? 497.5 : 506)) });
  for (const p of pull.beds.find((b) => b.way === 0)!.edges.flat()) expect(pull.height(p.x, p.y, 503)).toBeCloseTo(506, 2);
});
it.each([false, true])('keeps the approach level with the deck across its full width (shared deck: %s)', (shared) => {
  const approach = road({ highway: 'secondary', lanes: '4' }, [[25, 32], [32, 32]]);
  const deck = road({ ...approach.tags, bridge: 'yes' }, [[32, 32], [35, 32]]);
  const bank = road({ highway: 'primary' }, [[32, 20], [32, 45]]);
  const net = buildRoadNet([approach, deck, bank]);
  const z = Float64Array.from(net.samples, (s) => s.way === 2 ? 100 : 101);
  const surface = { net, z, dem: new Float64Array(z.length).fill(100), deckGroups: shared ? new Map([[deck, deck]]) : undefined };
  const pull = buildRoadPull(TILE, GRID, surface, true);
  for (const off of [-7, 0, 7]) expect(pull.surface(32, 32 + off * M, 100)).toBeCloseTo(101, 6);
  expect(pull.landingPoints.length).toBeGreaterThan(2);
  expect(pull.surface(32 + 3 * M, 32, 100)).toBeCloseTo(100, 6);
});
it('preserves the carriageway grade beside a lower footbridge landing', () => {
  const point = (x: number, y: number): [number, number] => [32 + x * M, 32 + y * M];
  const street = { highway: 'primary', lanes: '3', oneway: 'yes' };
  const walk = { highway: 'footway' };
  const bridge = { bridge: 'yes', layer: '1' };
  const footbridge = road({ ...walk, ...bridge }, [point(-50, 5.5), point(0.25, 5.5)]);
  const lines = [
    road({ ...street, ...bridge }, [point(-50, 0), point(0, 0)]),
    road(street, [point(0, 0), point(60, 0)]),
    footbridge,
    road(walk, [point(0.25, 5.5), point(45, 10)]),
  ];
  const net = buildRoadNet(lines);
  const z = Float64Array.from(net.samples, (s) => s.way < 2 ? 107 : 103);
  const lift = Float64Array.from(net.samples, (s, i) => net.ways[s.way].bridge && !net.ways[s.way].approach ? z[i] - 100 : 0);
  const roads = { net, z, lift, dem: new Float64Array(z.length).fill(100), deckGroups: new Map([[footbridge, footbridge]]) };
  const pull = buildRoadPull(TILE, GRID, roads, true);
  expect(pull.deckLandings.has(footbridge)).toBe(true);
  expect(pull.surface(...point(0.25, 4.8), 100)).toBeCloseTo(107, 5);
  expect(pull.surface(...point(40, 9.5), 100)).toBeCloseTo(103, 5);
});
it('follows each track’s own grade across parallel bridge landings', () => {
  const rail = { railway: 'rail' }, bridge = { ...rail, bridge: 'yes' };
  const lines = [32, 32 + 5 * M].flatMap((y) => [
    road(rail, [[25, y], [32, y]]), road(bridge, [[32, y], [35, y]]),
  ]);
  const net = buildRoadNet(lines);
  const z = Float64Array.from(net.samples, ({ way, d }) => {
    const end = net.ways[way].first + net.ways[way].count - 1;
    const distance = way % 2 ? d : d - net.samples[end].d;
    return 103 + Math.floor(way / 2) + distance * 0.05;
  });
  const pull = buildRoadPull(TILE, GRID, { net, z, dem: new Float64Array(z.length).fill(100) }, true);
  expect(pull.surface(32, 32, 100)).toBeCloseTo(103, 5);
  expect(pull.surface(32, 32 + 5 * M, 100)).toBeCloseTo(104, 3);
  expect(pull.surface(32 - M, 32, 100)).toBeCloseTo(102.95, 2);
  expect(pull.surface(32 - M, 32 + 5 * M, 100)).toBeCloseTo(103.95, 2);
});
it('joins both arms and the zebra to a bridge over a lower road at a roundabout', () => {
  const point = (x: number, y: number): [number, number] => [32 + x * M, 32 + y * M];
  const street = { highway: 'unclassified', lanes: '2' };
  const arm = { ...street, lanes: '1', oneway: 'yes' };
  const span = { bridge: 'yes', layer: '1' };
  const sidewalk = { highway: 'footway', footway: 'sidewalk' };
  const lines = [
    road({ ...street, ...span }, [point(0, 0), point(-60, 0)]),
    road(arm, [point(0, 0), point(5, 1), point(14, 4)]),
    road(arm, [point(12, -12), point(5, -3), point(0, 0)]),
    road({ ...street, junction: 'roundabout' }, [point(12, -12), point(11, -5), point(14, 4)]),
    road({ highway: 'tertiary', lanes: '1', oneway: 'yes' }, [point(-5, 40), point(-5, -40)]),
    road({ ...sidewalk, ...span }, [point(-60, 4.5), point(0, 4.5)]),
    road(sidewalk, [point(0, 4.5), point(5, 4.5), point(16, 12)]),
    road({ highway: 'footway', footway: 'crossing' }, [point(5, -9), point(5, -3), point(5, 1), point(5, 4.5)]),
  ];
  const data = { lines, areas: [], points: [], buildings: [] };
  const net = buildRoadNet(lines);
  const roads = roadSurfaceOf(TILE, data, net, new Float64Array(net.samples.length).fill(100));
  const cover = buildGroundCover(TILE, GRID, data, roads);
  const pull = buildRoadPull(TILE, GRID, roads, true);
  const sample = tinLatticeSampler(buildSurfaceTin(TILE, GRID, lattice(() => 100), { roads, cover }));
  const h = roads.z[net.ways[0].first];
  expect(h).toBeGreaterThan(104);
  for (const y of [-3, -1, 1, 3]) {
    expect(cover.shapes[cover.locate(...point(0.2, y))]?.kind).toBe('carriageway');
    expect(sample(...point(0.2, y))).toBeCloseTo(h, 1);
    expect(sample(...point(-5, y))).toBeCloseTo(100, 1);
  }
  for (const k of [6, 7]) expect(pull.decks.get(k) ?? []).toEqual([]);
  for (let y = -7; y <= 4; y++) {
    expect(Math.abs(sample(...point(5, y)) - (h - 0.4))).toBeLessThan(0.2);
  }
});
it('keeps the lower rails level beside an oblique bridge landing', () => {
  const point = (x: number, y: number): [number, number] => [32 + x * M, 32 + y * M];
  const tags = { railway: 'rail' };
  const landing = point(0, -3.4);
  const approach = road(tags, [point(-50, -53.4), landing]);
  const deck = road({ ...tags, bridge: 'yes', layer: '1' }, [landing, point(20, 16.6)]);
  const lower = road(tags, [point(-80, 0), point(80, 0)]);
  const data = { lines: [approach, deck, lower], areas: [], points: [], buildings: [] };
  const net = buildRoadNet(data.lines);
  const lift = Float64Array.from(net.samples, (s) => s.way === 2 ? 0 : 8);
  const dem = new Float64Array(lift.length).fill(100);
  const roads = { net, z: lift.map((h) => 100 + h), dem, lift };
  const cover = buildGroundCover(TILE, GRID, data, roads);
  const sample = tinLatticeSampler(buildSurfaceTin(TILE, GRID, lattice(() => 100), { roads, cover }));
  for (let x = -8; x <= 20; x += 0.5) {
    for (const y of [-1.35, 0, 1.35]) expect(sample(...point(x, y))).toBeCloseTo(100, 1);
  }
  for (let d = -5; d <= 0; d += 0.5) {
    for (const y of [-0.75, 0, 0.75]) {
      expect(sample(...point(d - y * Math.SQRT1_2, d - 3.4 + y * Math.SQRT1_2))).toBeCloseTo(108, 1);
    }
  }
});
it('keeps the outline round a bend at the road’s height, rivers’ beds under it either side', () => {
  const pts: [number, number][] = [[4, 24], [30, 30], [50, 46]]; // a 26° bend, then on
  const bend = road({ highway: 'residential' }, pts);
  // a canal on either side, its bed reaching under the road's edges
  const side = (o: number) => road({ waterway: 'canal', width: '18' }, pts.map(([x, y]): [number, number] => [x - o * M * 0.3, y + o * M]));
  const net = buildRoadNet([bend, side(11), side(-11)]);
  const pull = buildRoadPull(TILE, GRID, { net, z: Float64Array.from(net.samples, (p) => (net.ways[p.way].water ? 497.5 : 506)) });
  for (const p of pull.beds.find((b) => b.way === 0)!.edges.flat()) expect(pull.height(p.x, p.y, 503)).toBeCloseTo(506, 2);
});
it('lays the bank where a road’s bed meets a river’s water: a row inside the bed’s edge at the road’s height, one BANK_M beyond it at the water’s', () => {
  // a residential at 506 m, a canal (18 m wide) 10 m off it at 497.5 m: its bed reaches under the road's
  const main = road({ highway: 'residential' }, [[4, 32], [60, 32]]), canal = road({ waterway: 'canal', width: '18' }, [[-4, 32 + 10 * M], [68, 32 + 10 * M]]);
  const net = buildRoadNet([main, canal]);
  const pull = buildRoadPull(TILE, GRID, { net, z: Float64Array.from(net.samples, (s) => (net.ways[s.way].water ? 497.5 : 506)) });
  const edge = net.ways[0].half + ROAD_BED_REACH_M;
  const lines = pull.banks.filter((b) => b.way === 0).flatMap((b) => b.lines);
  expect(lines.length).toBeGreaterThanOrEqual(2);
  const rows = { road: [] as number[], water: [] as number[] };
  for (const p of lines.flat()) {
    // off the road's axis (round its ends), metres
    const off = Math.hypot(p.x - Math.max(4, Math.min(60, p.x)), p.y - 32) / M, h = pull.height(p.x, p.y, 503);
    if (off <= edge) {
      // the road's row: a hair inside the bed's edge, at the road's height
      expect(edge - off).toBeLessThanOrEqual(0.1);
      expect(h).toBeCloseTo(506, 6);
      rows.road.push(p.x);
    } else {
      // the water's: a strip no wider than BANK_M beyond it, at the water's height on the canal
      expect(off - edge).toBeCloseTo(BANK_M, 6);
      if (Math.abs(p.y - 32 - 10 * M) / M < 9) {
        expect(h).toBeCloseTo(497.5, 6);
        rows.water.push(p.x);
      }
    }
  }
  // both rows along the whole road: from round its end to round its other end
  for (const xs of [rows.road, rows.water]) {
    expect(Math.min(...xs)).toBeLessThan(4);
    expect(Math.max(...xs)).toBeGreaterThan(60);
  }
});
it('lays no bank where a road’s bed meets no water', () => {
  const net = buildRoadNet([road({ highway: 'residential' }, [[4, 32], [60, 32]]), road({ waterway: 'canal' }, [[4, 32 + 30 * M], [60, 32 + 30 * M]])]);
  const pull = buildRoadPull(TILE, GRID, { net, z: Float64Array.from(net.samples, (s) => (net.ways[s.way].water ? 497.5 : 506)) });
  expect(pull.banks).toEqual([]);
});
it('covered: gives a road’s bed up to a river’s water just past its cover’s edge, the bank its water row alone, BANK_M beyond that edge', () => {
  // a residential at 506 m, a canal (18 m wide) 10 m off it at 497.5 m: its bed reaches under the road's
  const main = road({ highway: 'residential' }, [[4, 32], [60, 32]]), canal = road({ waterway: 'canal', width: '18' }, [[-4, 32 + 10 * M], [68, 32 + 10 * M]]);
  const net = buildRoadNet([main, canal]);
  const pull = buildRoadPull(TILE, GRID, { net, z: Float64Array.from(net.samples, (s) => (net.ways[s.way].water ? 497.5 : 506)) }, true);
  const half = net.ways[0].half;
  // its cover's edge at the road's height, the water a hair past it; no water the other side: its outline's
  expect(pull.height(32, 32 + half * M, 503)).toBeCloseTo(506, 6);
  expect(pull.height(32, 32 + (half + ROAD_EDGE_M + 0.01) * M, 503)).toBeCloseTo(497.5, 6);
  expect(pull.height(32, 32 - (half + 0.5) * M, 503)).toBeCloseTo(506, 6);
  const lines = pull.banks.filter((b) => b.way === 0).flatMap((b) => b.lines);
  expect(lines.length).toBeGreaterThanOrEqual(1);
  for (const p of lines.flat()) {
    const off = Math.hypot(p.x - Math.max(4, Math.min(60, p.x)), p.y - 32) / M;
    expect(off - half).toBeCloseTo(BANK_M, 6);
    if (Math.abs(p.y - 32 - 10 * M) / M < 9) expect(pull.height(p.x, p.y, 503)).toBeCloseTo(497.5, 6);
  }
  // between the edge and the water row: the bank, the ground's
  expect(pull.bank(32, 32 + (half + 0.15) * M)).toBe(true);
  expect(pull.bank(32, 32 + (half + 1) * M)).toBe(false);
  expect(pull.bank(32, 32 - (half + 0.15) * M)).toBe(false);
});
it('gives a road’s cover the ground as if no river were there: no road vertex at the water’s level', () => {
  // a residential at 506 m, a canal (18 m wide) 10 m off it at 497.5 m; a point 0.2 m past its bed's
  // edge (a cover's edge shifted or snapped past it) on the canal's bed
  const main = road({ highway: 'residential' }, [[4, 32], [60, 32]]), canal = road({ waterway: 'canal', width: '18' }, [[-4, 32 + 10 * M], [68, 32 + 10 * M]]);
  const net = buildRoadNet([main, canal]);
  const pull = buildRoadPull(TILE, GRID, { net, z: Float64Array.from(net.samples, (s) => (net.ways[s.way].water ? 497.5 : 506)) }, true);
  const y = 32 + (net.ways[0].half + 0.2) * M;
  expect(pull.surface(32, y, 503)).toBeCloseTo(497.5, 6);
  expect(pull.surface(32, y, 503, () => true)).toBeGreaterThan(505.9);
  // off the water a road's cover changes nothing
  expect(pull.surface(32, 32 - (net.ways[0].half + 0.2) * M, 503, () => true)).toBeCloseTo(pull.height(32, 32 - (net.ways[0].half + 0.2) * M, 503), 9);
});

it('grades the fork alongside a tunnel approach until the two road beds separate', () => {
  const p = (x: number, y: number): [number, number] => [32 + x * M, 32 + y * M];
  const lines = [
    road({ highway: 'primary', lanes: '4' }, [p(0, 0), p(40, 0), p(80, 0)]),
    road({ highway: 'primary', tunnel: 'yes' }, [p(80, 0), p(150, 0)]),
    road({ highway: 'primary_link', lanes: '3' }, [p(0, 0), p(40, 10), p(60, 17)]),
    road({ highway: 'primary_link' }, [p(60, 17), p(140, 60)]),
    road({ highway: 'secondary' }, [p(0, 0), p(0, -60)]),
  ];
  const net = buildRoadNet(lines);
  const { z } = roadSurfaceOf(TILE, { lines, areas: [] }, net, new Float64Array(net.samples.length).fill(100));
  const height = (way: number, vertex: number) => {
    const [lon, lat] = lines[way].points[vertex];
    return z[net.samples.findIndex(s => s.way === way && s.lon === lon && s.lat === lat)];
  };
  expect(height(2, 1)).toBeLessThan(98);
  expect(height(2, 1)).toBeCloseTo(height(0, 1), 3);
  expect(height(2, 2)).toBeCloseTo(height(3, 0), 6);
  expect(height(3, 1)).toBeCloseTo(100, 6);
  expect(height(4, 1)).toBeCloseTo(100, 6);
});

it('carries a shared deck over both mapped banks of a canal wider than its centreline style', () => {
  const p = (x: number, y: number): [number, number] => [32 + x * M, 32 + y * M];
  const lines = [
    road({ highway: 'secondary', lanes: '2', bridge: 'yes' }, [p(-14, 0), p(14, 0)]),
    road({ highway: 'footway', bridge: 'yes' }, [p(-14, 5), p(14, 5)]),
    road({ waterway: 'canal' }, [p(0, -30), p(0, 30)]),
  ];
  const areas = [{ tags: { natural: 'water' }, rings: [road({}, [p(-8, -30), p(8, -30), p(8, 30), p(-8, 30)]).points] }];
  const net = buildRoadNet(lines);
  const surface = roadSurfaceOf(TILE, { lines, areas }, net, Float64Array.from(net.samples, s => s.way === 2 ? 90 : 100));
  // A low deck flush with both banks leaves the channel as the only open span.
  surface.z.fill(100, 0, net.ways[2].first);
  const pull = buildRoadPull(TILE, GRID, surface, true);
  for (const i of [0, 1]) {
    const [[start, end]] = pull.decks.get(i)!;
    expect(start).toBeCloseTo(6 - BANK_M, 1);
    expect(end).toBeCloseTo(22 + BANK_M, 1);
    const seam = start - 14;
    expect(pull.surface(...p(seam, i * 5), 103)).toBeCloseTo(100, 3);
    expect(pull.surface(...p(seam + 1, i * 5), 103)).toBeLessThan(99.9);
  }
});
