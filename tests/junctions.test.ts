/**
 * At-grade junctions as surfaces of their own (junctions.ts, ground-cover buildJunction): the
 * roads trimmed back from the node, the surface between them with rounded kerbs, the paint of a road
 * through it carried across but for its edge line where the others join; and the regression set of
 * real junctions round Moscow (fixtures/junctions.json: tools/junction-fixtures.ts), from plain
 * crossings to dual carriageways, roundabouts and clusters of nodes
 */
import { describe, expect, it } from 'vitest';
import { ROAD_EDGE_OFF, ROAD_MARK, SELF_LIT_FLAG } from '../src/engine/palette';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { INSTANCE, SIGNAL_SHAPE, TREE_STRIDE } from '../src/world/props-mesher';
import { latLonToEnu, tileCenter, tileLattice, type Tile } from '../src/world/geodesy';
import { buildGroundCover, ZEBRA_WHITE, ZEBRA_YELLOW, type GroundCover } from '../src/world/ground-cover';
import { LENS_OUT, LENS_RGB, LENS_VERTICES, litLenses, MAX_LIT, signalAspects, SIGNAL_STRIDE } from '../src/world/traffic-signals';
import { junctionPieces, junctionShape, unionOutline, type JunctionArm } from '../src/world/junctions';
import type { OsmLine, OsmPoint } from '../src/world/osm-types';
import { lineNetwork, type P2 } from '../src/world/ribbon-shapes';
import { tinLatticeSampler } from '../src/world/terrain-tin';
import { classifyLine, isTunnel, roadLayer } from '../src/world/way-styles';
import { coverTin, data, GRID, M, osmMeshOf, road, TILE } from './roads-helpers';

/** the cover's shape at a lattice point: its index and itself */
const shapeAt = (c: GroundCover, x: number, y: number) => { const si = c.locate(x, y); return si < 0 ? undefined : c.shapes[si]; };
/** the paint code (aWinEdge.z) at a lattice point, from the shape there, or undefined */
const codeAt = (c: GroundCover, tile: Tile, x: number, y: number): number | undefined => {
  const sh = shapeAt(c, x, y);
  if (!sh?.attr) return undefined;
  const ll = tileLatLonOf(tile, x, y), [e, n] = latLonToEnu(tileCenter(tile), ll[1], ll[0], 0);
  return sh.attr.segs[sh.attr.segAt(x, y)]({ x: e, z: -n })[4];
};
/** a lattice point of a tile as lon/lat (by bisection of tileLattice: it is monotone both ways) */
function tileLatLonOf(tile: Tile, x: number, y: number): [number, number] {
  const to = tileLattice(tile, GRID), c = tileCenter(tile);
  let lon = c.lon, lat = c.lat;
  for (let k = 0; k < 60; k++) {
    const [px, py] = to([lon, lat]);
    const [ex] = to([lon + 1e-6, lat]), [, ny] = to([lon, lat + 1e-6]);
    lon += ((x - px) / (ex - px)) * 1e-6;
    lat += ((y - py) / (ny - py)) * 1e-6;
  }
  return [lon, lat];
}
const closed = (l: P2[]) => Math.hypot(l[0][0] - l[l.length - 1][0], l[0][1] - l[l.length - 1][1]) < 1e-7;

describe('a junction’s shape', () => {
  const arm = (dx: number, dy: number, half: number): JunctionArm => ({ c: [[0, 0], [dx * 40, dy * 40]], half, shoulder: 0, maxTrim: 25 });
  it('rounds the kerbs of a crossing and trims each road past the corner', () => {
    const arms = [arm(1, 0, 5), arm(0, 1, 3.5), arm(-1, 0, 5), arm(0, -1, 3.5)];
    const shape = junctionShape(arms, [0, 0], 1)!;
    expect(shape.corners.every((c) => c.kind === 'fillet')).toBe(true);
    // past the other road's edge, by the fillet (0.6 of the narrower road's width) as well
    for (const k of [0, 2]) expect(shape.trims[k]).toBeCloseTo(3.5 + 0.6 * 7, 6);
    for (const k of [1, 3]) expect(shape.trims[k]).toBeCloseTo(5 + 0.6 * 7, 6);
    const ends = arms.map((a, k): [P2, P2] => {
      const [dx, dy] = [a.c[1][0] / 40, a.c[1][1] / 40], t = shape.trims[k];
      return [[dx * t + dy * a.half, dy * t - dx * a.half], [dx * t - dy * a.half, dy * t + dx * a.half]];
    });
    const outline = unionOutline(junctionPieces(shape, arms, ends, () => 0, 1, (r) => [r]));
    // one ring through every trimmed corner
    expect(outline).toHaveLength(1);
    expect(closed(outline[0])).toBe(true);
    for (const [r, l] of ends) for (const p of [r, l]) expect(outline[0].some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-9)).toBe(true);
  });
  it('leaves the straight side of a T open, round the node', () => {
    const shape = junctionShape([arm(1, 0, 5), arm(0, 1, 3.5), arm(-1, 0, 5)], [0, 0], 1)!;
    expect(shape.corners.map((c) => c.kind).sort()).toEqual(['fillet', 'fillet', 'open']);
  });
});

describe('junctions in the ground cover', () => {
  it('paves and grades the space between the two junction nodes at D400 and 190. Sokak', () => {
    const at = (x: number, y: number): P2 => [32 + x * M, 32 + y * M];
    const trunkNode = at(-20.71, 4.43), streetNode = at(-11.62, -0.83);
    const trunk = { highway: 'trunk', oneway: 'yes', lanes: '2' };
    const residential = { highway: 'residential' };
    const roads = [
      road(trunk, [at(71.13, 33.12), at(1.77, 11.6), trunkNode]),
      road(trunk, [trunkNode, at(-44.63, -1.79)]),
      road({ highway: 'trunk_link', oneway: 'yes' }, [at(-17.84, 22.61), at(-17.84, 13.51), trunkNode]),
      road(residential, [trunkNode, streetNode]),
      road(residential, [streetNode, at(-3.49, -2.27), at(13.25, -1.79)]),
      road({ highway: 'unclassified' }, [streetNode, at(-14.97, -10.89), at(-19.75, -25.23)]),
    ];
    const relief = (x: number, y: number) => 12 + 0.004 * (x - 32 / M) + 0.08 * Math.max(0, y - 32 / M - 1);
    const { cover, tin } = coverTin(data(roads), relief);
    const pocket = shapeAt(cover, ...at(-13.2, 1.5));
    expect(pocket?.kind).toBe('carriageway');
    expect(pocket?.junction).toBeDefined();

    const sample = tinLatticeSampler(tin);
    const a = sample(...at(-7.72, 1.42)), b = sample(...at(-7.97, 1.67));
    expect(Math.abs(a - b)).toBeLessThan(0.05);
  });

  it('joins one-way lane markings from the driving left while keeping the mapped centre at a side street', () => {
    const node: P2 = [32, 32], side = road({ highway: 'residential' }, [node, [32, 48]]);
    for (const oneway of ['yes', '-1']) {
      const wide = road({ highway: 'primary', lanes: '3', oneway }, [[20, 32], node]);
      const narrow = road({ highway: 'primary', lanes: '2', oneway }, [node, [44, 32]]);
      const cover = buildGroundCover(TILE, GRID, data([wide, narrow, side]));
      // Both cross-sections at the seam have two 3.5 m lanes, including for a lane gain in reverse.
      // At the mapped centre the first divider is 3.5 m from the driving left on both sides.
      const flip = oneway === '-1' ? -1 : 1;
      for (const metres of [-0.01, 0.01]) {
        const x = 32 + metres * M;
        for (const offset of [-2, 0, 2]) {
          const y = 32 + offset * M, sh = shapeAt(cover, x, y)!;
          expect(sh.junction).toBeDefined();
          const ll = tileLatLonOf(TILE, x, y), [e, n] = latLonToEnu(tileCenter(TILE), ll[1], ll[0], 0);
          const v = sh.attr!.segs[sh.attr!.segAt(x, y)]({ x: e, z: -n })[1];
          expect(v).toBeCloseTo(3.5 + flip * offset, 1);
        }
      }
      // The outside kerb on the side without the joining street reaches the narrow cross-section.
      expect(shapeAt(cover, 32, 32 - 4.5 * M)?.kind).not.toBe('carriageway');
      expect(shapeAt(cover, 32 - 15 * M, 32 - 4.5 * M)?.kind).toBe('carriageway');
    }
  });

  it('keeps a one-lane ramp full width where two branches merge into a narrow road', () => {
    const trunk = road({ highway: 'secondary', oneway: 'yes' }, [[32, 32], [36, 32]]);
    const through = road(trunk.tags, [[28, 32], [32, 32]]);
    const ramp = road({ highway: 'trunk_link', oneway: 'yes' }, [[30, 29], [32, 32]]);
    const cover = buildGroundCover(TILE, GRID, data([trunk, through, ramp]));
    const trim = cover.junctionHold(ramp, ramp.points[1]);
    expect(trim).toBeGreaterThan(0);
    expect(shapeAt(cover, 32, 32)?.junction).toBeDefined();

    const length = Math.hypot(2, 3);
    const d = (trim! + 2) * M;
    for (const offset of [-1.75, 1.75]) {
      const x = 32 + (-2 * d + 3 * offset * M) / length;
      const y = 32 + (-3 * d - 2 * offset * M) / length;
      expect(shapeAt(cover, x, y)).toMatchObject({ kind: 'carriageway', source: ramp });
    }
  });

  const ew = road({ highway: 'secondary' }, [[8, 32], [32, 32], [56, 32]]);
  it('carries the material of an oblique side road to the straight edge of the wider road', () => {
    const at = (x: number, y: number): P2 => [32 + x * M, 32 + y * M];
    const main = road({ highway: 'primary', width: '10', surface: 'asphalt' }, [at(-80, 0), at(0, 0), at(80, 0)]);
    const side = road({ highway: 'residential', width: '6', surface: 'unpaved' }, [at(0, 0), at(35, 80)]);
    const { cover, tin } = coverTin(data([side, main]), () => 40);
    for (const x of [-2, 1, 5]) {
      const asphalt = shapeAt(cover, ...at(x, 4.8));
      const gravel = shapeAt(cover, ...at(x, 5.2));
      expect(asphalt?.source).toBe(main);
      expect(gravel?.source).toBe(side);
      expect(gravel?.junction).toBeTruthy();
      expect(asphalt?.junction).toBe(gravel?.junction);
      expect(codeAt(cover, TILE, ...at(x, 5.2))).toBeUndefined();
    }
    const edge = at(0, 5)[1];
    const faces = tin.tris.map(({ a, b, c }, i) => ({
      shape: cover.shapes[tin.cover![i]],
      ys: [tin.vy[a], tin.vy[b], tin.vy[c]],
    })).filter(({ shape }) => shape?.junction && shape.kind === 'carriageway');
    expect(faces.some(({ shape }) => shape.source === side)).toBe(true);
    expect(faces.every(({ shape, ys }) => shape.source === side
      ? Math.min(...ys) >= edge - 1e-7
      : Math.max(...ys) <= edge + 1e-7)).toBe(true);
  });

  it('turns the pattern onto a side road made of the same concrete plates', () => {
    const surface = 'concrete:plates';
    const main = road({ highway: 'primary', width: '10', surface }, [[20, 32], [32, 32], [44, 32]]);
    const side = road({ highway: 'residential', width: '6', surface }, [[32, 32], [32, 45]]);
    const cover = buildGroundCover(TILE, GRID, data([main, side]));
    const patch = (y: number) => shapeAt(cover, 32, y)?.pavingAt?.(32, y);
    expect(patch(32)).toBeDefined();
    expect(patch(32)).toEqual(patch(32 + 4 * M));
    expect(patch(32 + 6 * M)).toEqual(patch(40));
    expect(patch(40)).not.toEqual(patch(32));
  });

  it('a street joining a road: the street stops short, the road’s paint goes on across but for its edge line on the street’s side', () => {
    const street = road({ highway: 'tertiary' }, [[32, 32], [32, 56]]);
    const cover = buildGroundCover(TILE, GRID, data([ew, street]));
    const node = shapeAt(cover, 32, 32);
    expect(node?.junction).toBeTruthy();
    expect(node?.kind).toBe('carriageway');
    // the street's own ribbon starts past the road and the fillets
    const half = classifyLine(ew.tags)!.width / 2;
    expect(shapeAt(cover, 32, 32 + (half + 1) * M)?.junction).toBeTruthy();
    expect(shapeAt(cover, 32, 32 + 20 * M)?.junction).toBeFalsy();
    // across the junction: the road's lanes, its edge line off on the south (its right, driving east)
    const code = codeAt(cover, TILE, 32, 32)!;
    expect(code & ROAD_MARK.EDGES).toBeTruthy();
    expect(code & ROAD_EDGE_OFF.RIGHT).toBeTruthy();
    expect(code & ROAD_EDGE_OFF.LEFT).toBeFalsy();
    // the street's paint (a two-lane tertiary) runs to its trim: no gap at the junction's end
    expect(((codeAt(cover, TILE, 32, 32 + 20 * M)! >> 7) & 63) + ((codeAt(cover, TILE, 32, 32 + 20 * M)! >> 13) & 63)).toBe(0);
  });
  it('two equal roads crossing: neither paints across the junction', () => {
    const ns = road({ highway: 'secondary' }, [[32, 8], [32, 32], [32, 56]]);
    const cover = buildGroundCover(TILE, GRID, data([ew, ns]));
    expect(shapeAt(cover, 32, 32)?.junction).toBeTruthy();
    expect(codeAt(cover, TILE, 32, 32)).toBeUndefined();
    for (const sh of cover.shapes.filter((s) => s.junction)) for (const l of sh.outline) expect(closed(l)).toBe(true);
  });
  it('traffic lights on the node: a post at each approach, by the kerb on the right of its traffic, the through road getting more green', () => {
    const street = road({ highway: 'tertiary' }, [[32, 32], [32, 56]]);
    // a one-way street leaving north: no traffic comes in on it
    const out = road({ highway: 'tertiary', oneway: 'yes' }, [[32, 32], [32, 8]]);
    const signal = { at: ew.points[1], tags: { highway: 'traffic_signals' } };
    const cover = buildGroundCover(TILE, GRID, data([ew, street, out], [], [signal]));
    expect(cover.signals).toHaveLength(3);
    const half = classifyLine(ew.tags)!.width / 2;
    for (const s of cover.signals) {
      // off the carriageway, by its approach (facing out along it, towards its traffic)
      const along = (s.at[0] - 32) * s.facing[0] + (s.at[1] - 32) * s.facing[1];
      // across > 0: to the right looking out of the junction on the map (the lattice's y runs south)
      const across = (s.at[0] - 32) * s.facing[1] - (s.at[1] - 32) * s.facing[0];
      expect(along).toBeGreaterThan(0);
      // on the right of the traffic coming in (driving on the right): the right looking out, as on the map
      expect(across).toBeGreaterThan(0);
      if (s.facing[0] !== 0) expect(Math.abs(across) / M).toBeGreaterThan(half);
    }
    // the post of the approach from the east (its traffic driving west) stands north of the road
    expect(cover.signals.find((s) => s.facing[0] > 0)!.at[1]).toBeLessThan(32);
    const main = cover.signals.filter(s => Math.abs(s.facing[0]) > 0.9);
    const side = cover.signals.find(s => s.facing[1] > 0.9)!;
    expect(main).toHaveLength(2);
    expect(main[0].start).toBe(main[1].start);
    expect(main[0].start).not.toBe(side.start);
    expect(main[0].green).toBeGreaterThan(side.green);
    expect(new Set(cover.signals.map(s => s.cycle)).size).toBe(1);
    expect(cover.signals.every((s) => !s.duty)).toBe(true);
    // no light on the node: no posts
    expect(buildGroundCover(TILE, GRID, data([ew, street, out])).signals).toHaveLength(0);
  });
  describe('signals across a wide median', () => {
    const north = 32 - 14 * M, south = 32 + 14 * M;
    const crossing = (secondName = 'Avenue', reverse = true) => {
      const lane = (y: number, name: string, oneway: string) =>
        road({ highway: 'secondary', name, oneway }, [[8, y], [32, y], [56, y]]);
      const lanes = [lane(north, 'Avenue', reverse ? '-1' : 'yes'), lane(south, secondName, 'yes')];
      const street = { highway: 'residential' };
      // The median crossing is split into two ways, as can happen at tram tracks.
      const roads = [...lanes, road(street, [[32, 8], [32, north], [32, 32]]),
        road(street, [[32, 32], [32, south], [32, 56]])];
      const lights = lanes.map((l) => ({ at: l.points[1], tags: { highway: 'traffic_signals' } }));
      return { roads, lights };
    };

    it('keeps one light before each outer entrance and shares a cycle across both carriageways', () => {
      const { roads, lights } = crossing();
      for (const mapped of [lights, lights.slice(0, 1)]) {
        const { signals } = buildGroundCover(TILE, GRID, data(roads, [], mapped));
        expect(signals).toHaveLength(4);
        const across = signals.filter((s) => Math.abs(s.facing[1]) > 0.9);
        expect(across).toHaveLength(2);
        expect(across.find((s) => s.facing[1] > 0)!.at[1]).toBeGreaterThan(south);
        expect(across.find((s) => s.facing[1] < 0)!.at[1]).toBeLessThan(north);
        expect(new Set(signals.map((s) => s.cycle)).size).toBe(1);
        expect(across[0].start).toBe(across[1].start);
        const along = signals.filter(s => !across.includes(s));
        expect(along[0].start).toBe(along[1].start);
        expect(along[0].start).not.toBe(across[0].start);
      }
    });

    it('places the only light facing the side street before the first carriageway at a T', () => {
      const { roads, lights } = crossing();
      roads[2] = road({ highway: 'residential' }, [[32, north], [32, 32]]);
      const { signals } = buildGroundCover(TILE, GRID, data(roads, [], lights));
      expect(signals).toHaveLength(3);
      const sideStreet = signals.filter((s) => Math.abs(s.facing[1]) > 0.9);
      expect(sideStreet).toHaveLength(1);
      expect(sideStreet[0].facing[1]).toBeGreaterThan(0.9);
      expect(sideStreet[0].at[1]).toBeGreaterThan(south);
    });

    it('keeps separate lights for nearby different streets or parallel traffic in the same direction', () => {
      for (const { roads, lights } of [crossing('Other street'), crossing('Avenue', false)]) {
        const { signals } = buildGroundCover(TILE, GRID, data(roads, [], lights));
        expect(signals).toHaveLength(6);
        expect(signals.filter((s) => s.at[1] > north && s.at[1] < south && Math.abs(s.facing[1]) > 0.9)).toHaveLength(2);
      }
    });
  });

  it('traffic lights at a junction of minor streets only (unclassified, residential): on night duty', () => {
    const a = road({ highway: 'unclassified' }, [[8, 32], [32, 32], [56, 32]]);
    const b = road({ highway: 'residential' }, [[32, 32], [32, 56]]);
    const signal = { at: a.points[1], tags: { highway: 'traffic_signals' } };
    const cover = buildGroundCover(TILE, GRID, data([a, b], [], [signal]));
    expect(cover.signals.length).toBeGreaterThan(0);
    expect(cover.signals.every((s) => s.duty)).toBe(true);
    // a tertiary road among them: none
    const c = road({ highway: 'tertiary' }, [[32, 32], [32, 8]]);
    expect(buildGroundCover(TILE, GRID, data([a, b, c], [], [signal])).signals.every((s) => !s.duty)).toBe(true);
  });
  it('a traffic light’s post faces its traffic, three dark lenses on the face of its head, its lit ones drawn over them by the clock', () => {
    const street = road({ highway: 'tertiary' }, [[32, 32], [32, 56]]);
    const signal = { at: ew.points[1], tags: { highway: 'traffic_signals' } };
    const { opts, cover } = osmMeshOf(data([ew, street], [], [signal]), () => 300);
    const m = buildOsmMesh({ ...opts, cover });
    const posts: { x: number; z: number; yaw: number }[] = [];
    for (let i = 0; i < m.lampPosts.length; i += TREE_STRIDE) if (m.lampPosts[i + 5] === INSTANCE.SIGNAL) posts.push({ x: m.lampPosts[i], z: m.lampPosts[i + 2], yaw: m.lampPosts[i + 7] });
    expect(posts).toHaveLength(3);
    // nothing lit in the tile's mesh: the lenses are dark, three to a head (both windings), a little in
    // front of a post's head along its yaw, none behind
    for (let v = 0; v < m.vertexCount; v++) expect(m.ramps[v] & SELF_LIT_FLAG).toBe(0);
    const dark: [number, number][] = [];
    for (let v = 0; v < m.vertexCount; v++) if (m.ramps[v] === LENS_RGB.DARK) dark.push([m.vertices[v * 6], m.vertices[v * 6 + 2]]);
    for (const p of posts) {
      const mine = dark.filter(([x, z]) => Math.hypot(x - p.x, z - p.z) < 0.5);
      expect(mine).toHaveLength(3 * LENS_VERTICES);
      for (const [x, z] of mine) expect((x - p.x) * Math.cos(p.yaw) + (z - p.z) * Math.sin(p.yaw)).toBeCloseTo(SIGNAL_SHAPE.HEAD_FRONT + LENS_OUT.DARK, 4);
    }
    // a row per post: its foot, its yaw, its plan
    expect(m.signals).toHaveLength(3 * SIGNAL_STRIDE);
    for (let i = 0; i < m.signals.length; i += SIGNAL_STRIDE) {
      expect(posts.some((p) => Math.hypot(p.x - m.signals[i], p.z - m.signals[i + 2]) < 1e-3 && Math.abs(p.yaw - m.signals[i + 3]) < 1e-4)).toBe(true);
      const head = cover.signals[i / SIGNAL_STRIDE];
      expect([...m.signals.slice(i + 4, i + SIGNAL_STRIDE)]).toEqual([head.cycle, head.start, head.green, 0, 0]);
    }
    // the lit lenses by the clock: self-lit, over the dark ones (a hair further out), one or two a head
    const aspects = new Uint8Array(3);
    for (const t of [0, 13, 29, 44, 58]) {
      signalAspects(m.signals, 1.7e9 + t, 12, 0, aspects);
      const verts = new Float32Array(3 * MAX_LIT * LENS_VERTICES * 6), ramps = new Uint32Array(3 * MAX_LIT * LENS_VERTICES);
      const n = litLenses(m.signals, aspects, verts, ramps);
      expect(n).toBeGreaterThanOrEqual(3 * LENS_VERTICES);
      for (let v = 0; v < n; v++) {
        expect(ramps[v] & SELF_LIT_FLAG).not.toBe(0);
        const p = posts.find((q) => Math.hypot(verts[v * 6] - q.x, verts[v * 6 + 2] - q.z) < 0.5)!;
        expect((verts[v * 6] - p.x) * Math.cos(p.yaw) + (verts[v * 6 + 2] - p.z) * Math.sin(p.yaw)).toBeCloseTo(SIGNAL_SHAPE.HEAD_FRONT + LENS_OUT.LIT, 4);
      }
    }
  });
  it('a crossing: yellow and white stripes across the carriageway, drawn over it; a footway over the shoulder to the kerb', () => {
    // the road with the crossing's node on it
    const street = road({ highway: 'secondary' }, [[8, 32], [24, 32], [56, 32]]);
    const walk = road({ highway: 'footway', footway: 'crossing', crossing: 'marked' }, [[24, 20], [24, 32], [24, 44]]);
    const cover = buildGroundCover(TILE, GRID, data([street, walk]));
    const zebras = cover.shapes.filter((s) => s.kind === 'zebra');
    expect(zebras.map((z) => z.paint).sort()).toEqual([ZEBRA_WHITE, ZEBRA_YELLOW].sort());
    for (const z of zebras) expect(z.overlay).toBe(true);
    // stripes apart across the carriageway (secondary, 11 m), 4 m along it: 11 of 0.5 m, 0.4 m between
    const width = classifyLine(street.tags)!.width;
    const stripes = zebras.flatMap((z) => Array.from({ length: z.tris.length / 12 }, (_, k) => {
      const ys = [0, 1, 2, 3, 4, 5].map((v) => z.tris[12 * k + 2 * v + 1]), xs = [0, 1, 2, 3, 4, 5].map((v) => z.tris[12 * k + 2 * v]);
      return { y0: Math.min(...ys) / M, y1: Math.max(...ys) / M, len: (Math.max(...xs) - Math.min(...xs)) / M };
    })).sort((a, b) => a.y0 - b.y0);
    expect(stripes).toHaveLength(11);
    for (const st of stripes) {
      expect(st.y1 - st.y0).toBeCloseTo(0.5, 3);
      expect(st.len).toBeCloseTo(4, 3);
    }
    for (let k = 1; k < stripes.length; k++) expect(stripes[k].y0 - stripes[k - 1].y1).toBeCloseTo(0.4, 3);
    expect(stripes.at(-1)!.y1 - stripes[0].y0).toBeLessThan(width);
    // what holds the road under them is its carriageway (an overlay holds nothing)
    expect(shapeAt(cover, 24, 32)?.kind).toBe('carriageway');
    // the footway over the road's shoulder, up to its edge
    const shoulder = classifyLine(street.tags)!.shoulder!;
    expect(shapeAt(cover, 24, 32 + (width / 2 + shoulder / 2) * M)?.kind).toBe('path');
    // an unmarked one: none
    const plain = road({ highway: 'footway', footway: 'crossing', crossing: 'unmarked' }, [[24, 20], [24, 32], [24, 44]]);
    expect(buildGroundCover(TILE, GRID, data([street, plain])).shapes.some((s) => s.kind === 'zebra')).toBe(false);
  });
  it('a crossing where the road bends a little at its node: the stripes along the road, not along one stretch of it', () => {
    // the road turns 20° at the crossing's node, a short stretch on into it from the west
    const t = Math.tan((20 * Math.PI) / 180);
    const street = road({ highway: 'secondary' }, [[8, 32], [23, 32], [24, 32], [40, 32 + 16 * t]]);
    const walk = road({ highway: 'footway', footway: 'crossing', crossing: 'marked' }, [[24, 20], [24, 32], [24, 44]]);
    const zebras = buildGroundCover(TILE, GRID, data([street, walk])).shapes.filter((s) => s.kind === 'zebra');
    expect(zebras.length).toBeGreaterThan(0);
    // each stripe's long sides (its first triangle's a→d, b→c): turned about half the bend, not 0° nor 20°
    for (const z of zebras) for (let k = 0; k < z.tris.length; k += 12) {
      const ang = (Math.atan2(z.tris[k + 5] - z.tris[k + 3], z.tris[k + 4] - z.tris[k + 2]) * 180) / Math.PI;
      expect(ang).toBeGreaterThan(5);
      expect(ang).toBeLessThan(15);
    }
  });
  it('a driveway joining a road makes no junction (only roads of standing do)', () => {
    const drive = road({ highway: 'service' }, [[32, 32], [32, 50]]);
    const cover = buildGroundCover(TILE, GRID, data([ew, drive]));
    expect(cover.shapes.some((s) => s.junction)).toBe(false);
  });
});

interface Fixture { name: string; at: [number, number]; span: number; note: string; tile: Tile; lines: OsmLine[]; points: OsmPoint[] }
const fixtures = (await import('./fixtures/junctions.json')).default as unknown as Fixture[];

describe('the regression set of real junctions (fixtures/junctions.json)', () => {
  for (const fx of fixtures) {
    it(`${fx.name} ${fx.at.join(',')}: ${fx.note}`, () => {
      const cover = buildGroundCover(fx.tile, GRID, { lines: fx.lines, areas: [], points: fx.points }, undefined, false);
      const to = tileLattice(fx.tile, GRID), centre = to([fx.at[1], fx.at[0]]);
      const perM = GRID / (40075016.686 * Math.cos((fx.at[0] * Math.PI) / 180) / 2 ** 14);
      const junctions = cover.shapes.filter((s) => s.junction && s.kind === 'carriageway');
      // a junction's surface within 40 m of the point
      const near = junctions.filter((s) => {
        for (let k = 0; k < s.tris.length; k += 2) if (Math.hypot(s.tris[k] - centre[0], s.tris[k + 1] - centre[1]) < 40 * perM) return true;
        return false;
      });
      expect(near.length, 'junctions near').toBeGreaterThan(0);
      // each junction's outline in rings (its union's edge): a line that does not close runs between
      // points of the others (a hole touching the outer ring), no loose end
      for (const s of junctions) {
        const open = s.outline.filter((l) => !closed(l)), rest = s.outline.filter((l) => closed(l)).flat();
        for (const l of open) for (const e of [l[0], l[l.length - 1]]) {
          expect(Math.min(...rest.map((q) => Math.hypot(q[0] - e[0], q[1] - e[1]))), `${fx.name}: a loose end`).toBeLessThan(1e-7);
        }
      }
      // no hole: every point of a carriageway on the ground within 120 m lies on a carriageway's cover
      // (but a fork's branches and the ways that carry them on: laid onto the trunk, off their own lines)
      const tc = tileCenter(fx.tile);
      const net = lineNetwork(fx.lines, (lon, lat) => { const [e, n] = latLonToEnu(tc, lat, lon, 0); return [e, -n]; }, to, perM);
      const holes: string[] = [];
      for (const line of fx.lines) {
        const st = line.tags.highway ? classifyLine(line.tags) : undefined;
        if (!st || st.path || isTunnel(line.tags) || roadLayer(line.tags) !== 0 || line.tags.bridge) continue;
        const c = line.points.map(to);
        const pts = line.points.map((p, i) => { const [e, n] = latLonToEnu(tc, p[1], p[0], 0); return { c: c[i], e: [e, -n] as P2 }; });
        if (net.forkShift(line, pts).some((q, i) => q.c !== pts[i]?.c)) continue;
        for (let i = 0; i + 1 < c.length; i++) {
          const n = Math.ceil(Math.hypot(c[i + 1][0] - c[i][0], c[i + 1][1] - c[i][1]) / (0.5 * perM));
          for (let k = 0; k <= n; k++) {
            const x = c[i][0] + ((c[i + 1][0] - c[i][0]) * k) / n, y = c[i][1] + ((c[i + 1][1] - c[i][1]) * k) / n;
            if (x < 0.5 || y < 0.5 || x > GRID - 0.5 || y > GRID - 0.5 || Math.hypot(x - centre[0], y - centre[1]) > 120 * perM) continue;
            const sh = shapeAt(cover, x, y);
            // (a railway's ballast lies over a level crossing)
            if (sh?.kind !== 'carriageway' && sh?.kind !== 'ballast') holes.push(`${line.tags.highway} at ${x.toFixed(3)},${y.toFixed(3)}: ${sh?.kind ?? 'nothing'}`);
          }
        }
      }
      expect(holes, `${fx.name}: holes`).toEqual([]);
      // a traffic light on a junction's node: posts at its approaches (the plain ones and the given ones
      // have some; an interchange's may have none, its traffic coming in between its nodes), off the carriageways
      if (['j01', 'j02', 'j04', 'j19', 'j20'].includes(fx.name)) expect(cover.signals.length, `${fx.name}: posts`).toBeGreaterThan(0);
      if (fx.name === 'j02') {
        const posts = cover.signals.filter((s) => !s.pedestrian && Math.hypot(s.at[0] - centre[0], s.at[1] - centre[1]) < 35 * perM);
        expect(posts).toHaveLength(4);
        expect(new Set(posts.map((s) => s.cycle)).size).toBe(1);
        const across = posts.filter((s) => Math.abs(s.facing[1]) > 0.9);
        expect(across).toHaveLength(2);
        for (const s of across) expect((s.at[1] - centre[1]) * s.facing[1]).toBeGreaterThan(7 * perM);
      }
      for (const sig of cover.signals) {
        if (sig.at[0] < 0 || sig.at[1] < 0 || sig.at[0] > GRID || sig.at[1] > GRID) continue;
        expect(shapeAt(cover, sig.at[0], sig.at[1])?.kind, `${fx.name}: a post on the road`).not.toBe('carriageway');
      }
    });
  }
});
