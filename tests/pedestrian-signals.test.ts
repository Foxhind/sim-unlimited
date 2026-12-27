import { describe, expect, it } from 'vitest';
import { buildGroundCover } from '../src/world/ground-cover';
import { filterOsmApi } from '../src/world/osm-api';
import { parseOverpass } from '../src/world/overpass';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { INSTANCE, TREE_STRIDE } from '../src/world/props-mesher';
import { LENS, LENS_RGB, LENS_VERTICES, SIGNAL_STRIDE, signalAspect, signalAspects, WALK_SCALE } from '../src/world/traffic-signals';
import { data, GRID, M, osmMeshOf, road, TILE } from './roads-helpers';

const x = 32 - 16 * M;
const street = road({ highway: 'secondary' }, [[8, 32], [x, 32], [32, 32], [56, 32]]);
const side = road({ highway: 'tertiary' }, [[32, 8], [32, 32], [32, 56]]);
const light = { at: street.points[2], tags: { highway: 'traffic_signals', 'traffic_signals:cycle_time': '95' } };
const crossing = (tags = {}) => ({ at: street.points[1], tags: { highway: 'crossing', ...tags } });
const footway = (tags = {}) => road({ highway: 'footway', footway: 'crossing', ...tags }, [[x, 30], [x, 32], [x, 34]]);

describe('pedestrian signals', () => {
  it('preserves crossing controls without highway tags through the map filters', () => {
    const tags: Record<string, string>[] = [{ 'crossing:signals': 'yes' }, { crossing: 'uncontrolled' }, { 'crossing:signals': 'no' }];
    const elements = tags.map((tags, id) => ({ type: 'node' as const, id, lat: 45, lon: 10 + id, tags }));
    expect(parseOverpass(filterOsmApi({ elements }, 'full')).points.map(p => p.tags)).toEqual(tags);
  });

  it('supports a shared node for the crossing and the junction signal', () => {
    const shared = { ...light, tags: { ...light.tags, crossing: 'traffic_signals' } };
    const cover = buildGroundCover(TILE, GRID, data([side, street], [], [shared]));
    const heads = cover.signals.filter(s => s.pedestrian);
    expect(heads).toHaveLength(2);
    expect(heads.every(h => Math.abs(h.facing[1]) > 0.99)).toBe(true);
    expect(cover.signals.every(s => s.cycle === 95)).toBe(true);
  });

  it('links a nearby crossing to the junction, faces both kerbs and stops traffic before the stripes', () => {
    const cover = buildGroundCover(TILE, GRID, data([street, side, footway()], [], [light, crossing()]));
    const walk = cover.signals.filter(s => s.pedestrian);
    const drive = cover.signals.filter(s => !s.pedestrian);
    expect(walk).toHaveLength(2);
    expect(drive).toHaveLength(4);
    expect(cover.signals.every(s => s.cycle === 95)).toBe(true);
    expect(walk[0].start).toBe(walk[1].start);
    for (const s of walk) {
      expect(s.at[0]).toBeCloseTo(x);
      expect(s.facing[1] * (32 - s.at[1])).toBeGreaterThan(0);
    }
    const head = drive.find(s => s.facing[0] < -0.9)!;
    expect(head.at[0]).toBeCloseTo(x - 3 * M);
    const stop = cover.stops.get(street)!.find(s => s.dir === 1)!;
    expect(stop).toMatchObject({ start: head.start, cycle: head.cycle, green: head.green });
    expect(stop.d).toBeCloseTo((x - 8) / M - 3, 0);
    for (let t = walk[0].start; t < walk[0].start + walk[0].green; t++) {
      for (const s of drive) expect(signalAspect(s, t, 12)).toBe(LENS.RED);
    }
  });

  it.each([
    [{ 'crossing:signals': 'no' }, { crossing: 'traffic_signals' }],
    [{ 'crossing:signals': 'yes' }, { 'crossing:signals': 'no' }],
    [{ crossing: 'uncontrolled' }, {}],
    [{ crossing: 'no' }, {}],
    [{}, { 'crossing:traffic_signals': 'no' }],
  ])('respects an explicit veto on either node or way (%o, %o)', (node, way) => {
    const cover = buildGroundCover(TILE, GRID, data([street, side, footway(way)], [], [light, crossing(node)]));
    expect(cover.signals).toHaveLength(4);
    expect(cover.signals.some(s => s.pedestrian)).toBe(false);
  });

  it('does not jump to a nearby parallel street or follow the main road indefinitely', () => {
    const parallel = road({ highway: 'residential' }, [[12, x], [x, x], [x + M, x]]);
    const far = road({ highway: 'secondary' }, [[8, 32], [32 - 55 * M, 32], [32, 32], [56, 32]]);
    const points = [parallel, far].map(l => ({ at: l.points[1], tags: { highway: 'crossing' } }));
    const cover = buildGroundCover(TILE, GRID, data([far, side, parallel], [], [light, ...points]));
    expect(cover.signals.some(s => s.pedestrian)).toBe(false);
  });

  it('follows a split approach and puts the stop on the upstream way', () => {
    const outer = road(street.tags, [[8, 32], [x, 32], [x + 4 * M, 32]]);
    const inner = road(street.tags, [[x + 4 * M, 32], [32, 32], [56, 32]]);
    const cover = buildGroundCover(TILE, GRID, data([outer, inner, side, footway()], [], [light]));
    expect(cover.signals.filter(s => s.pedestrian)).toHaveLength(2);
    expect(cover.stops.get(outer)).toHaveLength(1);
    expect(cover.stops.get(inner)).toHaveLength(1);
  });

  it('uses individual approach signals and their mapped phase order', () => {
    const ns = road(side.tags, [[32, 8], [32, x], [32, 32], [32, 56]]);
    const points = [street, ns].map((line, i) => ({
      at: line.points[1], tags: { highway: 'traffic_signals', 'traffic_signals:direction': 'forward',
        'traffic_signals:offset': '0', 'traffic_signals:phase': String(2 - i) },
    }));
    const { signals } = buildGroundCover(TILE, GRID, data([street, ns], [], points));
    expect(signals).toHaveLength(4);
    expect(signals.find(s => s.facing[1] < -0.9)!.start).toBe(0);
    expect(signals.find(s => s.facing[0] < -0.9)!.start).toBeGreaterThan(0);
  });

  it('reads a signalized crossing way without requiring paint or a junction', () => {
    const way = footway({ 'crossing:signals': 'yes', 'crossing:markings': 'no' });
    const cover = buildGroundCover(TILE, GRID, data([street, way]));
    expect(cover.shapes.some(s => s.kind === 'zebra')).toBe(false);
    expect(cover.signals.filter(s => s.pedestrian)).toHaveLength(2);
    expect(cover.stops.get(street)).toHaveLength(2);
    expect(buildGroundCover(TILE, GRID, data([street, footway()])).signals).toHaveLength(0);
  });

  it('renders two lower two-lens heads, with one vehicle stop on a reverse one-way road', () => {
    const oneway = { ...street, tags: { highway: 'secondary', oneway: '-1' } };
    const town = data([oneway], [], [crossing({ crossing: 'traffic_signals' })]);
    const { opts, cover } = osmMeshOf(town, () => 0);
    const mesh = buildOsmMesh({ ...opts, cover });
    expect(cover.stops.get(oneway)).toMatchObject([{ dir: -1 }]);
    const walk = cover.signals.find(s => s.pedestrian)!;
    const heights = [];
    for (let i = 0; i < mesh.lampPosts.length; i += TREE_STRIDE) {
      if (mesh.lampPosts[i + 5] === INSTANCE.SIGNAL) heights.push(mesh.lampPosts[i + 3]);
    }
    expect(heights.filter(h => h === Math.fround(WALK_SCALE))).toHaveLength(2);
    expect(mesh.ramps.filter(r => r === LENS_RGB.DARK)).toHaveLength(7 * LENS_VERTICES);
    expect(mesh.signals).toHaveLength(3 * SIGNAL_STRIDE);
    const aspects = new Uint8Array(3);
    for (let t = 0; t < walk.cycle; t++) {
      signalAspects(mesh.signals, t + walk.start, 12, 0, aspects);
      for (let k = 0; k < 3; k++) {
        const pedestrian = mesh.signals[k * SIGNAL_STRIDE + 8] === 1;
        if (pedestrian) expect(aspects[k]).toBe(t < walk.green ? LENS.GREEN : LENS.RED);
        else if (t < walk.green) expect(aspects[k]).toBe(LENS.RED);
      }
    }
  });
});
