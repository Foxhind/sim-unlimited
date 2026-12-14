/**
 * Lane arrows and road signs (road-signs.ts; ground-cover paintArrows, placeSigns, buildZebras;
 * osm-mesher placeSigns): the arrows' turns from the tags or from what the junction offers, their
 * places in the lanes short of the stop line; the signs of a junction's approaches and of a
 * pedestrian crossing, their posts and plates in the tile's mesh
 */
import { describe, expect, it } from 'vitest';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { buildGroundCover, ZEBRA_WHITE, type CoverShape, type GroundCover, type RoadSign } from '../src/world/ground-cover';
import { ARROW_GAP_M, arrowTris, defaultTurns, directionalBands, exitTurn, forwardLaneCount, LANE_ARROW, laneBands, SIGN_DETAIL_M, SIGN_MAX_VERTICES, SIGN_RGB, SIGN_SHAPE, SIGN_STRIDE, signFaces, signPlate, SIGN_KINDS, taggedTurns, TURN, turnBits } from '../src/world/road-signs';
import { classifyLine } from '../src/world/way-styles';
import { data, GRID, M, osmMeshOf, road, TILE } from './roads-helpers';

const { LEFT, THROUGH, RIGHT } = TURN;
/** a sign's place about the junction at (32, 32), metres: along its facing and to the facing's left on the map */
const about = (s: RoadSign, cx = 32, cy = 32) => ({
  along: ((s.at[0] - cx) * s.facing[0] + (s.at[1] - cy) * s.facing[1]) / M,
  across: ((s.at[0] - cx) * s.facing[1] - (s.at[1] - cy) * s.facing[0]) / M,
});
/** the arrows' overlay of a cover: white paint that is no crossing's (its source a carriageway with a junction) */
const arrowsOf = (c: GroundCover): CoverShape[] => c.shapes.filter((s) => s.kind === 'zebra' && s.paint === ZEBRA_WHITE && s.tris.length % 6 === 0 && s.outline.every((l) => l.length <= 4));
/** a shape's triangles as their centres, metres east and south of (32, 32) */
const centres = (s: CoverShape): [number, number][] => Array.from({ length: s.tris.length / 6 }, (_, k): [number, number] => {
  const t = s.tris.subarray(6 * k, 6 * k + 6);
  return [((t[0] + t[2] + t[4]) / 3 - 32) / M, ((t[1] + t[3] + t[5]) / 3 - 32) / M];
});

describe('lane arrows: the turns', () => {
  it('reads a lane’s turns from its value', () => {
    expect(turnBits('left')).toBe(LEFT);
    expect(turnBits('through;right')).toBe(THROUGH | RIGHT);
    expect(turnBits('slight_left;through')).toBe(LEFT | THROUGH);
    expect(turnBits('reverse')).toBe(LEFT);
    expect(turnBits('none')).toBe(0);
    expect(turnBits('')).toBe(0);
  });
  it('uses explicit directional counts ahead of a repeated turn list, including asymmetric approaches', () => {
    const turns = { 'turn:lanes:forward': 'through|through|right' };
    expect(forwardLaneCount(turns, 5)).toBe(3);
    expect(forwardLaneCount({ ...turns, 'lanes:backward': '2' }, 4)).toBe(2);
    expect(forwardLaneCount({ ...turns, 'lanes:both_ways': '1' }, 5)).toBeUndefined();
    expect(directionalBands(17.5, 17.5, 5, 3)).toEqual([[-1.75, 1.75], [1.75, 5.25], [5.25, 8.75]]);
    expect(directionalBands(14, 17.5, 5, 3)).toEqual([[0, 3.5], [3.5, 7]]);
  });
  it('takes the lanes of the traffic’s own direction, a one-way road’s plain turn:lanes', () => {
    const two = { 'turn:lanes:forward': 'left|through;right', 'turn:lanes:backward': 'through|right' };
    expect(taggedTurns(two, true, false)).toEqual([LEFT, THROUGH | RIGHT]);
    expect(taggedTurns(two, false, false)).toEqual([THROUGH, RIGHT]);
    expect(taggedTurns({ 'turn:lanes': 'left||right' }, true, true)).toEqual([LEFT, 0, RIGHT]);
    // a two-way road's plain turn:lanes says nothing of either direction; all `none`: nothing to paint
    expect(taggedTurns({ 'turn:lanes': 'left|right' }, true, false)).toBeUndefined();
    expect(taggedTurns({ 'turn:lanes': 'none|none' }, true, true)).toBeUndefined();
    expect(taggedTurns({}, true, true)).toBeUndefined();
  });
  it('tells an exit’s turn from the heading (the map’s y runs south)', () => {
    // heading east: north is on the left, south on the right
    expect(exitTurn([1, 0], [1, 0])).toBe(THROUGH);
    expect(exitTurn([1, 0], [0, -1])).toBe(LEFT);
    expect(exitTurn([1, 0], [0, 1])).toBe(RIGHT);
    expect(exitTurn([1, 0], [-1, 0])).toBe(0);
    expect(exitTurn([0, -1], [1, 0])).toBe(RIGHT);
  });
  it('gives the lanes what the junction offers: turns from the outer lanes, straight on from all', () => {
    expect(defaultTurns(3, LEFT | THROUGH | RIGHT)).toEqual([LEFT | THROUGH, THROUGH, THROUGH | RIGHT]);
    expect(defaultTurns(2, THROUGH | RIGHT)).toEqual([THROUGH, THROUGH | RIGHT]);
    expect(defaultTurns(2, LEFT | RIGHT)).toEqual([LEFT, RIGHT]);
    expect(defaultTurns(2, RIGHT)).toEqual([RIGHT, RIGHT]);
    expect(defaultTurns(2, 0)).toEqual([]);
  });
  it('lays the lanes out as the paint has them, or evenly where the turns are mapped lane by lane', () => {
    // four lanes in all, two a direction, 3.5 m each right of the centre line
    expect(laneBands(14, false, 4)).toEqual([[0, 3.5], [3.5, 7]]);
    // a one-way carriageway: from its left edge
    expect(laneBands(7, true, 2)).toEqual([[-3.5, 0], [0, 3.5]]);
    // five lanes in all: two a direction, the outer one takes the rest of the half
    expect(laneBands(15, false, 5)).toEqual([[0, 3], [3, 7.5]]);
    expect(laneBands(12, false, 2, 3)).toEqual([[0, 2], [2, 4], [4, 6]]);
  });
  it('draws an arrow within its length, its turns to their sides', () => {
    const xs = (t: number) => arrowTris(t).map((p) => p[0]), ys = (t: number) => arrowTris(t).map((p) => p[1]);
    expect(arrowTris(0)).toEqual([]);
    for (const t of [LEFT, THROUGH, RIGHT, LEFT | THROUGH, THROUGH | RIGHT, LEFT | RIGHT, LEFT | THROUGH | RIGHT]) {
      expect(arrowTris(t).length % 3).toBe(0);
      expect(Math.min(...ys(t))).toBe(0);
      expect(Math.max(...ys(t))).toBeLessThanOrEqual(LANE_ARROW.LENGTH);
      // well within a lane: clear of the lines either side of it
      expect(Math.max(...xs(t).map(Math.abs))).toBeLessThanOrEqual(LANE_ARROW.REACH + 1e-9);
    }
    expect(Math.max(...ys(THROUGH))).toBe(LANE_ARROW.LENGTH);
    expect(Math.min(...xs(LEFT))).toBeLessThan(-0.8);
    expect(Math.max(...xs(LEFT))).toBeCloseTo(LANE_ARROW.SHAFT_HALF, 9);
    expect(Math.max(...xs(RIGHT))).toBeGreaterThan(0.8);
    // a mirror image
    expect(xs(LEFT).map((x) => -x).sort()).toEqual(xs(RIGHT).sort());
  });
});

describe('lane arrows on the ground', () => {
  // four lanes each (two a direction), crossing at (32, 32)
  const ew = road({ highway: 'primary' }, [[8, 32], [32, 32], [56, 32]]);
  const ns = road({ highway: 'primary' }, [[32, 8], [32, 32], [32, 56]]);
  it('an approach of two lanes: an arrow in each, short of the stop line, on its traffic’s side of the road', () => {
    const cover = buildGroundCover(TILE, GRID, data([ew, ns]));
    const arrows = arrowsOf(cover);
    expect(arrows).toHaveLength(1);
    expect(arrows[0].overlay).toBe(true);
    const half = classifyLine(ew.tags)!.width / 2;
    // the approach from the west drives east on the southern half: its left lane straight on and
    // left, its right lane straight on and right
    const west = centres(arrows[0]).filter(([x, y]) => x < -half && Math.abs(y) < half);
    expect(west.length).toBe(arrowTris(LEFT | THROUGH).length / 3 + arrowTris(THROUGH | RIGHT).length / 3);
    for (const [x, y] of west) {
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(half);
      // past the other road's edge and the gap, within an arrow's length and the junction's trim
      expect(-x).toBeGreaterThan(half + ARROW_GAP_M);
      expect(-x).toBeLessThan(half + 12 + ARROW_GAP_M + LANE_ARROW.LENGTH);
    }
    // two lanes: the centres of their arrows a lane apart about
    const inner = west.filter(([, y]) => y < half / 2), outer = west.filter(([, y]) => y >= half / 2);
    expect(inner.length).toBeGreaterThan(0);
    expect(outer.length).toBeGreaterThan(0);
    // all four approaches alike
    expect(centres(arrows[0])).toHaveLength(4 * west.length);
    // what holds the road under an arrow is still the carriageway
    const [ax, ay] = west[0];
    expect(cover.shapes[cover.locate(32 + ax * M, 32 + ay * M)].kind).toBe('carriageway');
  });
  it.each([false, true])('continues the right-turn lane onto the link and keeps both through lanes (reversed way: %s)', (reverse) => {
    const dir = reverse ? 'backward' : 'forward';
    const tags = { highway: 'primary', ['turn:lanes:' + dir]: 'through|through|right' };
    const wide = road({ ...tags, lanes: '5' }, [[24, 32], [32, 32]]);
    const through = road({ ...tags, lanes: '4' }, [[32, 32], [38, 32]]);
    const link = road({ highway: 'primary_link', oneway: reverse ? '-1' : 'yes', lanes: '1' }, [[32, 32], [38, 35]]);
    if (reverse) for (const line of [wide, through, link]) line.points.reverse();
    const cover = buildGroundCover(TILE, GRID, data([wide, through, link]));
    const at = (x: number, y: number) => cover.shapes[cover.locate(32 + x * M, 32 + y * M)];
    for (const y of [-7, -3.5, 0, 3.5, 7]) {
      expect(at(-0.1, y).source).toBe(wide);
      expect(at(0.1, y).source).toBe(y === 7 ? link : through);
    }
    const arrows = centres(arrowsOf(cover)[0]);
    expect(arrows).toHaveLength((2 * arrowTris(THROUGH).length + arrowTris(RIGHT).length) / 3);
    for (const [x, y] of arrows) expect(at(x, y).source).toBe(wide);
  });
  it('a single lane each way: no arrows of its own, the mapped ones painted', () => {
    const street = road({ highway: 'tertiary' }, [[8, 32], [32, 32], [56, 32]]);
    const side = road({ highway: 'tertiary' }, [[32, 32], [32, 56]]);
    expect(arrowsOf(buildGroundCover(TILE, GRID, data([street, side])))).toHaveLength(0);
    // the side street's traffic into the junction runs against its drawing direction
    const mapped = road({ highway: 'tertiary', 'turn:lanes:backward': 'left|right' }, [[32, 32], [32, 56]]);
    const arrows = arrowsOf(buildGroundCover(TILE, GRID, data([street, mapped])));
    expect(arrows).toHaveLength(1);
    const cs = centres(arrows[0]);
    expect(cs).toHaveLength(arrowTris(LEFT).length / 3 + arrowTris(RIGHT).length / 3);
    // driving north on the eastern half of the street
    for (const [x, y] of cs) {
      expect(x).toBeGreaterThan(-0.5);
      expect(y).toBeGreaterThan(0);
    }
  });
  it('a one-way road leaving the junction has none; one arriving has them across its whole width', () => {
    const out = road({ highway: 'primary', oneway: 'yes', lanes: '2' }, [[32, 32], [32, 8]]);
    const into = road({ highway: 'primary', oneway: 'yes', lanes: '2' }, [[32, 56], [32, 32]]);
    const cs = centres(arrowsOf(buildGroundCover(TILE, GRID, data([ew, out, into])))[0]);
    const half = classifyLine(ew.tags)!.width / 2;
    expect(cs.filter(([x, y]) => Math.abs(x) < 4 && y < -half)).toHaveLength(0);
    const south = cs.filter(([x, y]) => Math.abs(x) < 4 && y > half);
    expect(south.some(([x]) => x < -0.5)).toBe(true);
    expect(south.some(([x]) => x > 0.5)).toBe(true);
  });
});

describe('road signs', () => {
  const ew = road({ highway: 'secondary' }, [[8, 32], [32, 32], [56, 32]]);
  const street = road({ highway: 'tertiary' }, [[32, 32], [32, 56]]);
  const half = classifyLine(ew.tags)!.width / 2;
  it('every plate is a convex face with something drawn inside it', () => {
    for (const kind of SIGN_KINDS) {
      const p = signPlate(kind);
      expect(p.face.length).toBeGreaterThanOrEqual(3);
      const r = Math.max(...p.face.map(([x, y]) => Math.hypot(x, y)));
      expect(r).toBeLessThan(0.6);
      for (const a of p.art) {
        expect(a.ramp).not.toBe(p.ramp);
        for (const [x, y] of a.pts) expect(Math.hypot(x, y)).toBeLessThan(r);
      }
    }
  });
  it('a street joining a road: the road has priority, the street gives way; each sign on the right of its traffic, off the carriageway', () => {
    const cover = buildGroundCover(TILE, GRID, data([ew, street]));
    expect(cover.signs.map((s) => s.kind).sort()).toEqual(['giveWay', 'priority', 'priority']);
    for (const s of cover.signs) {
      const { along, across } = about(s);
      expect(along).toBeGreaterThan(0);
      // the right of the traffic coming in: the left of the sign's facing on the map (as the lights')
      expect(across).toBeGreaterThan(0);
      const si = cover.locate(s.at[0], s.at[1]);
      expect(si < 0 || cover.shapes[si].kind !== 'carriageway').toBe(true);
    }
    const give = cover.signs.find((s) => s.kind === 'giveWay')!;
    // on the street from the south, facing its traffic (south), east of it
    expect(give.facing[1]).toBeCloseTo(1, 6);
    expect(give.at[0]).toBeGreaterThan(32);
    expect((give.at[1] - 32) / M).toBeGreaterThan(half);
    expect(cover.signs.filter((s) => s.kind === 'priority').map((s) => Math.sign(s.facing[0])).sort()).toEqual([-1, 1]);
  });
  it('traffic lights on the node: no priority signs', () => {
    const signal = { at: ew.points[1], tags: { highway: 'traffic_signals' } };
    const cover = buildGroundCover(TILE, GRID, data([ew, street], [], [signal]));
    expect(cover.signals.length).toBeGreaterThan(0);
    expect(cover.signs).toHaveLength(0);
  });
  it('a stop sign mapped on the approach takes the place of give way; two equal roads have none unmapped', () => {
    // 20 m up the street from the junction
    const far = road({ highway: 'tertiary' }, [[32, 32], [32, 32 + 20 * M], [32, 56]]);
    const stop = { at: far.points[1], tags: { highway: 'stop' } };
    const cover = buildGroundCover(TILE, GRID, data([ew, far], [], [stop]));
    expect(cover.signs.map((s) => s.kind).sort()).toEqual(['priority', 'priority', 'stop']);
    const ns = road({ highway: 'secondary' }, [[32, 8], [32, 32], [32, 32 + 20 * M], [32, 56]]);
    expect(buildGroundCover(TILE, GRID, data([ew, ns])).signs).toHaveLength(0);
    const mapped = buildGroundCover(TILE, GRID, data([ew, ns], [], [{ at: ns.points[2], tags: { highway: 'give_way' } }])).signs;
    expect(mapped.map((s) => s.kind)).toEqual(['giveWay']);
    expect(mapped[0].facing[1]).toBeCloseTo(1, 6);
  });
  it('a one-way street arriving: no entry, facing the junction on the right of whoever would turn in', () => {
    const into = road({ highway: 'tertiary', oneway: 'yes' }, [[32, 56], [32, 32]]);
    const cover = buildGroundCover(TILE, GRID, data([ew, into]));
    expect(cover.signs.map((s) => s.kind).sort()).toEqual(['giveWay', 'noEntry', 'priority', 'priority']);
    const no = cover.signs.find((s) => s.kind === 'noEntry')!, give = cover.signs.find((s) => s.kind === 'giveWay')!;
    // it faces north, into the junction; driving south into the street the right is the west
    expect(no.facing[1]).toBeCloseTo(-1, 6);
    expect(no.at[0]).toBeLessThan(32);
    expect(give.at[0]).toBeGreaterThan(32);
    // a one-way street leaving: neither
    const out = road({ highway: 'tertiary', oneway: 'yes' }, [[32, 32], [32, 56]]);
    expect(buildGroundCover(TILE, GRID, data([ew, out])).signs.map((s) => s.kind).sort()).toEqual(['priority', 'priority']);
  });
  it('marks the roundabout entry before its priority sign, with a blue plate and white arrows', () => {
    const ring = road({ highway: 'secondary', junction: 'roundabout' }, [[37, 32], [32, 27], [27, 32], [32, 37], [37, 32]]);
    const entry = road({ highway: 'secondary' }, [[8, 32], [27 - 20 * M, 32], [27, 32]]);
    const stop = { at: entry.points[1], tags: { highway: 'stop' } };
    const { opts, cover } = osmMeshOf(data([ring, entry], [], [stop]), () => 300);
    const sign = cover.signs.find((s) => s.kind === 'roundabout')!;
    const priority = cover.signs.find((s) => s.kind === 'stop')!;
    expect(sign.at[0]).toBeLessThan(priority.at[0]);
    expect(about(sign, 27, 32).across).toBeGreaterThan(classifyLine(entry.tags)!.width / 2);
    expect(sign.facing[0]).toBeCloseTo(-1);

    const mesh = buildOsmMesh({ ...opts, cover });
    const i = mesh.signs.findIndex((v, n) => n % SIGN_STRIDE === 4 && SIGN_KINDS[v] === 'roundabout');
    expect(i).toBeGreaterThanOrEqual(4);
    const row = mesh.signs.subarray(i - 4, i + 1);
    const verts = new Float32Array(SIGN_MAX_VERTICES * 6), ramps = new Uint32Array(SIGN_MAX_VERTICES);
    const n = signFaces(row, row[0], row[1], row[2], SIGN_DETAIL_M, verts, ramps);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(SIGN_MAX_VERTICES);
    expect(Array.from(ramps.subarray(0, n))).toEqual(expect.arrayContaining([SIGN_RGB.BLUE, SIGN_RGB.WHITE]));
  });
  it('marks unpainted approaches, respecting reversed one-way entries, exits and road layers', () => {
    const ring = road({ highway: 'residential', junction: 'roundabout' }, [[37, 32], [32, 27], [27, 32], [32, 37], [37, 32]]);
    const west = road({ highway: 'residential' }, [[8, 32], [27, 32]]);
    const north = road({ highway: 'residential', oneway: '-1' }, [[32, 27], [32, 8]]);
    const east = road({ highway: 'residential', oneway: 'yes' }, [[37, 32], [56, 32]]);
    const south = road({ highway: 'residential', layer: '1' }, [[32, 56], [32, 37]]);
    const cover = buildGroundCover(TILE, GRID, data([ring, west, north, east, south]));
    const signs = cover.signs.filter((s) => s.kind === 'roundabout');
    expect(signs).toHaveLength(2);
    expect(signs.some((s) => s.at[0] < 27 && s.at[1] > 32 && s.facing[0] < -0.99)).toBe(true);
    expect(signs.some((s) => s.at[1] < 27 && s.at[0] < 32 && s.facing[1] < -0.99)).toBe(true);
  });
  it('a pedestrian crossing: a sign for each direction before the stripes, on its right, facing it', () => {
    const road1 = road({ highway: 'secondary' }, [[8, 32], [24, 32], [56, 32]]);
    const walk = road({ highway: 'footway', footway: 'crossing', crossing: 'marked' }, [[24, 20], [24, 32], [24, 44]]);
    const signs = buildGroundCover(TILE, GRID, data([road1, walk])).signs;
    expect(signs.map((s) => s.kind)).toEqual(['crossing', 'crossing']);
    const east = signs.find((s) => s.facing[0] < 0)!, west = signs.find((s) => s.facing[0] > 0)!;
    // driving east: before the stripes (west of the node), south of the road; driving west the other way round
    expect(east.at[0]).toBeLessThan(24);
    expect((east.at[1] - 32) / M).toBeGreaterThan(half);
    expect(west.at[0]).toBeGreaterThan(24);
    expect((32 - west.at[1]) / M).toBeGreaterThan(half);
    // a one-way road: its one direction's only
    const one = road({ highway: 'secondary', oneway: 'yes' }, [[8, 32], [24, 32], [56, 32]]);
    const single = buildGroundCover(TILE, GRID, data([one, walk])).signs;
    expect(single).toHaveLength(1);
    expect(single[0].facing[0]).toBeLessThan(0);
  });
  it('in the mesh: a row each and no faces; the faces of those near the camera only, the plate in front of the post toward the traffic', () => {
    const { opts, cover } = osmMeshOf(data([ew, street]), () => 300);
    const m = buildOsmMesh({ ...opts, cover });
    expect(m.signs).toHaveLength(3 * SIGN_STRIDE);
    const plates = new Set<number>(Object.values(SIGN_RGB));
    for (let v = 0; v < m.vertexCount; v++) expect(plates.has(m.ramps[v])).toBe(false);
    const rows = Array.from({ length: 3 }, (_, k) => ({ x: m.signs[k * SIGN_STRIDE], y: m.signs[k * SIGN_STRIDE + 1], z: m.signs[k * SIGN_STRIDE + 2], yaw: m.signs[k * SIGN_STRIDE + 3], kind: SIGN_KINDS[m.signs[k * SIGN_STRIDE + 4]] }));
    expect(rows.map((r) => r.kind).sort()).toEqual(['giveWay', 'priority', 'priority']);
    for (const r of rows) expect(r.y).toBeCloseTo(300, 3);
    const verts = new Float32Array(3 * SIGN_MAX_VERTICES * 6), ramps = new Uint32Array(3 * SIGN_MAX_VERTICES);
    // the camera over the first sign: all three within reach (the junction is a few tens of metres across)
    const [cx, cy, cz] = [rows[0].x, rows[0].y + 50, rows[0].z];
    const n = signFaces(m.signs, cx, cy, cz, SIGN_DETAIL_M, verts, ramps);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(3 * SIGN_MAX_VERTICES);
    const out = (ramp: number) => {
      const d: number[] = [];
      for (let v = 0; v < n; v++) {
        if (ramps[v] !== ramp) continue;
        const r = rows.find((q) => Math.hypot(verts[v * 6] - q.x, verts[v * 6 + 2] - q.z) < 0.8)!;
        d.push((verts[v * 6] - r.x) * Math.cos(r.yaw) + (verts[v * 6 + 2] - r.z) * Math.sin(r.yaw));
        expect(Math.abs(verts[v * 6 + 1] - 300 - SIGN_SHAPE.CENTRE_Y)).toBeLessThan(0.6);
      }
      return d;
    };
    // three grey backs; the give-way's red face and the white drawn on it, the priority signs' white faces and yellow diamonds
    expect(out(SIGN_RGB.BACK)).toHaveLength(3 * (1 + 2 + 2));
    for (const d of out(SIGN_RGB.BACK)) expect(d).toBeCloseTo(SIGN_SHAPE.BACK, 4);
    expect(out(SIGN_RGB.RED)).toHaveLength(3);
    for (const d of out(SIGN_RGB.RED)) expect(d).toBeCloseTo(SIGN_SHAPE.FACE, 4);
    expect(out(SIGN_RGB.YELLOW)).toHaveLength(2 * 6);
    for (const d of out(SIGN_RGB.YELLOW)) expect(d).toBeCloseTo(SIGN_SHAPE.ART, 4);
    expect(out(SIGN_RGB.WHITE)).toHaveLength(3 + 2 * 6);
    // a post each: four sides from the foot to its top
    expect(n - out(SIGN_RGB.BACK).length - out(SIGN_RGB.RED).length - out(SIGN_RGB.YELLOW).length - out(SIGN_RGB.WHITE).length).toBe(3 * 24);
    // the camera past the reach of them all (500 m up and more): none; just within it of the first: that one
    expect(signFaces(m.signs, cx, rows[0].y + SIGN_DETAIL_M + 1, cz, SIGN_DETAIL_M, verts, ramps)).toBe(0);
    expect(signFaces(m.signs, cx, rows[0].y + SIGN_DETAIL_M - 0.01, cz, SIGN_DETAIL_M, verts, ramps)).toBeGreaterThan(0);
    expect(signFaces(m.signs, cx, rows[0].y + SIGN_DETAIL_M - 0.01, cz, SIGN_DETAIL_M, verts, ramps)).toBeLessThan(n);
  });
});
