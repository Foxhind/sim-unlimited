import { describe, expect, it } from 'vitest';
import type { LonLat, OsmArea, OsmLine } from '../src/world/osm-types';
import { buildRoadNet } from '../src/world/road-net';
import { BRIDGE_SAG_M, straightBridges } from '../src/world/surface-tin';

const LAT0 = 51.501, LON0 = -0.1215, M_LAT = 111320, M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);
const at = (x: number): LonLat => [LON0 + x / M_LON, LAT0];

/**
 * Westminster Bridge as OSM has it: its approach on each bank, the bridge in three ways end to end
 * (one drawn against the others), its heights from a relief that sags towards the middle
 */
function westminster(sag: number) {
  const tags = { highway: 'primary', lanes: '4' }, bridge = { ...tags, bridge: 'yes', layer: '1' };
  const lines: OsmLine[] = [
    { tags, points: [at(-300), at(-140)] },
    { tags: bridge, points: [at(-140), at(-100)] },
    { tags: bridge, points: [at(-30), at(-100)] },
    { tags: bridge, points: [at(-30), at(110)] },
    { tags, points: [at(110), at(300)] },
  ];
  const net = buildRoadNet(lines);
  const xOf = (i: number) => (net.samples[i].lon - LON0) * M_LON;
  // 10 m on the west bank, 6.5 m on the east; the bridge on the line between them less `sag` at its
  // middle (x = -15), none at its ends
  const chord = (x: number) => 10 + ((6.5 - 10) * (x + 140)) / 250;
  const height = (x: number) => (x <= -140 ? 10 : x >= 110 ? 6.5 : chord(x) - sag * (1 - Math.abs(x + 15) / 125));
  const z = Float64Array.from(net.samples, (_, i) => height(xOf(i)));
  const lift = new Float64Array(z.length);
  return { net, z, lift, xOf, chord };
}

describe('a bridge straight from end to end (Westminster Bridge)', () => {
  it('its three ways one deck on the line between its ends, never lower than it was, its ends where they were', () => {
    const { net, z, lift, xOf, chord } = westminster(3);
    const before = Float64Array.from(z);
    straightBridges(net, z, lift);
    net.samples.forEach((s, i) => {
      const x = xOf(i), bridge = net.ways[s.way].bridge;
      expect(z[i]).toBeGreaterThanOrEqual(before[i] - 1e-9);
      if (!bridge) expect(z[i]).toBe(before[i]);
      else expect(z[i], `${x}`).toBeCloseTo(chord(x), 6);
      expect(lift[i]).toBeCloseTo(z[i] - before[i], 9);
    });
  });

  it('keeps one profile through connected spans with different layers', () => {
    const { net, z, lift, xOf, chord } = westminster(3);
    net.ways[2].line.tags = { ...net.ways[2].line.tags, layer: '3' };
    straightBridges(net, z, lift);
    net.samples.forEach((s, i) => {
      if (net.ways[s.way].bridge) expect(z[i]).toBeCloseTo(chord(xOf(i)), 6);
    });
  });

  it('one that sags less than BRIDGE_SAG_M is left as it is', () => {
    const { net, z, lift } = westminster(BRIDGE_SAG_M / 2);
    const before = Float64Array.from(z);
    straightBridges(net, z, lift);
    expect(Array.from(z)).toEqual(Array.from(before));
  });
});

describe('bridges side by side one deck (Waterloo Bridge)', () => {
  it('keeps shallow crossings on different layers separate even when the decks are close', () => {
    const tags = { highway: 'secondary', bridge: 'yes' };
    const road: OsmLine = { tags: { ...tags, layer: '1' }, points: [at(-40), at(40)] };
    const over: OsmLine = { tags: { ...tags, layer: '3' }, points: [
      [at(-40)[0], LAT0 + 4 / M_LAT], [at(40)[0], LAT0 - 4 / M_LAT],
    ] };
    const net = buildRoadNet([road, over]);
    const z = Float64Array.from(net.samples, (s) => 10 + s.way);
    expect(straightBridges(net, z, new Float64Array(z.length)).size).toBe(0);
  });

  it('joins an offset sidewalk to a wide carriageway and ties its raised end back to the bank', () => {
    const atY = (x: number, y: number): LonLat => [LON0 + x / M_LON, LAT0 + y / M_LAT];
    const bridge = { bridge: 'yes', layer: '1' };
    const road: OsmLine = { tags: { ...bridge, highway: 'secondary', lanes: '4' }, points: [atY(-20, 0), atY(20, 0)] };
    const path: OsmLine = { tags: { ...bridge, highway: 'footway' }, points: [atY(20, 13), atY(-20, 13)] };
    const approach: OsmLine = { tags: { highway: 'footway' }, points: [atY(-45, 13), path.points[1]] };
    const crossing: OsmLine = { tags: path.tags, points: [atY(0, -17), atY(0, 17)] };
    const net = buildRoadNet([road, path, approach, crossing]);
    const z = Float64Array.from(net.samples, (s) => s.way === 0 ? 10 : s.way === 3 ? 13 : 9.7);
    const groups = straightBridges(net, z, new Float64Array(z.length));
    const [, sidewalk, landing] = net.ways;
    expect(groups.get(road)).toBe(road);
    expect(groups.get(path)).toBe(road);
    expect(groups.has(crossing)).toBe(false);
    expect(Array.from(z.slice(sidewalk.first, sidewalk.first + sidewalk.count))).toEqual(Array(sidewalk.count).fill(10));
    expect(z[landing.first + landing.count - 1]).toBe(10);
    expect(z[landing.first]).toBe(9.7);
  });

  it('a carriageway broken by a fork on the profile of the pavement beside it, both up to the hull of their heights', () => {
    const tags = { highway: 'primary', lanes: '1' }, bridge = { ...tags, bridge: 'yes', layer: '2' };
    const pave = { highway: 'footway', footway: 'sidewalk' }, paveBridge = { ...pave, bridge: 'yes', layer: '2' };
    const y = (m: number): number => LAT0 + m / M_LAT;
    const atY = (x: number, m: number): LonLat => [LON0 + x / M_LON, y(m)];
    const lines: OsmLine[] = [
      { tags, points: [atY(-300, 0), atY(-120, 0)] },
      // a fork at its middle (a slip road off it): the carriageway two bridges, each ending there
      { tags: bridge, points: [atY(-120, 0), atY(0, 0)] },
      { tags: bridge, points: [atY(0, 0), atY(120, 0)] },
      { tags: bridge, points: [atY(0, 0), atY(60, -60)] },
      { tags, points: [atY(120, 0), atY(300, 0)] },
      { tags: pave, points: [atY(-300, 5), atY(-110, 5)] },
      { tags: paveBridge, points: [atY(-110, 5), atY(110, 5)] },
      { tags: pave, points: [atY(110, 5), atY(300, 5)] },
    ];
    const net = buildRoadNet(lines);
    const xOf = (i: number) => (net.samples[i].lon - LON0) * M_LON;
    // the carriageway sags 4 m to the middle, the pavement 1 m from a level 2 m higher at its ends
    const height = (i: number): number => {
      const x = xOf(i), w = net.ways[net.samples[i].way];
      if (!w.line.tags.bridge) return 10;
      const f = 1 - Math.abs(x) / 120;
      return w.line.tags.highway === 'footway' ? 10 - f : 10 - 4 * f;
    };
    const z = Float64Array.from(net.samples, (_, i) => height(i)), lift = new Float64Array(z.length);
    straightBridges(net, z, lift);
    // both on one line between the bridge's ends: its middle as high as its ends, neither lower than it was
    net.samples.forEach((s, i) => {
      const w = net.ways[s.way];
      if (!w.line.tags.bridge || w === net.ways.find((o) => o.line === lines[3])) return;
      expect(z[i], `${net.ways[s.way].line.tags.highway} ${xOf(i)}`).toBeCloseTo(10, 6);
    });
  });
});

it('shares a wide mapped deck through a fork and lets its slip road descend to a separate landing', () => {
  const atY = (x: number, y: number): LonLat => [LON0 + x / M_LON, LAT0 + y / M_LAT];
  const tags = { highway: 'primary', bridge: 'yes', layer: '1', lanes: '2', oneway: 'yes', name: 'Bridge' };
  const trunk = { tags, points: [atY(-180, 0), atY(0, 0)] };
  const continuation = { tags, points: [atY(0, 0), atY(180, 0)] };
  const opposite = { tags, points: [atY(180, 16), atY(-180, 16)] };
  const slip = { tags: { ...tags, name: '', highway: 'primary_link' }, points: [atY(0, 0), atY(120, -40)] };
  const upper = { tags: { ...tags, layer: '2' }, points: [atY(-180, 5), atY(180, 5)] };
  const outline: OsmArea = {
    tags: { name: tags.name, layer: '1', man_made: 'bridge' },
    rings: [[atY(-181, -5), atY(181, -5), atY(181, 21), atY(-181, 21), atY(-181, -5)]],
  };
  const net = buildRoadNet([trunk, continuation, opposite, slip, upper]);
  const z = Float64Array.from(net.samples, ({ way }) => [65, 65, 72, 65, 85][way]);
  const groups = straightBridges(net, z, new Float64Array(z.length), undefined, [outline]);
  expect(groups.get(trunk)).toBeDefined();
  expect(groups.get(continuation)).toBe(groups.get(trunk));
  expect(groups.get(opposite)).toBe(groups.get(trunk));
  expect(groups.has(slip)).toBe(false);
  expect(groups.has(upper)).toBe(false);
  expect(z[net.ways[1].first]).toBeCloseTo(72);
  const branch = net.ways[3];
  expect(z[branch.first]).toBeCloseTo(72);
  expect(z[branch.first + branch.count - 1]).toBeCloseTo(65);
  expect(z[net.ways[4].first]).toBe(85);
});

it('shares a mapped deck across layer tags when the ways attach to its outline at both abutments', () => {
  const atY = (x: number, y: number): LonLat => [LON0 + x / M_LON, LAT0 + y / M_LAT];
  const way = (y: number, tags: OsmLine['tags'], length = 40): OsmLine => ({
    tags: { bridge: 'yes', ...tags }, points: [atY(-length, y), atY(length, y)],
  });
  const road = way(-7, { highway: 'secondary', layer: '2', lanes: '2' });
  const tram = way(0, { railway: 'tram', layer: '1' });
  const sidewalk = way(13, { highway: 'footway', footway: 'sidewalk' });
  const upper = way(4, { highway: 'secondary', layer: '3' }, 35);
  const crossSection = [-15, -7, 0, 13, 15];
  const outline: OsmArea = {
    tags: { man_made: 'bridge', layer: '1' },
    rings: [[...crossSection.map((y) => atY(-40, y)), ...[...crossSection].reverse().map((y) => atY(40, y)), atY(-40, -15)]],
  };
  const net = buildRoadNet([road, tram, sidewalk, upper]);
  const z = Float64Array.from(net.samples, ({ way }) => [10, 11, 12, 16][way]);
  const groups = straightBridges(net, z, new Float64Array(z.length), undefined, [outline]);
  expect(groups.get(road)).toBe(road);
  expect(groups.get(tram)).toBe(road);
  expect(groups.get(sidewalk)).toBe(road);
  expect(groups.has(upper)).toBe(false);
  for (const w of net.ways) {
    expect([...z.subarray(w.first, w.first + w.count)]).toEqual(Array(w.count).fill(w.line === upper ? 16 : 12));
  }
});

describe('a bridge across a tile\'s edge', () => {
  it('as high at the edge in both tiles, each seeing it only so far past the edge', () => {
    const tags = { highway: 'primary' }, bridge = { ...tags, bridge: 'yes', layer: '1' };
    // a V from x = -300 to 150, 6 m deep at x = -75, the edge at x = 0; each tile's OSM reaching
    // 190 m past it: the west tile sees all of the bridge, the east one not its west end
    const height = (x: number): number => (x <= -300 || x >= 150 ? 10 : 10 - 6 * (1 - Math.abs(x + 75) / 225));
    const tileSees = (from: number, to: number) => {
      const lines: OsmLine[] = [
        { tags, points: [at(Math.max(from, -400)), at(-300)] },
        { tags: bridge, points: [at(Math.max(from, -300)), at(Math.min(to, 150))] },
        { tags, points: [at(150), at(Math.min(to, 400))] },
      ].filter((l) => (l.points[1][0] - l.points[0][0]) > 1e-9);
      const net = buildRoadNet(lines);
      const xOf = (i: number) => (net.samples[i].lon - LON0) * M_LON;
      const z = Float64Array.from(net.samples, (_, i) => height(xOf(i))), lift = new Float64Array(z.length);
      return { net, z, lift, xOf };
    };
    const west = tileSees(-400, 190), east = tileSees(-190, 400);
    straightBridges(west.net, west.z, west.lift, (lon) => lon < LON0);
    straightBridges(east.net, east.z, east.lift, (lon) => lon >= LON0);
    const atEdge = (t: typeof west): number => {
      const i = t.net.samples.findIndex((s, k) => t.net.ways[s.way].line.tags.bridge && Math.abs(t.xOf(k)) < 1e-6);
      return t.z[i];
    };
    expect(atEdge(west)).toBeGreaterThan(height(0));
    expect(atEdge(west)).toBeCloseTo(atEdge(east), 6);
  });
});

describe('deck joints and approaches', () => {
  it('carries a steep ramp landing over short approach ways without a step', () => {
    const tags = { highway: 'primary_link' };
    const net = buildRoadNet([
      { tags: { ...tags, bridge: 'yes', layer: '1' }, points: [at(-50), at(-9), at(0)] },
      { tags, points: [at(5), at(0)] },
      { tags, points: [at(5), at(100)] },
    ]);
    const before = Float64Array.from(net.samples, s => s.lon < LON0 ? 106 : 100);
    const z = before.slice(), lift = new Float64Array(z.length);
    straightBridges(net, z, lift);
    expect(z[net.ways[2].first]).toBeGreaterThan(104);
    expect(z.at(-1)).toBe(100);
    net.next.forEach((edges, i) => {
      expect(lift[i]).toBeCloseTo(z[i] - before[i], 8);
      for (const [j, d] of edges) expect(Math.abs(z[i] - z[j])).toBeLessThanOrEqual(0.08 * d + 1e-7);
    });
  });

  it('joins the interiors of crossing boardwalks only at a shared vertex on the same layer', () => {
    const tags = { highway: 'footway', bridge: 'yes', layer: '1' };
    for (const crossing of ['junction', 'different layer', 'subdivision']) {
      const points: LonLat[] = [[LON0, LAT0 - 8 / M_LAT], at(0), [LON0, LAT0 + 8 / M_LAT]];
      const net = buildRoadNet([
        { tags, points: [at(-8), at(0), at(8)] },
        { tags: { ...tags, layer: crossing === 'different layer' ? '2' : '1' },
          points: crossing === 'subdivision' ? [points[0], points[2]] : points },
      ]);
      const z = Float64Array.from(net.samples, s => s.way === 0 ? 10 : 8);
      straightBridges(net, z, new Float64Array(z.length).fill(4));
      if (crossing === 'junction') expect(z[net.ways[1].first]).toBeGreaterThan(9.35);
      expect(z[net.ways[1].first + 1], crossing).toBe(crossing === 'junction' ? 10 : 8);
    }
  });
});
