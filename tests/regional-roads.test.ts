import { describe, expect, it } from 'vitest';
import { ROAD_EDGE, ZEBRA_WHITE, ZEBRA_YELLOW } from '../src/engine/palette';
import { buildGroundCover } from '../src/world/ground-cover';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { LENS, SIGNAL, signalAspect, signalPlan } from '../src/world/traffic-signals';
import { roadRulesForArchive } from '../tiles/road-rules';
import { data, GRID, M, osmMeshOf, road, TILE } from './roads-helpers';

const ru = roadRulesForArchive('central-fed-district-261215.pmtiles')!;
const tr = roadRulesForArchive('turkey-261220.pmtiles')!;
const us = roadRulesForArchive('us-california.pmtiles')!;

describe('regional road rules', () => {
  it('generates defaults for dated extracts and only sets paint for the US', () => {
    expect(ru).toEqual(roadRulesForArchive('russia.pmtiles'));
    expect(tr).toEqual(roadRulesForArchive('turkey-latest.pmtiles'));
    expect(us).toEqual({ markingColor: 'yellow' });
    expect(roadRulesForArchive('austria-261215.pmtiles')).toBeUndefined();
  });

  const x = 32 - 18 * M;
  const ew = road({ highway: 'secondary' }, [[8, 32], [x, 32], [32, 32], [56, 32]]);
  const ns = road({ highway: 'tertiary' }, [[32, 8], [32, x], [32, 32], [32, 56]]);
  const light = { at: ew.points[2], tags: { highway: 'traffic_signals', 'traffic_signals:cycle_time': '90' } };
  const crossings = [ew, ns].map(line => ({ at: line.points[1], tags: { highway: 'crossing' } }));
  const town = data([ew, ns], [], [light, ...crossings]);

  it.each([['RU', ru], ['TR', tr]] as const)('coordinates both walk axes with vehicle lights and stops in %s', (country, roadRules) => {
    const { signals, stops } = buildGroundCover(TILE, GRID, { ...town, roadRules });
    const walks = signals.filter(s => s.pedestrian), vehicles = signals.filter(s => !s.pedestrian);
    expect(walks).toHaveLength(4);
    expect(vehicles).toHaveLength(4);
    expect(new Set(walks.map(w => w.start)).size).toBe(country === 'RU' ? 2 : 1);
    for (const v of vehicles) {
      const line = Math.abs(v.facing[0]) > 0.9 ? ew : ns;
      const dir = v.facing[0] + v.facing[1] < 0 ? 1 : -1;
      expect(stops.get(line)?.find(s => s.dir === dir)).toMatchObject({ start: v.start, green: v.green, cycle: 90 });
      for (const w of walks) {
        const parallel = Math.abs(w.facing[0] * v.facing[0] + w.facing[1] * v.facing[1]) > 0.9;
        if (country === 'RU' && parallel) expect(w).toMatchObject({ start: v.start, green: v.green, cycle: v.cycle });
        else for (let t = w.start; t < w.start + w.green; t++) expect(signalAspect(v, t, 12)).toBe(LENS.RED);
      }
    }
    if (country === 'RU') expect(vehicles.reduce((s, v) => s + v.green / 2, 0))
      .toBe(90 - 2 * (SIGNAL.YELLOW_S + SIGNAL.ALL_RED_S + SIGNAL.RED_YELLOW_S));
  });

  it('reserves a walk when there is no compatible phase or a fixed green is too short', () => {
    const { vehicles, walks } = signalPlan([{ facing: [1, 0], lanes: 1, prio: 5, tags: {} }], 'one', false,
      { 'traffic_signals:green': '8' }, { parallel: [{ normal: [0, 1], width: 10 }, { normal: [1, 0], width: 20 }] });
    expect(walks[0]).toEqual(walks[1]);
    expect(walks[0].green).toBe(20);
    for (let t = walks[0].start; t < walks[0].start + 20; t++) expect(signalAspect(vehicles[0], t, 12)).toBe(LENS.RED);
  });

  it('keeps enough time for a wide crossing even on a lightly used parallel street', () => {
    const { vehicles, walks } = signalPlan([
      { facing: [1, 0], lanes: 4, prio: 8, tags: {} },
      { facing: [0, 1], lanes: 1, prio: 1, tags: {} },
    ], 'wide', false, { 'traffic_signals:cycle': '55' }, { parallel: [{ normal: [0, -1], width: 30 }] });
    expect(walks[0]).toMatchObject({ ...vehicles[1], cycle: 55 });
    expect(walks[0].green).toBeGreaterThanOrEqual(28);
  });

  it('applies regional defaults only to inferred priority signs', () => {
    const side = road(ns.tags, [[32, 32], [32, 32 + 20 * M], [32, 56]]);
    const kinds = (roadRules: typeof ru, highway?: string) => buildGroundCover(TILE, GRID, {
      ...data([ew, side], [], highway ? [{ at: side.points[1], tags: { highway } }] : []), roadRules,
    }).signs.map(s => s.kind).sort();
    expect(kinds(ru)).toEqual(['giveWay', 'priority', 'priority']);
    expect(kinds(tr)).toEqual(['stop']);
    expect(kinds(tr, 'give_way')).toEqual(['giveWay']);
    expect(kinds(ru, 'stop')).toEqual(['priority', 'priority', 'stop']);
  });

  it('alternates white and yellow zebra stripes in Russia and Turkey', () => {
    const stripes = (roadRules: typeof ru) => {
      const { shapes } = buildGroundCover(TILE, GRID, { ...data([ew], [], [crossings[0]]), roadRules });
      return shapes.filter(s => s.kind === 'zebra')
        .flatMap(s => s.outline.map(ring => ({ y: ring[0][1], paint: s.paint })))
        .sort((a, b) => a.y - b.y).map(s => s.paint);
    };
    const russian = stripes(ru);
    expect(russian.length).toBeGreaterThan(2);
    expect(russian).toEqual(russian.map((_, i) => i % 2 ? ZEBRA_YELLOW : ZEBRA_WHITE));
    expect(stripes(tr)).toEqual(russian);
    expect(stripes(us)).toEqual(russian.map(() => ZEBRA_YELLOW));
    expect(stripes({ ...tr, zebraColor: 'white' })).toEqual(russian.map(() => ZEBRA_WHITE));
  });

  it('colours lines and arrows without changing packed lane and junction flags', () => {
    const main = { ...ew, tags: { highway: 'primary' } };
    const codes = (roadRules: typeof ru, color: number) => {
      const input = { ...data([main, ns]), roadRules };
      const { cover, opts } = osmMeshOf(input, () => 0);
      expect(cover.shapes.filter(s => s.kind === 'zebra').map(s => s.paint)).toEqual([color]);
      const { roadAttrs } = buildOsmMesh({ ...opts, cover });
      const packed = [];
      for (let i = 0; i < roadAttrs.length; i += 5) if (roadAttrs[i + 2] <= ROAD_EDGE) packed.push(roadAttrs[i + 4]);
      expect(packed.length).toBeGreaterThan(0);
      return packed;
    };
    const white = codes(ru, ZEBRA_WHITE);
    expect(white.every(n => n > 0)).toBe(true);
    expect(codes(tr, ZEBRA_WHITE)).toEqual(white);
    expect(codes(us, ZEBRA_YELLOW)).toEqual(white.map(n => -n));
  });
});
