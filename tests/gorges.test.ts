import { describe, expect, it } from 'vitest';
import { cliffBands, CLIFF_TAG } from '../src/world/cliffs';
import { tileCenter, tileForLatLon, tileLattice } from '../src/world/geodesy';
import { buildGroundCover } from '../src/world/ground-cover';
import type { LonLat, OsmLine } from '../src/world/osm-types';
import { buildRoadNet } from '../src/world/road-net';
import { fitGorges } from '../src/world/gorges';
import { buildSurfaceTin, MAX_SURFACE_VERTS, roadSurfaceOf } from '../src/world/surface-tin';
import { tinSampler } from '../src/world/terrain-tin';
import { treeClearance } from '../src/world/tree-clearance';

const tile = tileForLatLon(36.4735, 29.403, 14);
const at = (x: number, y: number): LonLat => [29.403 + x / 89400, 36.4735 - y / 111200];
const xy = (lon: number, lat: number): LonLat => [(lon - 29.403) * 89400, (36.4735 - lat) * 111200];

// Simplified OSM ways from the Saklıkent entrance, in metres east and south.
// Map data © OpenStreetMap contributors, ODbL.
function site() {
  const line = (tags: OsmLine['tags'], ...points: LonLat[]): OsmLine => ({ tags, points: points.map(([x, y]) => at(x, y)) });
  const cliff = { natural: 'cliff' };
  const north = line(cliff, [69, -180], [77, -44], [193, -32], [263, -30], [381, 28], [595, 122], [581, 438]);
  const upper = line(cliff, [725, 432], [631, 488], [629, 519], [896, 499], [990, 521], [1391, 588]);
  const south = line(cliff, [1395, 725], [976, 591], [623, 577], [501, 452], [519, 174], [398, 70], [294, 65],
    [244, 39], [194, 6], [134, 3], [67, 28], [55, 190]);
  const river = line({ waterway: 'river', name: 'Kara Çay' }, [1450, 650], [990, 521], [623, 539], [535, 399],
    [589, 176], [471, 39], [387, 14], [280, -30], [199, -20], [149, -24], [76, -12], [4, -8], [-80, -58]);
  const stream = line({ waterway: 'stream' }, [280, -30], [259, 5], [241, 21]);
  const walk = line({ highway: 'footway', bridge: 'yes', width: '1', surface: 'wood', layer: '1' },
    [66, -11], [150, -19], [217, -7], [252, 18]);
  const lines = [river, stream, walk, north, upper, south];
  return { lines, river, stream, walk, areas: cliffBands(lines), points: [] };
}

function fit(lines: OsmLine[]) {
  const net = buildRoadNet(lines);
  const dem = Float64Array.from(net.samples, (s) => 106 + Math.min(160, Math.max(0, xy(s.lon, s.lat)[0] - 25)));
  return fitGorges(tile, lines, net, dem);
}

describe('Saklıkent', () => {
  it('keeps the water between the rims and joined to the stream, leaving the open reach alone', () => {
    const { lines, river, stream } = site();
    expect(fit(lines)).toBeDefined();
    const p = river.points.map((q) => xy(...q));
    expect(p[6][1]).toBeGreaterThan(28);
    expect(p[6][1]).toBeLessThan(70);
    expect(p[9][1]).toBeGreaterThan(-24);
    expect(river.points[7]).toEqual(stream.points[0]);
    expect(river.points[0]).toEqual(at(1450, 650));
    expect(river.points.at(-1)).toEqual(at(-80, -58));
  });

  it('keeps a ford pinned to the shared river node', () => {
    const data = site();
    const shared = data.river.points[7];
    const ford: OsmLine = { tags: { highway: 'path', ford: 'yes' }, points: [shared, at(330, 15)] };
    data.lines.push(ford);
    const original = ford.points;
    expect(fit(data.lines)).toBeDefined();
    expect(data.river.points[7]).toEqual(shared);
    expect(ford.points).toBe(original);
  });

  it('cuts below a blurred DEM, keeps the deck above the river and preserves the tile edge', () => {
    const data = site();
    const gorge = fit(data.lines);
    const net = buildRoadNet(data.lines);
    const dem = Float64Array.from(net.samples, (s) => 106 + Math.min(160, Math.max(0, xy(s.lon, s.lat)[0] - 25)));
    const roads = roadSurfaceOf(tile, data, net, dem, gorge);
    const grid = 64, heights = new Float32Array((grid + 1) ** 2).fill(250);
    const cover = buildGroundCover(tile, grid, data, roads);
    const tin = buildSurfaceTin(tile, grid, heights, { roads, cover });
    const sample = tinSampler(tin, tile);
    expect(tin.vx.length).toBeLessThan(MAX_SURFACE_VERTS);
    expect(sample(...at(150, -13))).toBeCloseTo(103.5, 0);
    expect(sample(...at(150, -43))).toBeGreaterThan(220);
    expect(sample(...at(150, 9))).toBeGreaterThan(220);
    expect(sample(...at(150, -90))).toBeCloseTo(250, 0);
    const deck = net.ways.find((w) => w.line === data.walk)!;
    expect(roads.z[deck.first + 8]).toBeGreaterThan(sample(...at(150, -13)) + 1);
    expect(roads.z[deck.first + 8]).toBeLessThan(120);
    const water = net.ways.find((w) => w.line === data.river)!;
    for (let i = water.first + 1; i < water.first + water.count; i++) {
      expect(roads.z[i]).toBeLessThanOrEqual(roads.z[i - 1] + 1e-6);
    }
  });

  it('requires the mapped cliffs and a valid outlet height', () => {
    const data = site();
    const original = data.river.points.slice();
    expect(fit(data.lines.slice(0, -1))).toBeUndefined();
    expect(data.river.points).toEqual(original);
    const net = buildRoadNet(data.lines);
    expect(fitGorges(tile, data.lines, net, new Float64Array(net.samples.length))).toBeUndefined();
    expect(fitGorges(tile, data.lines, net, new Float64Array(net.samples.length).fill(150))).toBeUndefined();
  });

  it('exposes the limestone face even inside a forest and keeps scattered trees off it', () => {
    const data = site();
    data.areas.unshift({ tags: { natural: 'wood' }, rings: [[at(50, -80), at(300, -80), at(300, 30), at(50, 30)]] });
    const cover = buildGroundCover(tile, 64, data);
    const q = at(150, -34);
    const index = cover.locate(...tileLattice(tile, 64)(q));
    expect(cover.shapes[index].source.tags[CLIFF_TAG]).toBe('yes');
    const room = treeClearance(tile, [], data.areas, xy, 8);
    expect(room(150, -30)).toBe(0);
    expect(room(150, -55)).toBe(8);
  });
});

describe('river gorge detection', () => {
  // An unnamed stream flowing north in an unrelated tile.
  const other = tileForLatLon(47, 10, 14);
  const c = tileCenter(other);
  const pt = (x: number, y: number): LonLat => [c.lon + x / 75800, c.lat - y / 111200];
  function detect(width = 50, length = 450, reverse = false, slope = 0.7) {
    const east = [pt(width / 2, 0), pt(width / 2, length)];
    const lines = [
      { tags: { waterway: 'stream' }, points: [pt(0, 550), pt(0, 120), pt(0, -150)] },
      { tags: { natural: 'cliff' }, points: [pt(-width / 2, length), pt(-width / 2, 0)] },
      { tags: { natural: 'cliff' }, points: reverse ? east.reverse() : east },
    ] as OsmLine[];
    const net = buildRoadNet(lines);
    const dem = Float64Array.from(net.samples, (s) => 300 + slope * Math.max(0, (c.lat - s.lat) * 111200));
    return fitGorges(other, lines, net, dem);
  }

  it('recognizes a rotated, unnamed gorge', () => {
    expect(detect()).toBeDefined();
  });

  it('rejects wide valleys, short cuts, cliffs facing away and low relief', () => {
    expect(detect(240)).toBeUndefined();
    expect(detect(50, 75)).toBeUndefined();
    expect(detect(50, 450, true)).toBeUndefined();
    expect(detect(50, 450, false, 0.03)).toBeUndefined();
  });
});
