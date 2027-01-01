import { describe, expect, it } from 'vitest';
import type { LonLat, OsmArea, OsmLine } from '../src/world/osm-types';
import { buildRoadLevels, CANAL_CLEAR_M, FORK_GRADE_MAX, LEVEL_M, LIFT_EPS_M, LIFT_GRADE, LIFT_REACH_M, PATH_CROSSING_CLEAR_M, STREAM_CLEAR_M, WATER_CLEAR_M } from '../src/world/road-levels';

/** points are given in metres (x east, y north) and stored as "degrees" of 1e-5 */
const P = (x: number, y: number): LonLat => [x / 1e5, y / 1e5];
const xz = ([lon, lat]: LonLat): [number, number] => [lon * 1e5, -lat * 1e5];
const way = (tags: Record<string, string>, ...pts: [number, number][]): OsmLine => ({ tags, points: pts.map(([x, y]) => P(x, y)) });
const levels = (lines: OsmLine[], areas: OsmArea[] = []) => buildRoadLevels(lines, areas, xz);

const BRIDGE = { highway: 'primary', bridge: 'yes', layer: '1' };
/** half the width of the secondary road under the bridges below */
const LOWER_HALF = 5.5;
const lowerRoad = (x: number, tags: Record<string, string> = { highway: 'secondary' }) => way(tags, [x, -100], [x, 100]);

describe('road levels', () => {
  it('keeps a fork cap at the endpoint when network metres slightly exceed projected metres', () => {
    const trail = way({ highway: 'footway' }, [-10, 0], [0, 0], [60, 0]);
    const link = way({ highway: 'footway' }, [0, 0], [3, 0.45]);
    const span = way({ highway: 'footway', bridge: 'yes' }, [3, 0.45], [55, 8.25]);
    const l = levels([trail, link, span, lowerRoad(49)]);
    const end = Math.hypot(3, 0.45);
    expect(l.maxLift(span)).toBeGreaterThan(5);
    expect(l.liftAt(link, end)).toBeCloseTo(l.liftAt(span, 0), 6);
    expect(l.liftAt(link, end + 0.00008)).toBeCloseTo(l.liftAt(span, 0), 6);
  });

  it.each(['0', '1', '3'])('keeps the walkway on layer %s level up to its stairs and the covered sidewalk below', (layer) => {
    const street = lowerRoad(0);
    const span = way({ highway: 'footway', bridge: 'yes', layer: '1' }, [-8, 0], [7, 0], [9, 0]);
    const under = way({ highway: 'footway', covered: 'yes', layer: '-1' }, [7, -40], [7, 0], [7, 40]);
    const walk = way({ highway: 'footway', layer }, [9, 0], [14, 0]);
    const stairs = way({ highway: 'steps' }, [14, 0], [14, 15]);
    const l = levels([street, span, under, walk, stairs]);
    expect(l.maxLift(under)).toBe(0);
    expect(l.liftAt(walk, 5)).toBeGreaterThan(5);
    expect(l.liftAt(stairs, 15)).toBe(0);
  });

  it('no bridge, no lift', () => {
    const a = way({ highway: 'primary' }, [0, 0], [400, 0]), b = lowerRoad(200);
    const l = levels([a, b]);
    expect(l.maxLift(a)).toBe(0);
    expect(l.maxLift(b)).toBe(0);
  });

  it('a bridge over a road is LEVEL_M up at the crossing', () => {
    const bridge = way(BRIDGE, [0, 0], [400, 0]), lower = lowerRoad(200);
    const l = levels([bridge, lower]);
    expect(l.liftAt(bridge, 200)).toBeCloseTo(LEVEL_M, 2);
    expect(l.liftAt(bridge, 200 + LOWER_HALF)).toBeCloseTo(LEVEL_M, 2);
    expect(Math.abs(l.liftAt(bridge, 250) - (LEVEL_M - LIFT_GRADE * (50 - LOWER_HALF)))).toBeLessThan(0.05);
    expect(l.liftAt(bridge, 0)).toBe(0);
    expect(l.maxLift(lower)).toBe(0);
    expect(l.maxLift(bridge)).toBeCloseTo(LEVEL_M, 2);
  });

  it('the approach carries the lift onto the next way', () => {
    const west = way({ highway: 'primary' }, [-20, 0], [180, 0]);
    const bridge = way(BRIDGE, [180, 0], [220, 0]);
    const east = way({ highway: 'primary' }, [220, 0], [420, 0]);
    const l = levels([west, bridge, east, lowerRoad(200)]);
    expect(l.liftAt(west, 190)).toBeGreaterThan(3);
    expect(l.liftAt(west, 190)).toBeLessThan(LEVEL_M);
    expect(l.liftAt(west, 100)).toBe(0);
    expect(l.liftAt(west, 200)).toBeCloseTo(l.liftAt(bridge, 0), 6);
    expect(l.liftAt(east, 0)).toBeCloseTo(l.liftAt(bridge, 40), 6);
    expect(l.liftAt(east, 10)).toBeCloseTo(l.liftAt(west, 190), 6);
  });

  it('water: 4 m over a river, 2 m over a canal, 1.5 m over a stream, none over a ditch', () => {
    const over = (tags: Record<string, string>) => {
      const bridge = way(BRIDGE, [0, 0], [400, 0]);
      return levels([bridge, way(tags, [200, -100], [200, 100])]).maxLift(bridge);
    };
    expect(over({ waterway: 'river' })).toBeCloseTo(WATER_CLEAR_M, 2);
    expect(over({ waterway: 'canal' })).toBeCloseTo(CANAL_CLEAR_M, 2);
    expect(over({ waterway: 'stream' })).toBeCloseTo(STREAM_CLEAR_M, 2);
    expect(over({ waterway: 'ditch' })).toBe(0);
  });

  it('water area: held across the whole span', () => {
    const bridge = way(BRIDGE, [0, 0], [600, 0]);
    const lake: OsmArea = { tags: { natural: 'water' }, rings: [[P(200, -80), P(400, -80), P(400, 80), P(200, 80), P(200, -80)]] };
    const l = levels([bridge], [lake]);
    expect(l.liftAt(bridge, 300)).toBeGreaterThanOrEqual(3.5);
    expect(l.liftAt(bridge, 200)).toBeCloseTo(WATER_CLEAR_M, 2);
    expect(l.liftAt(bridge, 100)).toBe(0);
  });

  it.each([['2', '1'], ['5', '3']])('uses the lower deck height at a crossing of layers %s and %s', (above, below) => {
    const top = way({ ...BRIDGE, layer: above }, [0, 0], [400, 0]);
    const lower = lowerRoad(200, { highway: 'secondary', bridge: 'yes', layer: below });
    expect(levels([top, lower]).liftAt(top, 200)).toBeCloseTo(LEVEL_M, 2);
    const street = way({ highway: 'primary' }, [150, 0], [250, 0]);
    const l = levels([top, lower, street]);
    expect(l.liftAt(top, 200)).toBeCloseTo(2 * LEVEL_M, 2);
    expect(l.maxLift(lower)).toBeCloseTo(LEVEL_M, 2);
    const river = way({ waterway: 'river' }, [150, 0], [250, 0]);
    expect(levels([top, lower, river]).liftAt(top, 200)).toBeCloseTo(WATER_CLEAR_M + LEVEL_M, 2);
  });

  it('steeper past 12 m so the reach stays LIFT_REACH_M', () => {
    const top = way({ ...BRIDGE, layer: '3' }, [0, 0], [800, 0]);
    const lower = lowerRoad(400, { highway: 'secondary', bridge: 'yes', layer: '2' });
    const bottom = way({ ...BRIDGE, highway: 'secondary' }, [350, 0], [450, 0]);
    const l = levels([top, lower, bottom, lowerRoad(400)]);
    expect(l.liftAt(top, 400)).toBeCloseTo(3 * LEVEL_M, 2);
    expect(l.liftAt(top, 400 + LOWER_HALF + (2 * LEVEL_M * LIFT_REACH_M) / (3 * LEVEL_M))).toBeCloseTo(LEVEL_M, 1);
    expect(l.liftAt(top, 400 + LOWER_HALF + LIFT_REACH_M)).toBeCloseTo(0, 6);
    expect(l.liftAt(top, 400 + LOWER_HALF + LIFT_REACH_M + 20)).toBe(0);
  });

  it('a way cut into pieces lifts like the whole way', () => {
    const whole = way(BRIDGE, [0, 0], [130, 0], [270, 0], [400, 0]);
    const pieces = [way(BRIDGE, [0, 0], [130, 0]), way(BRIDGE, [130, 0], [270, 0]), way(BRIDGE, [270, 0], [400, 0])];
    const a = levels([whole, lowerRoad(200)]), b = levels([...pieces, lowerRoad(200)]);
    for (const [piece, start] of [[0, 0], [1, 130], [2, 270]] as const) {
      for (const d of [0, 40, 70, 100, 130]) {
        expect(b.liftAt(pieces[piece], d)).toBeCloseTo(a.liftAt(whole, start + d), 6);
      }
    }
  });

  it('a junction on the bridge asks for nothing', () => {
    const bridge = way(BRIDGE, [0, 0], [200, 0], [400, 0]);
    const joining = way({ highway: 'secondary' }, [200, 0], [200, 100]);
    expect(levels([bridge, joining]).maxLift(bridge)).toBe(0);
  });

  it('tunnels, stairs, ditches and piped water under a bridge ask for nothing', () => {
    for (const tags of [
      { highway: 'secondary', tunnel: 'yes', layer: '-1' }, { highway: 'steps' },
      { waterway: 'drain' }, { waterway: 'stream', tunnel: 'culvert' }, { waterway: 'river', location: 'underground' },
    ] as Record<string, string>[]) {
      const bridge = way(BRIDGE, [0, 0], [400, 0]);
      expect(levels([bridge, way(tags, [200, -100], [200, 100])]).maxLift(bridge), JSON.stringify(tags)).toBe(0);
    }
  });

  it('keeps a ground path below a road bridge near the end of its span', () => {
    const bridge = way({ highway: 'trunk_link', bridge: 'yes', layer: '2' }, [0, 0], [212, 0]);
    const approach = way({ highway: 'trunk_link' }, [212, 0], [280, 0]);
    const path = way({ highway: 'path' }, [190, -15], [210, 15]);
    const l = levels([bridge, approach, path]);
    expect(l.liftAt(bridge, 200)).toBeCloseTo(PATH_CROSSING_CLEAR_M, 2);
    expect(l.liftAt(bridge, 212)).toBeCloseTo(l.liftAt(approach, 0), 6);
    expect(l.maxLift(path)).toBe(0);
  });

  it('ignores same-layer paths and ground paths below footbridges', () => {
    const roadBridge = way(BRIDGE, [0, 0], [400, 0]);
    const footBridge = way({ highway: 'footway', bridge: 'yes', layer: '1' }, [0, 0], [400, 0]);
    const path = lowerRoad(200, { highway: 'footway' });
    const sameLayer = lowerRoad(200, { highway: 'cycleway', layer: '1' });
    expect(levels([roadBridge, sameLayer]).maxLift(roadBridge)).toBe(0);
    expect(levels([footBridge, path]).maxLift(footBridge)).toBe(0);
  });

  it('roads of the same or a higher level under a bridge ask for nothing', () => {
    const bridge = way(BRIDGE, [0, 0], [400, 0]);
    expect(levels([bridge, lowerRoad(200, { highway: 'secondary', bridge: 'yes', layer: '1' })]).maxLift(bridge)).toBe(0);
    expect(levels([bridge, lowerRoad(200, { highway: 'secondary', layer: '2' })]).maxLift(bridge)).toBe(0);
  });

  it('survives repeated points and closed ways', () => {
    const repeated = way(BRIDGE, [0, 0], [100, 0], [100, 0], [400, 0]);
    const ring = way({ ...BRIDGE, junction: 'roundabout' }, [150, -50], [250, -50], [250, 50], [150, 50], [150, -50]);
    const lower = way({ highway: 'secondary' }, [0, -20], [400, -20.5]);
    const l = levels([repeated, ring, lower, lowerRoad(200)]);
    for (const line of [repeated, ring]) {
      for (let d = -10; d <= 420; d += 7) expect(Number.isFinite(l.liftAt(line, d))).toBe(true);
    }
    expect(l.maxLift(repeated)).toBeCloseTo(LEVEL_M, 2);
    expect(l.maxLift(ring)).toBeCloseTo(LEVEL_M, 2);
    expect(l.liftAt({ tags: {}, points: [] }, 5)).toBe(0);
  });

  it('paths bridge too', () => {
    const foot = way({ highway: 'footway', bridge: 'yes', layer: '1' }, [0, 0], [400, 0]);
    expect(levels([foot, lowerRoad(200, { highway: 'primary' })]).maxLift(foot)).toBeCloseTo(LEVEL_M, 2);
  });

  it('rails: over a road and under one', () => {
    const rail = way({ railway: 'rail', bridge: 'yes', layer: '1' }, [0, 0], [400, 0]);
    expect(levels([rail, lowerRoad(200)]).maxLift(rail)).toBeCloseTo(LEVEL_M, 2);
    const bridge = way(BRIDGE, [0, 0], [400, 0]);
    expect(levels([bridge, way({ railway: 'rail' }, [200, -100], [200, 100])]).maxLift(bridge)).toBeCloseTo(LEVEL_M, 2);
  });

  it('steps and paths do not carry a road\'s lift down to the road under the bridge', () => {
    const bridge = way(BRIDGE, [0, 0], [185, 0], [400, 0]);
    const lower = way({ highway: 'secondary' }, [200, -100], [200, -15], [200, 100]);
    const steps = way({ highway: 'steps' }, [185, 0], [200, -15]);
    const l = levels([bridge, lower, steps]);
    expect(l.maxLift(bridge)).toBeCloseTo(LEVEL_M, 2);
    expect(l.maxLift(lower)).toBe(0);
    expect(l.maxLift(steps)).toBe(0);
  });

  it('a footbridge lifts the paths that join it, not the roads', () => {
    const foot = way({ highway: 'footway', bridge: 'yes', layer: '1' }, [180, 0], [220, 0]);
    const path = way({ highway: 'footway' }, [100, 0], [180, 0]);
    const street = way({ highway: 'residential' }, [220, 0], [300, 0]);
    const l = levels([foot, path, street, lowerRoad(200, { highway: 'primary' })]);
    expect(l.liftAt(path, 80)).toBeGreaterThan(4);
    expect(l.maxLift(street)).toBe(0);
  });

  it('roads and railways do not carry each other\'s lift over a level crossing', () => {
    const bridge = way(BRIDGE, [0, 0], [170, 0], [400, 0]);
    const rail = way({ railway: 'rail' }, [170, -100], [170, 0], [170, 100]);
    const l = levels([bridge, rail, lowerRoad(200)]);
    expect(l.liftAt(bridge, 170)).toBeGreaterThan(3);
    expect(l.maxLift(rail)).toBe(0);
  });

  it('a bridge holds its height between two crossings near each other', () => {
    const bridge = way(BRIDGE, [0, 0], [600, 0]);
    const l = levels([bridge, lowerRoad(200), lowerRoad(270)]);
    for (let d = 200; d <= 270; d += 10) expect(l.liftAt(bridge, d), `at ${d}`).toBeGreaterThan(LEVEL_M - 0.01);
    // past the last crossing it comes down at the grade as ever
    expect(Math.abs(l.liftAt(bridge, 320) - (LEVEL_M - LIFT_GRADE * (50 - LOWER_HALF)))).toBeLessThan(0.05);
  });

  it('held across the ways a bridge is split into, and sloping evenly between unlike crossings', () => {
    const a = way(BRIDGE, [0, 0], [250, 0]), b = way(BRIDGE, [250, 0], [600, 0]);
    const river = way({ waterway: 'river', width: '2' }, [300, -100], [300, 100]);
    const l = levels([a, b, lowerRoad(240), river]);
    // 6 m over the road and level on to the bridge's next vertex (250), 4 m at the river's near
    // bank (299): even in between
    const at = (d: number) => (d <= 250 ? l.liftAt(a, d) : l.liftAt(b, d - 250));
    const even = (d: number) => (d <= 250 ? LEVEL_M : LEVEL_M + ((WATER_CLEAR_M - LEVEL_M) * (d - 250)) / (299 - 250));
    // (the far bank's ask, 2 m on, bends the last metres by up to 0.07 m)
    for (const d of [245, 250, 265, 280, 299]) expect(Math.abs(at(d) - even(d)), `at ${d}`).toBeLessThan(0.1);
    expect(l.liftAt(a, 250)).toBeCloseTo(l.liftAt(b, 0), 6);
  });

  it('a short bridge is level from end to end: the approaches do the climbing', () => {
    const west = way({ highway: 'primary' }, [-100, 0], [180, 0]);
    const bridge = way(BRIDGE, [180, 0], [220, 0]);
    const east = way({ highway: 'primary' }, [220, 0], [500, 0]);
    const l = levels([west, bridge, east, lowerRoad(200)]);
    for (let d = 0; d <= 40; d += 10) expect(l.liftAt(bridge, d), `at ${d}`).toBeCloseTo(LEVEL_M, 2);
    expect(l.liftAt(west, 280 - 25)).toBeCloseTo(LEVEL_M - LIFT_GRADE * 25, 2);
    // the level stretch and the fall after it stay within the reach
    expect(l.liftAt(east, LEVEL_M / LIFT_GRADE)).toBe(0);
    expect(220 - 205.5 + LEVEL_M / LIFT_GRADE).toBeLessThanOrEqual(LIFT_REACH_M);
  });

  it('a long bridge is level only as far as the reach allows', () => {
    const bridge = way(BRIDGE, [0, 0], [100, 0], [300, 0], [400, 0]);
    const l = levels([bridge, lowerRoad(200)]);
    // its ends are 200 m from the crossing: beyond what a tile by them could see
    expect(l.liftAt(bridge, 0)).toBe(0);
    expect(l.liftAt(bridge, 100)).toBeLessThan(1);
  });

  it('a higher bridge has less room to stay level (the fall takes more of the reach)', () => {
    const west = way({ highway: 'primary' }, [-100, 0], [140, 0]);
    const top = way({ ...BRIDGE, layer: '2' }, [140, 0], [270, 0]);
    const street = way({ highway: 'primary' }, [150, 0], [250, 0]);
    const l = levels([west, top, lowerRoad(200, { highway: 'secondary', bridge: 'yes', layer: '1' }), street]);
    expect(l.liftAt(top, 60)).toBeCloseTo(2 * LEVEL_M, 2);
    expect(l.liftAt(top, 0)).toBeLessThan(2 * LEVEL_M - 3);
    expect(l.liftAt(west, 240 - 100)).toBe(0);
  });

  it('crossings further apart than the reach are two humps', () => {
    const bridge = way(BRIDGE, [0, 0], [800, 0]);
    const l = levels([bridge, lowerRoad(200), lowerRoad(500)]);
    expect(l.liftAt(bridge, 350)).toBe(0);
  });

  it('nothing is held along a road that is not a bridge', () => {
    const west = way(BRIDGE, [0, 0], [210, 0]), mid = way({ highway: 'primary' }, [210, 0], [310, 0]), east = way(BRIDGE, [310, 0], [600, 0]);
    const l = levels([west, mid, east, lowerRoad(200), lowerRoad(320)]);
    expect(l.liftAt(mid, 50)).toBeLessThan(LEVEL_M - 2);
  });

  it('liftNear: by the tags object and a point beside the way', () => {
    const bridge = way(BRIDGE, [0, 0], [400, 0]);
    const l = levels([bridge, lowerRoad(200)]);
    expect(l.liftNear(bridge.tags, 200, 3)).toBeCloseTo(LEVEL_M, 2);
    expect(l.liftNear(bridge.tags, 250, -4)).toBeCloseTo(l.liftAt(bridge, 250), 6);
    expect(l.liftNear({ highway: 'primary' }, 200, 0)).toBe(0);
  });
});

describe('clearance between the roads’ own heights', () => {
  const bridge = way(BRIDGE, [0, 0], [400, 0]), under = lowerRoad(200);
  it('reaches 90 m along the roads', () => { expect(LIFT_REACH_M).toBe(90); });
  it('lifts a bridge by what is left to the clearance over the road under it', () => {
    // the bridge's own height 3 m over the lower road's at the crossing: 3 m more makes LEVEL_M
    const l = buildRoadLevels([bridge, under], [], xz, { height: (line) => (line === bridge ? 503 : 500) });
    expect(l.maxLift(bridge)).toBeCloseTo(LEVEL_M - 3, 2);
  });
  it('lifts nothing where the bridge already clears the road under it', () => {
    const l = buildRoadLevels([bridge, under], [], xz, { height: (line) => (line === bridge ? 510 : 500) });
    expect(l.maxLift(bridge)).toBeLessThan(LIFT_EPS_M);
  });
  it('reads the heights where the two cross', () => {
    // the lower road climbs north at 10 %: at the crossing (100 m from its start) it is at 510
    const l = buildRoadLevels([bridge, under], [], xz, { height: (line, d) => (line === bridge ? 500 : 500 + 0.1 * d) });
    expect(l.liftAt(bridge, 200)).toBeCloseTo(10 + LEVEL_M, 1);
  });
  it('lifts as before without heights, or where a height is missing', () => {
    expect(buildRoadLevels([bridge, under], [], xz).maxLift(bridge)).toBeCloseTo(LEVEL_M, 2);
    expect(buildRoadLevels([bridge, under], [], xz, { height: () => NaN }).maxLift(bridge)).toBeCloseTo(LEVEL_M, 2);
  });
});

describe('a bridge over a river with the roads’ and the river’s own heights', () => {
  const bridge = way(BRIDGE, [0, 0], [400, 0]), river = way({ waterway: 'river' }, [200, -100], [200, 100]);
  it('uses the channel level across its mapped water polygon, including across bridge segments', () => {
    const deck = way(BRIDGE, [170, 0], [190, 0], [230, 0]);
    const area: OsmArea = { tags: { natural: 'water' }, rings: [[[180, -20], [220, -20], [220, 20], [180, 20]]] };
    const l = buildRoadLevels([deck, river], [area], xz, { height: (line) => line === river ? 496 : 499 });
    expect(l.maxLift(deck)).toBeCloseTo(1, 6);
    expect(l.liftAt(deck, 15)).toBeCloseTo(1, 6);
  });
  it('clears the river’s own level, not the ground', () => {
    // the river at 495 (its bed pulled down to the water), the bridge's own height 500: 4 m over the water is 1 m under it
    const l = buildRoadLevels([bridge, river], [], xz, { height: (line) => (line === bridge ? 500 : 495) });
    expect(l.maxLift(bridge)).toBeLessThan(LIFT_EPS_M);
    const high = buildRoadLevels([bridge, river], [], xz, { height: (line) => (line === bridge ? 497 : 495) });
    expect(high.maxLift(bridge)).toBeCloseTo(WATER_CLEAR_M - 2, 2);
  });
});

describe('a bridge over nothing that the levels know of', () => {
  it('does not lift a bridge or its approach just because of a layer tag', () => {
    const approach = way({ highway: 'residential' }, [-100, 0], [0, 0]);
    for (const layer of [undefined, '-1', '0', '1', '3']) {
      const span = way({ highway: 'primary', bridge: 'yes', ...(layer === undefined ? {} : { layer }) }, [0, 0], [30, 0]);
      const l = levels([approach, span]);
      expect(l.maxLift(span)).toBe(0);
      expect(l.maxLift(approach)).toBe(0);
    }
  });

  it('keeps a rising fork continuous at a nearby side road with unevenly spaced samples', () => {
    const street = { highway: 'tertiary', lanes: '2', oneway: 'yes' };
    const bridge = { ...street, bridge: 'yes', layer: '1' };
    const trunk = way(street, [-100, 0], [0, 0]);
    const southApproach = way(street, [0, 0], [9, -2.7], [35, -13]);
    const northApproach = way(street, [24, 0], [7, 0], [0, 0]);
    const continuation = way(street, [50, 0], [24, 0]);
    const sideRoad = way({ highway: 'tertiary_link' }, [24, 0], [17, 7], [0, 14], [-100, 20]);
    const southDeck = way(bridge, [35, -13], [45, -16], [160, -16]);
    const northDeck = way(bridge, [50, 0], [160, 0]);
    const crossing = way({ highway: 'secondary' }, [61, -50], [105, 50]);
    const l = levels([trunk, southApproach, northApproach, continuation, sideRoad, southDeck, northDeck, crossing]);

    const height = l.liftAt(sideRoad, 0);
    expect(height).toBeGreaterThan(1);
    expect(l.liftAt(northApproach, 0)).toBeCloseTo(height, 6);
    expect(l.liftAt(continuation, 26)).toBeCloseTo(height, 6);
  });

  it('a fork\'s branches start in its plane: the one climbing to a bridge only once clear of the other', () => {
    // a railway from the west forks at x = 0: one branch on east over a road at x = 55 (a bridge),
    // the other leaving it at 10° on the ground. The first climbed from the fork itself, its deck
    // sloping up beside and over the other
    const rail = { railway: 'rail' }, bridge = { railway: 'rail', bridge: 'viaduct', layer: '1' };
    const trunk = way(rail, [-200, 0], [0, 0]);
    const climbs = way(rail, [0, 0], [30, 0]), deck = way(bridge, [30, 0], [80, 0]), on = way(rail, [80, 0], [300, 0]);
    const t = (10 * Math.PI) / 180;
    const leaves = way(rail, [0, 0], [200 * Math.cos(t), 200 * Math.sin(t)]);
    const l = levels([trunk, climbs, deck, on, leaves, lowerRoad(55)]);
    // the bridge as asked over the road
    expect(l.liftAt(deck, 25)).toBeCloseTo(LEVEL_M, 2);
    // one plane at the fork, both branches in it while beside each other (their 1.5 m halves part
    // past x ≈ 17)
    const fork = l.liftAt(trunk, 200);
    expect(l.liftAt(climbs, 0)).toBeCloseTo(fork, 6);
    for (let d = 0; d <= 15; d += 5) {
      expect(l.liftAt(climbs, d)).toBeCloseTo(fork, 6);
      expect(l.liftAt(leaves, d)).toBeCloseTo(fork, 6);
    }
    // then the one up to the bridge, at most FORK_GRADE_MAX, on onto it without a step; the other down
    let last = l.liftAt(climbs, 15);
    for (let d = 20; d <= 30; d += 5) {
      const v = l.liftAt(climbs, d);
      expect(v).toBeGreaterThanOrEqual(last - 1e-9);
      expect(v - last).toBeLessThanOrEqual(FORK_GRADE_MAX * 5 + 1e-6);
      last = v;
    }
    expect(l.liftAt(deck, 0)).toBeCloseTo(last, 6);
    for (let d = 0; d < 20; d += 5) expect(l.liftAt(deck, d + 5) - l.liftAt(deck, d)).toBeLessThanOrEqual(FORK_GRADE_MAX * 5 + 1e-6);
    expect(l.liftAt(leaves, 60)).toBeLessThan(fork);
  });

  it('descends bridge-tagged staircases at path grade without holding full deck height onto ground sidewalks', () => {
    const rail = way({ railway: 'rail' }, [132, -50], [132, 50]);
    const span = way({ highway: 'cycleway', bridge: 'yes', layer: '1' }, [100, 0], [140, 0]);
    const landing = way({ highway: 'footway', bridge: 'yes', layer: '1' }, [141.5, 0], [140, 0]);
    const steps = way({ highway: 'steps', bridge: 'yes', layer: '1' }, [149.5, 0], [141.5, 0]);
    const groundLink = way({ highway: 'footway' }, [151.8, 0], [149.5, 0]);
    const sidewalk = way({ highway: 'footway', footway: 'sidewalk' }, [151.8, -20], [151.8, 0], [151.8, 20]);
    const l = levels([rail, span, landing, steps, groundLink, sidewalk]);
    expect(l.liftAt(landing, 0)).toBeCloseTo(LEVEL_M, 2);
    expect(l.liftAt(steps, 8)).toBeCloseTo(LEVEL_M, 2);
    expect(l.liftAt(steps, 0)).toBe(0);
    expect(l.maxLift(groundLink)).toBe(0);
    expect(l.maxLift(sidewalk)).toBe(0);
  });

  it('still lifts bridge-tagged steps that themselves cross a railway', () => {
    const rail = way({ railway: 'rail' }, [100, -50], [100, 50]);
    const steps = way({ highway: 'steps', bridge: 'yes', layer: '1' }, [85, 0], [115, 0]);
    const l = levels([rail, steps]);
    expect(l.liftAt(steps, 15)).toBeCloseTo(LEVEL_M, 2);
  });
});
