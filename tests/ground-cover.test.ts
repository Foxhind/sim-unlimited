import { describe, expect, it } from 'vitest';
import { BELT_M, buildGroundCover, COVER_RANK, coverRamp, type CoverShape } from '../src/world/ground-cover';
import { DEFAULT_AREA_STYLES, filterColour, halfFilter } from '../src/world/area-styles';
import { colourOf, RAMP, snowy, withoutPavingDirection } from '../src/engine/palette';
import { isOpenPool } from '../src/world/way-styles';
import { overpassQuery } from '../src/world/overpass';
import { enuToLatLon, gridLatLon, latLonToEnu, tileCenter, tileLattice } from '../src/world/geodesy';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { buildTerrainTin, tinSampler } from '../src/world/terrain-tin';
import type { OsmArea, OsmLine, OsmPoint } from '../src/world/osm-types';
import { buildRoadLevels, coverLifted, LIFT_EPS_M } from '../src/world/road-levels';
import { capSides } from '../src/world/ribbon-shapes';
import { CLIFF_TAG } from '../src/world/cliffs';
import { buildRoadNet } from '../src/world/road-net';
import { bridgeDecks } from '../src/world/road-pull';
import { roadSurfaceOf } from '../src/world/surface-tin';
import { solveRoadHeights } from '../src/world/road-heights';
import { classifyArea, classifyLine } from '../src/world/way-styles';
import { ROAD_SURFACE_UV, ROAD_MARK, ROAD_TAPER_M, SNOW_FLAG } from '../src/engine/palette';
import {
  data, demOf, edgeOffsetAtFork, forkFixture, GRID, M, metresOf, park, parkWithHole, pointOnLiftedApproach, pond, rail, railOverRoad, road,
  roadUnderRailBridge, square, TILE, trunkHalfWidth,
} from './roads-helpers';

/** the roads of `lines` with heights over a flat 100 m relief */
function roadsOf(lines: OsmLine[]) {
  const net = buildRoadNet(lines);
  return { net, z: solveRoadHeights(net, demOf(net, () => 100)) };
}
/** ENU metres (x east, z south) about TILE's centre */
const enuOf = ([lon, lat]: [number, number]): [number, number] => {
  const [e, n] = latLonToEnu(tileCenter(TILE), lat, lon, 0);
  return [e, -n];
};

/** the summed area of a shape's triangles, lattice cells² */
function triArea(s: CoverShape): number {
  let a = 0;
  for (let k = 0; k < s.tris.length; k += 6) {
    const [ax, ay, bx, by, cx, cy] = s.tris.subarray(k, k + 6);
    a += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
  }
  return a;
}

/** the outline's polylines chained end to end into closed loops (each piece used once) */
function loops(outline: [number, number][][]): [number, number][][] {
  const rest = outline.map((l) => [...l]);
  const near = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-9;
  const out: [number, number][][] = [];
  while (rest.length) {
    const loop = rest.shift()!;
    for (let found = true; found && !near(loop[0], loop[loop.length - 1]);) {
      found = false;
      for (let i = 0; i < rest.length; i++) {
        const l = rest[i];
        if (near(l[0], loop[loop.length - 1])) loop.push(...l.slice(1));
        else if (near(l[l.length - 1], loop[loop.length - 1])) loop.push(...[...l].reverse().slice(1));
        else continue;
        rest.splice(i, 1);
        found = true;
        break;
      }
    }
    out.push(loop);
  }
  return out;
}
const shoelace = (r: [number, number][]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) a += r[i][0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * r[i][1];
  return Math.abs(a) / 2;
};

describe('ground cover', () => {
  it('orders the shapes senior first', () => {
    const c = buildGroundCover(TILE, GRID, data([rail([[4, 32], [60, 32]]), road({ highway: 'primary' }, [[32, 4], [32, 60]])], [park(square(20, 20, 10))]));
    expect(c.shapes.map((s) => s.kind)).toEqual(['carriageway', 'shoulder', 'ballast', 'railZone', 'area', 'belt']);
  });
  it('keeps the road surface through a level crossing', () => {
    const c = buildGroundCover(TILE, GRID, data([rail([[4, 32], [60, 32]]), road({ highway: 'primary' }, [[32, 4], [32, 60]])]));
    expect(c.shapes[c.locate(32, 32)].kind).toBe('carriageway');
  });
  it('lays the senior of two roads over the junior where they cross', () => {
    const c = buildGroundCover(TILE, GRID, data([road({ highway: 'residential' }, [[4, 32], [60, 32]]), road({ highway: 'primary' }, [[32, 4], [32, 60]])]));
    expect((c.shapes[c.locate(32, 32)].source as OsmLine).tags.highway).toBe('primary');
  });
  it('gives the overlapping asphalt on Shchyolkovskoye Highway the main carriageway’s paint', () => {
    const tile = { z: 14, x: 9914, y: 5116 }, node: [number, number] = [37.8440702, 55.8151814];
    const trunk: OsmLine = { tags: { highway: 'primary', oneway: 'yes', lanes: '2' }, points: [[37.844274, 55.8152537], node] };
    const main: OsmLine = { tags: { ...trunk.tags, lanes: '3' }, points: [node, [37.8435338, 55.8150126]] };
    const ramp: OsmLine = { tags: { ...trunk.tags, highway: 'primary_link' }, points: [node, [37.8433245, 55.8150759]] };
    const to = tileLattice(tile, GRID);
    for (const merge of [false, true]) {
      const lines = [ramp, trunk, main].map((line) => merge ? { ...line, points: [...line.points].reverse() } : line);
      const cover = buildGroundCover(tile, GRID, data(lines));
      // Both sides of the first metre of asphalt belong to both branches, in either traffic direction.
      for (const across of [-2, 2]) {
        const ll = enuToLatLon({ lon: node[0], lat: node[1] }, -0.86 + across * 0.52, -0.52 - across * 0.86, 0);
        const [x, y] = to([ll.lon, ll.lat]);
        const owner = cover.locate(x, y), sh = cover.shapes[owner];
        expect(sh.source).toBe(lines[2]);
        const [e, n] = latLonToEnu(tileCenter(tile), ll.lat, ll.lon, 0);
        expect(sh.attr!.segs[sh.attr!.segAt(x, y)]({ x: e, z: -n })[4] & ROAD_MARK.LANES).toBe(3);
        expect(cover.shapes[cover.locate(x, y, (i) => i === owner)]?.source).toBe(lines[0]);
      }
    }
  });

  it('puts the asphalt edge of a fork branch on the trunk’s edge', () => {
    const c = buildGroundCover(TILE, GRID, data(forkFixture()));   // two-way trunk ending where two one-way branches begin
    expect(edgeOffsetAtFork(c, 'branch-right')).toBeCloseTo(trunkHalfWidth, 1);
  });
  it('leaves no cover on a lifted bridge, and none past the start of a rail approach', () => {
    // the bridge over a road: lifted (a bridge over nothing the levels leave on the ground)
    const c = buildGroundCover(TILE, GRID, data([road({ highway: 'primary', bridge: 'yes' }, [[10, 32], [54, 32]]), road({ highway: 'tertiary' }, [[32, 20], [32, 44]]), railOverRoad()]));
    expect(c.shapes[c.locate(32, 32)].source.tags.highway).toBe('tertiary');
    expect(c.shapes[c.locate(12, 32)].source.tags.bridge).toBe('yes');
    expect(c.locate(...pointOnLiftedApproach)).toBe(-1);   // Review Focus 3
    expect(c.shapes[c.locate(...roadUnderRailBridge)].kind).toBe('carriageway');
  });
  it('leaves the hole of a park with a pond to the pond', () => {   // Review Focus 2
    const c = buildGroundCover(TILE, GRID, data([], [parkWithHole(), pond()]));
    expect(c.shapes[c.locate(32, 32)].kind).toBe('water');
    expect(c.locate(32.01, 37.5)).not.toBe(-1);
  });
  it('gives a painted road’s faces the segment under them', () => {
    const c = buildGroundCover(TILE, GRID, data([road({ highway: 'primary' }, [[4, 32], [30, 32], [60, 40]])]));
    const p: [number, number] = [40, 32 + 8 / 3];   // on the second segment's centre line
    const s = c.shapes[c.locate(...p)];
    expect(s.kind).toBe('carriageway');
    // painted() splits the way at its middle (28.5 cells along, early in the second segment), so the
    // second segment is painted segments 1 and 2: p lies past the middle, q before it
    expect(s.attr!.segAt(...p)).toBe(2);
    const q: [number, number] = [31, 32 + 8 / 30];
    expect(c.shapes[c.locate(...q)]).toBe(s);
    expect(s.attr!.segAt(...q)).toBe(1);
  });

  it('leaves the hole of a park out of the park’s own triangles', () => {
    const c = buildGroundCover(TILE, GRID, data([], [parkWithHole()]));
    expect(c.shapes.map((s) => s.kind)).toEqual(['area', 'belt']);
    expect(c.locate(32, 32)).toBe(-1);
    expect(c.locate(32, 40)).toBe(0);
    expect(triArea(c.shapes[0])).toBeCloseTo(24 * 24 - 11 * 11, 6);
    // an outline of the outer ring and one of the hole
    expect(loops(c.shapes[0].outline).map(shoelace).sort((a, b) => a - b)).toEqual([expect.closeTo(121, 6), expect.closeTo(576, 6)]);
  });
  it('closes the outline of a straight road with round caps round exactly its triangles', () => {
    const c = buildGroundCover(TILE, GRID, data([road({ highway: 'service' }, [[10, 32], [50, 32]])]));
    const s = c.shapes.find((sh) => sh.kind === 'carriageway')!;
    expect(s.outline.length).toBeGreaterThan(0);
    const ls = loops(s.outline);
    expect(ls.length).toBe(1);
    // the body and a half 12-gon at each end: 2 r L + 3 r²
    const r = 2 * M;
    expect(shoelace(ls[0])).toBeCloseTo(2 * r * 40 + 3 * r * r, 6);
    // The service road carries its width and tangent without enabling road paint.
    const uv = s.attr!.segs[0];
    const a = uv({ x: 0, z: 0 }), b = uv({ x: 5, z: 1 });
    expect(a.slice(2)).toEqual([0, 4, ROAD_SURFACE_UV]);
    expect(b[0] - a[0]).toBeCloseTo(5);
    expect(b[1] - a[1]).toBeCloseTo(1);
    expect(s.prio).toBeGreaterThan(0);
  });
  it('keeps unmarked paved wheel paths off parking aisles and loose surfaces', () => {
    const attrs = (surface: string, service?: string) => {
      const line = road({ highway: 'service', surface, ...(service ? { service } : {}) }, [[10, 32], [50, 32]]);
      return buildGroundCover(TILE, GRID, data([line])).shapes.find(s => s.kind === 'carriageway')!.attr;
    };
    for (const surface of ['asphalt', 'concrete:plates', 'paving_stones', 'sett']) {
      expect(attrs(surface)?.segs[0]({ x: 0, z: 0 }).slice(2)).toEqual([0, 4, ROAD_SURFACE_UV]);
      expect(attrs(surface, 'parking_aisle')).toBeUndefined();
    }
    expect(attrs('gravel')).toBeUndefined();
  });
  it('rounds a path’s dead ends to 5 cm, a wide road’s with twelve sides', () => {
    const c = buildGroundCover(TILE, GRID, data([road({ highway: 'footway' }, [[10, 32], [20, 32]]), road({ highway: 'service' }, [[10, 40], [20, 40]])]));
    const path = c.shapes.find((sh) => sh.kind === 'path')!, asphalt = c.shapes.find((sh) => sh.kind === 'carriageway')!;
    const half = classifyLine({ highway: 'footway' })!.width / 2;
    /** the widest angle a chord of a shape's end arcs spans round its end point (x 10 or 20, its line's y) */
    const step = (sh: CoverShape, y: number) => {
      let worst = 0;
      for (const arc of sh.outline.slice(2)) {
        const e: [number, number] = [Math.abs(arc[0][0] - 10) < 1 ? 10 : 20, y];
        for (let k = 1; k < arc.length; k++) {
          const a = Math.atan2(arc[k - 1][1] - e[1], arc[k - 1][0] - e[0]), b = Math.atan2(arc[k][1] - e[1], arc[k][0] - e[0]);
          worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))));
        }
      }
      return worst;
    };
    expect(capSides(half, 0.05)).toBeLessThan(12);
    expect(step(path, 32)).toBeCloseTo((2 * Math.PI) / capSides(half, 0.05), 6);
    expect(step(asphalt, 40)).toBeCloseTo((2 * Math.PI) / 12, 6);
    // the half of each cap beyond the end: the triangles hold what the outline does, once
    for (const sh of [path, asphalt]) expect(triArea(sh)).toBeCloseTo(shoelace(loops(sh.outline)[0]), 9);
  });
  it('cuts a road across only where it turns or its paint or width bends, and drops the points its edges run straight through', () => {
    // an unpainted lane through a node on its straight line, then bending at another
    const lane = road({ highway: 'service' }, [[10, 32], [20, 32], [30, 32], [40, 36]]);
    // a painted road (a vertex at its middle, where u turns) narrowing into the way that continues it
    const wide = road({ highway: 'trunk', oneway: 'yes', lanes: '5' }, [[10, 48], [30, 48]]);
    const narrow = road({ highway: 'trunk', oneway: 'yes', lanes: '4' }, [[30, 48], [50, 48]]);
    const c = buildGroundCover(TILE, GRID, data([lane, wide, narrow]));
    const asphalt = (way: OsmLine) => c.shapes.find((sh) => sh.kind === 'carriageway' && sh.source === way)!;
    /** the x of each cut's middle (two points across the centre line's y), between the way's ends */
    const cuts = (way: OsmLine, y: number, from: number, to: number) => asphalt(way).outline
      .filter((l) => l.length === 2 && Math.abs(l[0][0] - l[1][0]) < 0.5 && Math.abs((l[0][1] + l[1][1]) / 2 - y) < 1e-6)
      .map((l) => (l[0][0] + l[1][0]) / 2).filter((x) => x > from + 0.5 && x < to - 0.5).sort((a, b) => a - b);
    expect(cuts(lane, 32, 10, 40)).toEqual([expect.closeTo(30, 9)]);
    // the lane's sides have no point at the straight node
    expect(asphalt(lane).outline.flat().some((p) => Math.abs(p[0] - 20) < 0.5)).toBe(false);
    // the wide road: its middle, and where it starts to narrow (ROAD_TAPER_M before its end)
    expect(cuts(wide, 48, 10, 30)).toEqual([expect.closeTo(20, 9), expect.closeTo(30 - ROAD_TAPER_M * M, 2)]);
    expect(cuts(narrow, 48, 30, 50)).toEqual([expect.closeTo(40, 9)]);
    // an area's ring loses a point on a straight side
    const p = buildGroundCover(TILE, GRID, data([], [park([[10, 10], [15, 10], [20, 10], [20, 20], [10, 20]])])).shapes[0];
    expect(p.outline).toEqual([[[10, 10], [20, 10], [20, 20], [10, 20], [10, 10]].map(([x, y]) => [expect.closeTo(x, 9), expect.closeTo(y, 9)])]);
  });
  it('ends the ballast where the approach starts to rise, square', () => {
    const lines = railOverRoad();
    const c = buildGroundCover(TILE, GRID, data(lines));
    const west = c.shapes.find((s) => s.kind === 'ballast' && s.source === lines[0])!;
    expect(west.outline.length).toBeGreaterThan(0);
    // where the lift starts on the western approach (metres along it)
    const enu = (lon: number, lat: number): [number, number] => { const [e, n] = latLonToEnu(tileCenter(TILE), lat, lon, 0); return [e, -n]; };
    const levels = buildRoadLevels(lines, [], ([lon, lat]) => enu(lon, lat));
    const [x0] = metresOf(...lines[0].points[0]);
    let d = 0;
    while (levels.liftAt(lines[0], d) < LIFT_EPS_M) d += 0.05;
    let east = -Infinity;
    for (let k = 0; k < west.tris.length; k += 2) east = Math.max(east, west.tris[k]);
    expect(Math.abs(east / M - (x0 + d))).toBeLessThan(0.6);
    // the way's last 2.8 cells or so are lifted: the ballast stops well short of the bridge
    expect(east).toBeLessThan(18);
    // and the zone ends with it
    const zone = c.shapes.find((s) => s.kind === 'railZone' && s.source === lines[0])!;
    let zEast = -Infinity;
    for (let k = 0; k < zone.tris.length; k += 2) zEast = Math.max(zEast, zone.tris[k]);
    expect(Math.abs(zEast - east)).toBeLessThan(1e-9);
  });
  it('gives the ballast the track’s attributes, segment by segment', () => {
    const c = buildGroundCover(TILE, GRID, data([rail([[4, 20], [30, 20], [60, 26]])]));
    const s = c.shapes[c.locate(45, 23)];
    expect(s.kind).toBe('ballast');
    expect(s.attr!.segs.length).toBe(2);
    expect(s.attr!.segAt(45, 23)).toBe(1);
    expect(s.attr!.segAt(10, 20)).toBe(0);
  });
  it('a pitch carries its paint, a helipad point a 16 m square', () => {
    const w = 100 * M, h = 64 * M;
    const pitch: OsmArea = { tags: { leisure: 'pitch', sport: 'soccer' }, rings: [[[30, 30], [30 + w, 30], [30 + w, 30 + h], [30, 30 + h]].map(([x, y]) => { const ll = gridLatLon(TILE, x, y, GRID); return [ll.lon, ll.lat]; })] };
    const ll = gridLatLon(TILE, 20, 32, GRID);
    const pad: OsmPoint = { at: [ll.lon, ll.lat], tags: { aeroway: 'helipad' } };
    const c = buildGroundCover(TILE, GRID, data([], [pitch], [pad]));
    expect(c.shapes.map((s) => s.kind)).toEqual(['aeroArea', 'pitchPaint', 'pitch', 'belt']);
    expect(triArea(c.shapes[0])).toBeCloseTo(256 * M * M, 4);
    const paint = c.shapes[1];
    expect(paint.source).toBe(pitch);
    // the touch lines: 0.12 m strips along the pitch's sides
    expect(c.locate(30 + w / 4, 30 + 0.03 * M)).toBe(1);
    expect(c.locate(30 + w / 4, 30 + h / 4)).toBe(2);
    expect(paint.outline.length).toBeGreaterThan(0);
  });
  it('lays the pitch paint under every line the mesh draws of it, soccer and baseball', () => {
    const lls = (pts: [number, number][]) => pts.map(([x, y]): [number, number] => { const p = gridLatLon(TILE, x, y, GRID); return [p.lon, p.lat]; });
    const c0 = Math.cos(0.3), s0 = Math.sin(0.3);
    const soccer: OsmArea = { tags: { leisure: 'pitch', sport: 'soccer' }, rings: [lls([[-52.5, -34], [52.5, -34], [52.5, 34], [-52.5, 34]].map(([x, y]): [number, number] => [20 + (x * c0 - y * s0) * M, 20 + (x * s0 + y * c0) * M]))] };
    const baseball: OsmArea = { tags: { leisure: 'pitch', sport: 'baseball' }, rings: [lls([[40, 40], [44, 40.3], [43.5, 43], [41, 44.2], [40.2, 44]])] };
    const areas = [soccer, baseball];
    const tin = buildTerrainTin(TILE, GRID, new Float32Array((GRID + 1) * (GRID + 1)).fill(100));
    const mesh = buildOsmMesh({ tile: TILE, detail: 'full', tin, sampleHeight: tinSampler(tin, TILE), data: { lines: [], areas, points: [], buildings: [] } });
    const c = buildGroundCover(TILE, GRID, data([], areas));
    const toLattice = tileLattice(TILE, GRID), centre = tileCenter(TILE);
    const lattice = (k: number) => { const ll = enuToLatLon(centre, mesh.pitchLines[k], -mesh.pitchLines[k + 2], 0); return toLattice([ll.lon, ll.lat]); };
    /** metres from (x, y) to the nearest triangle of shape s */
    const off = (s: CoverShape, [x, y]: [number, number]): number => {
      let best = Infinity;
      for (let t = 0; t < s.tris.length; t += 6) {
        const [ax, ay, bx, by, cx, cy] = s.tris.subarray(t, t + 6);
        const sides = [(bx - ax) * (y - ay) - (by - ay) * (x - ax), (cx - bx) * (y - by) - (cy - by) * (x - bx), (ax - cx) * (y - cy) - (ay - cy) * (x - cx)];
        if (sides.every((v) => v >= 0) || sides.every((v) => v <= 0)) return 0;
        for (const [px, py, qx, qy] of [[ax, ay, bx, by], [bx, by, cx, cy], [cx, cy, ax, ay]]) {
          const dx = qx - px, dy = qy - py, f = Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy)));
          best = Math.min(best, Math.hypot(x - px - dx * f, y - py - dy * f) / M);
        }
      }
      return best;
    };
    const seen = new Set<number>();
    expect(mesh.pitchLines.length).toBeGreaterThan(100);
    // the mesh's lines come in pairs of vertices: the middle of each piece is on the paint (its ends
    // are on its edge where a strip ends square, and the mesh keeps them in float32)
    for (let k = 0; k < mesh.pitchLines.length; k += 8) {
      const p = lattice(k), q = lattice(k + 4);
      const at = c.locate((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(c.shapes[at].kind).toBe('pitchPaint');
      expect(off(c.shapes[at], p)).toBeLessThan(1e-4);
      expect(off(c.shapes[at], q)).toBeLessThan(1e-4);
      seen.add(at);
    }
    // the lines of both pitches, each on its own paint
    expect(seen.size).toBe(2);
  });
  it('closes the outline of a stretch cut where the lift begins or ends (square there)', () => {
    const lines = railOverRoad();
    const c = buildGroundCover(TILE, GRID, data(lines));
    // the western approach: round where it starts, square where it rises; the eastern: square where it lands, round at its end
    const cut = c.shapes.filter((s) => (s.kind === 'ballast' || s.kind === 'railZone') && (s.source === lines[0] || s.source === lines[2]));
    expect(cut.length).toBe(4);
    for (const s of cut) {
      const ls = loops(s.outline);
      expect(ls.length).toBe(1);
      const [a, b] = [ls[0][0], ls[0][ls[0].length - 1]];
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(1e-9);
      // the body and half a 12-gon beyond its round end: the triangles, once
      expect(shoelace(ls[0])).toBeCloseTo(triArea(s), 9);
    }
  });
  it('a bridge the levels leave on the ground is a cover like any way: a taxiway bridge, an aqueduct', () => {
    const taxiway = road({ aeroway: 'taxiway', bridge: 'yes' }, [[10, 20], [54, 20]]);
    const aqueduct = road({ waterway: 'canal', bridge: 'aqueduct' }, [[10, 44], [54, 44]]);
    for (const roads of [undefined, roadsOf([taxiway, aqueduct])]) {
      const c = buildGroundCover(TILE, GRID, data([taxiway, aqueduct]), roads);
      const lifted = coverLifted(roads, buildRoadLevels([taxiway, aqueduct], [], enuOf));
      expect(lifted(aqueduct, 100) || lifted(taxiway, 100)).toBe(false);
      expect(c.shapes[c.locate(32, 44)].kind).toBe('water');
      expect(c.shapes[c.locate(32, 20)].kind).toBe('runway');
    }
  });

  it('uses distinct runway and taxiway defaults and respects explicit pavement on lines and areas', () => {
    for (const aeroway of ['runway', 'taxiway']) {
      const fallback = aeroway === 'runway' ? RAMP.AIRFIELD_ASPHALT : RAMP.AIRFIELD_CONCRETE;
      expect(classifyLine({ aeroway })?.ramp).toBe(fallback);
      expect(classifyArea({ aeroway }, DEFAULT_AREA_STYLES)?.ramp).toBe(fallback);
      expect(classifyLine({ aeroway, surface: 'concrete' })?.ramp).toBe(RAMP.AIRFIELD_CONCRETE);
      expect(classifyLine({ aeroway, surface: 'asphalt' })?.ramp).toBe(RAMP.AIRFIELD_ASPHALT);
    }
  });

  it.each([['asphalt', false], ['concrete', false], ['gravel', true]] as const)('sets the snow flag consistently for %s aircraft surfaces', (surface, snow) => {
    const runway = road({ aeroway: 'runway', surface }, [[10, 20], [54, 20]]);
    const apron: OsmArea = { rings: [square(20, 40, 10)], tags: { aeroway: 'apron', surface } };
    const c = buildGroundCover(TILE, GRID, data([runway], [apron]));
    for (const [source, ramp] of [[runway, classifyLine(runway.tags)?.ramp], [apron, classifyArea(apron.tags, DEFAULT_AREA_STYLES)?.ramp]] as const) {
      const shape = c.shapes.find((s) => s.source === source);
      expect(shape).toBeDefined();
      const cover = coverRamp(shape!, DEFAULT_AREA_STYLES, undefined);
      expect(cover).toBe(ramp);
      expect(Boolean(cover & SNOW_FLAG)).toBe(snow);
    }
  });

  it('ends a way’s cover where its bridge begins, mitred onto it: nothing of it past the joint', () => {
    const west = road({ highway: 'tertiary', name: 'west' }, [[10, 32], [30, 32]]);
    const lines = [west, road({ highway: 'tertiary', bridge: 'yes', layer: '1' }, [[30, 32], [34, 32]]), road({ highway: 'tertiary' }, [[34, 32], [54, 32]]), road({ highway: 'residential' }, [[32, 20], [32, 44]])];
    const c = buildGroundCover(TILE, GRID, data(lines), roadsOf(lines));
    const s = c.shapes.find((sh) => sh.kind === 'carriageway' && sh.source === west)!;
    let east = -Infinity;
    for (let k = 0; k < s.tris.length; k += 2) east = Math.max(east, s.tris[k]);
    expect(east).toBeLessThan(30 + 1e-6);
    expect(east).toBeGreaterThan(30 - 1e-6);
  });

  it('keeps the ends of the ground ways at a junction a bridge ends at: only the lifted way changes', () => {
    // two streets meeting at an angle where a bridge (over a road) begins
    const a = road({ highway: 'tertiary', name: 'a' }, [[10.2, 30.3], [30.1, 32.2]]), b = road({ highway: 'tertiary', name: 'b' }, [[30.1, 32.2], [40.4, 50.1]]);
    const bridged = [a, b, road({ highway: 'tertiary', bridge: 'yes', layer: '1' }, [[30.1, 32.2], [36.3, 20.1]]), road({ highway: 'residential' }, [[30.2, 25.3], [37.3, 27.4]])];
    const outlineOf = (lines: OsmLine[], way: OsmLine) => {
      const c = buildGroundCover(TILE, GRID, data(lines), roadsOf(lines));
      return c.shapes.find((sh) => sh.kind === 'carriageway' && sh.source === way)!.outline;
    };
    expect(outlineOf(bridged, a)).toEqual(outlineOf([a, b], a));
    expect(outlineOf(bridged, b)).toEqual(outlineOf([a, b], b));
  });

  it('ends a river’s water square where it goes into a culvert, as its bed stops there (road-pull)', () => {
    const canal = road({ waterway: 'canal' }, [[10, 32], [32, 32]]), culvert = road({ waterway: 'canal', tunnel: 'culvert' }, [[32, 32], [54, 32]]);
    const lines = [canal, culvert];
    const water = buildGroundCover(TILE, GRID, data(lines), roadsOf(lines)).shapes.find((s) => s.kind === 'water')!;
    // nothing of it past the portal: its round cap at the other end only
    expect(Math.max(...water.outline.flat().map(([x]) => x))).toBeCloseTo(32, 6);
    expect(Math.min(...water.outline.flat().map(([x]) => x))).toBeLessThan(10 - 3.9 * M);
  });
  it('skips what lies wholly outside the tile', () => {
    const c = buildGroundCover(TILE, GRID, data([road({ highway: 'primary' }, [[-40, -10], [-20, -10]]), rail([[70, 70], [90, 70]])], [park(square(-20, 30, 5))]));
    expect(c.shapes).toEqual([]);
    expect(c.locate(32, 32)).toBe(-1);
  });
  it('ranks the covers as the plan does', () => {
    expect(Object.entries(COVER_RANK).sort((a, b) => a[1] - b[1]).map(([k]) => k)).toEqual([
      'runway', 'aeroArea', 'zebra', 'carriageway', 'path', 'shoulder', 'ballast', 'water', 'railZone', 'carPark', 'pitchPaint', 'pitch', 'pool', 'piste', 'tulips', 'glacier', 'area', 'zone', 'belt',
    ]);
  });
  it('an open pool lies over the garden it is in, in its own turquoise; an indoor one is no cover', () => {
    const garden: OsmArea = { ...park(square(20, 20, 10)), tags: { leisure: 'garden' } };
    // a pool about 22 × 22 m in it
    const pool: OsmArea = { ...park(square(22, 22, 11 * M)), tags: { leisure: 'swimming_pool' } };
    const c = buildGroundCover(TILE, GRID, data([], [garden, pool]));
    expect(c.shapes.map((s) => s.kind)).toEqual(['pool', 'area', 'belt']);
    expect(c.locate(22, 22)).toBe(0);
    expect(c.locate(15, 15)).toBe(1);
    expect(withoutPavingDirection(coverRamp(c.shapes[0], DEFAULT_AREA_STYLES, [90, 120, 60]))).toBe(RAMP.POOL);
    expect(classifyArea({ ...pool.tags, natural: 'water' }, DEFAULT_AREA_STYLES)).toMatchObject({ ramp: RAMP.POOL, water: true });
    expect(classifyArea({ ...pool.tags, natural: 'water', indoor: 'yes' }, DEFAULT_AREA_STYLES)).toBeUndefined();
    const indoor = buildGroundCover(TILE, GRID, data([], [{ ...pool, tags: { leisure: 'swimming_pool', indoor: 'yes' } }]));
    expect(indoor.shapes).toEqual([]);
    expect(isOpenPool({ leisure: 'swimming_pool', location: 'roof' })).toBe(false);
    // a covered pool is still drawn
    expect(isOpenPool({ leisure: 'swimming_pool', covered: 'yes' })).toBe(true);
    expect(overpassQuery(TILE, 'full')).toContain('way["leisure"~"park|pitch|golf_course|swimming_pool|track|stadium"];');
  });
  it('a town’s zone lies under the park and the pool in it, whichever came first; open land is an area', () => {
    const town: OsmArea = { ...park(square(20, 20, 16)), tags: { landuse: 'residential' } };
    const green: OsmArea = { ...park(square(20, 20, 6)), tags: { leisure: 'park' } };
    const pool: OsmArea = { ...park(square(30, 30, 8 * M)), tags: { leisure: 'swimming_pool' } };
    for (const areas of [[town, green, pool], [pool, green, town]]) {
      const c = buildGroundCover(TILE, GRID, data([], areas));
      expect(c.shapes.map((s) => s.kind)).toEqual(['pool', 'area', 'zone', 'belt', 'belt']);
      expect(c.shapes[2].source).toBe(town);
      expect(c.shapes[c.locate(20, 20)].source).toBe(green);
      expect(c.shapes[c.locate(30, 30)].source).toBe(pool);
      expect(c.shapes[c.locate(10, 10)].source).toBe(town);
      // the town's ground: the climate's colour under it pulled to the zone's own
      expect(coverRamp(c.shapes[2], DEFAULT_AREA_STYLES, [122, 126, 70])).toBe(snowy(colourOf(filterColour([122, 126, 70], DEFAULT_AREA_STYLES.residential))));
    }
    for (const tags of [{ landuse: 'meadow' }, { natural: 'grassland' }, { landuse: 'cemetery' }, { amenity: 'grave_yard' }, { landuse: 'quarry' }] as Record<string, string>[]) {
      expect(buildGroundCover(TILE, GRID, data([], [{ ...town, tags }])).shapes.map((s) => s.kind)).toEqual(['area', 'belt']);
    }
    for (const tags of [{ landuse: 'industrial' }, { landuse: 'retail' }] as Record<string, string>[]) {
      expect(buildGroundCover(TILE, GRID, data([], [{ ...town, tags }])).shapes.map((s) => s.kind)).toEqual(['zone', 'belt']);
    }
  });
});

describe('coverLifted', () => {
  const enu = (lon: number, lat: number): [number, number] => { const [e, n] = latLonToEnu(tileCenter(TILE), lat, lon, 0); return [e, -n]; };
  const lines = railOverRoad();
  const plain = buildRoadLevels(lines, [], ([lon, lat]) => enu(lon, lat));
  it('without the roads’ heights: lifted where the levels lift it', () => {
    const lifted = coverLifted(undefined, plain);
    expect(lifted(lines[0], 0)).toBe(false);
    expect(lifted(lines[1], 10)).toBe(true);
    const len = metresOf(...lines[0].points[1])[0] - metresOf(...lines[0].points[0])[0];
    expect(lifted(lines[0], len - 1)).toBe(true);
  });
  it('a network bridge’s deck less than DECK_CLEAR_M over the raw DEM under it is a cover like any way: lifted where it rises over it', () => {
    // flat DEM at 500 m: a 20 m tertiary bridge rising to 502 m at its middle over a canal (8 m
    // wide, its water 2.5 m down): lifted where it stands 0.3 m or more over the DEM, 8.5 m either
    // side of its middle, whatever the pulled ground under it (the same in every tile that has it)
    const s = 10 * M;
    const bridge = road({ highway: 'tertiary', bridge: 'yes', layer: '1' }, [[32, 32 - s], [32, 32 + s]]);
    const all = [road({ highway: 'tertiary' }, [[32, 4], [32, 32 - s]]), bridge, road({ highway: 'tertiary' }, [[32, 32 + s], [32, 60]]), road({ waterway: 'canal' }, [[4, 32], [60, 32]])];
    const net = buildRoadNet(all), b = net.ways.findIndex((w) => w.line === bridge);
    const dem = new Float64Array(net.samples.length).fill(500);
    const z = Float64Array.from(net.samples, (p) => (p.way === b ? 500 + 2 * (1 - Math.abs(p.d - 10) / 10) : net.ways[p.way].water ? 497.5 : 500));
    const roads = { net, z, dem };
    const lifted = coverLifted(roads, buildRoadLevels(all, [], ([lon, lat]) => enu(lon, lat)), bridgeDecks(TILE, GRID, roads, ([lon, lat]) => enu(lon, lat)));
    expect([1, 2, 10, 18, 19].map((d) => lifted(bridge, d))).toEqual([false, true, true, true, false]);
    // its cover: the asphalt at both its ends, none over the middle (the deck's)
    const c = buildGroundCover(TILE, GRID, data(all), roads);
    expect(c.shapes.filter((sh) => sh.kind === 'carriageway' && sh.source === bridge).length).toBe(2);
    expect(c.shapes[c.locate(32, 32)].kind).toBe('water');
  });
  it('paves the gaps on both skew banks of a shared deck while keeping the canal open', () => {
    const p = (x: number, y: number): [number, number] => [32 + x * M, 32 + y * M];
    const tags = { layer: '1', bridge: 'yes', surface: 'sett' };
    const main = road({ ...tags, highway: 'residential', lanes: '2' }, [p(-17, 0), p(17, 0)]);
    const sidewalk = { ...tags, highway: 'footway', footway: 'sidewalk' };
    const left = road(sidewalk, [p(17, 5.5), p(-17, 5.5)]);
    const right = road(sidewalk, [p(-17, -5.5), p(17, -5.5)]);
    const lines = [main, left, right, road({ waterway: 'canal' }, [p(0, -20), p(0, 20)])];
    const outline = road({}, [p(-17, 0), p(-17, 7), p(17, 7), p(17, 0), p(17, -7), p(-17, -7), p(-17, 0)]);
    const area = { tags: { man_made: 'bridge', layer: '1' }, rings: [outline.points] };
    const net = buildRoadNet(lines), dem = new Float64Array(net.samples.length).fill(100);
    // Both sidewalk spans start a metre farther into the channel on one bank.
    const over: [number, number][][] = [[[9, 25]], [[8, 24]], [[8, 24]], []];
    const deckGroups = new Map([[main, main], [left, main], [right, main]]);
    const roads = { net, z: dem, dem, over, deckGroups };
    const cover = buildGroundCover(TILE, GRID, data(lines, [area]), roads);
    const at = (x: number, y: number) => cover.shapes[cover.locate(...p(x, y))]?.kind;
    for (const side of [-1, 1]) {
      for (const x of [-15, -10, -8.1, 8.1, 10, 15]) expect(at(x, side * 4)).toBe('path');
      expect(at(0, side * 4)).toBe('water');
      expect(at(12, side * 7.5)).toBeUndefined();
    }
    expect(at(12, 0)).toBe('carriageway');
    const separate = buildGroundCover(TILE, GRID, data(lines), roads);
    expect(separate.locate(...p(12, 4))).toBe(-1);
  });
  it('a bridge level with the DEM over nothing mapped (an unmapped dip) is a cover; over a mapped way it crosses, lifted', () => {
    // flat DEM at 500 m: a 20 m tertiary bridge level with its approaches; then a canal mapped under its middle
    const s = 10 * M;
    const bridge = road({ highway: 'tertiary', bridge: 'yes', layer: '1' }, [[32, 32 - s], [32, 32 + s]]);
    const ends = [road({ highway: 'tertiary' }, [[32, 4], [32, 32 - s]]), bridge, road({ highway: 'tertiary' }, [[32, 32 + s], [32, 60]])];
    for (const [lines, expected] of [[ends, [false, false, false]], [[...ends, road({ waterway: 'canal' }, [[4, 32], [60, 32]])], [false, true, false]]] as const) {
      const net = buildRoadNet([...lines]);
      const roads = roadSurfaceOf(TILE, { lines: [...lines], areas: [] }, net, new Float64Array(net.samples.length).fill(500));
      const lifted = coverLifted(roads, buildRoadLevels([...lines], [], ([lon, lat]) => enu(lon, lat)), bridgeDecks(TILE, GRID, roads, ([lon, lat]) => enu(lon, lat)));
      // over the canal: its half width (4 m) and its bank (0.3 m) either side of its axis
      expect([2, 10, 18].map((d) => lifted(bridge, d))).toEqual(expected);
      expect([6, 14].map((d) => lifted(bridge, d))).toEqual([lines.length > 3, lines.length > 3]);
      expect([5.5, 14.5].map((d) => lifted(bridge, d))).toEqual([false, false]);
    }
  });
  it('a bridge level with the DEM over a way it crosses keeps its whole reach lifted, a road along that way’s bank or none', () => {
    // the same bridge over the canal; a bank road along the canal, 4 m from its axis, ends 1 m short
    // of the bridge's axis: its bed (the shoulder too) lies under the deck's width, inside the canal's
    const s = 10 * M;
    const bridge = road({ highway: 'tertiary', bridge: 'yes', layer: '1' }, [[32, 32 - s], [32, 32 + s]]);
    const bank = road({ highway: 'residential' }, [[4, 32 - 4 * M], [32 - M, 32 - 4 * M]]);
    const lines = [road({ highway: 'tertiary' }, [[32, 4], [32, 32 - s]]), bridge, road({ highway: 'tertiary' }, [[32, 32 + s], [32, 60]]), road({ waterway: 'canal' }, [[4, 32], [60, 32]]), bank];
    const net = buildRoadNet(lines);
    const roads = roadSurfaceOf(TILE, { lines, areas: [] }, net, new Float64Array(net.samples.length).fill(500));
    // the canal's reach [5.7, 14.3], the bank road's bed (round 6 m) inside it
    expect(roads.over![net.ways.findIndex((w) => w.line === bridge)].map((r) => r.map((v) => +v.toFixed(2)))).toEqual([[5.7, 14.3]]);
    const lifted = coverLifted(roads, buildRoadLevels(lines, [], ([lon, lat]) => enu(lon, lat)), bridgeDecks(TILE, GRID, roads, ([lon, lat]) => enu(lon, lat)));
    expect([2, 5.5, 5.8, 6, 7, 10, 14, 14.5].map((d) => lifted(bridge, d))).toEqual([false, false, true, true, true, true, true, false]);
  });
  it('a way of the network with heights: lifted only on a bridge', () => {
    const roadBridge = road({ highway: 'tertiary', bridge: 'yes', layer: '1' }, [[30, 6], [30, 8]]);
    const approach = road({ highway: 'tertiary' }, [[30, 8], [30, 20]]);
    const under = road({ highway: 'primary' }, [[25, 7], [35, 7]]);
    const all = [roadBridge, approach, under];
    const levels = buildRoadLevels(all, [], ([lon, lat]) => enu(lon, lat));
    expect(levels.liftAt(approach, 1)).toBeGreaterThan(LIFT_EPS_M);
    const net = buildRoadNet(all);
    const lifted = coverLifted({ net, z: new Float64Array(net.samples.length).fill(100) }, levels);
    expect(lifted(approach, 1)).toBe(false);
    expect(lifted(roadBridge, 1)).toBe(true);
    // without a height the network's way lifts as without them
    const holed = new Float64Array(net.samples.length).fill(100);
    const k = net.ways.findIndex((w) => w.line === approach);
    holed[net.ways[k].first] = NaN;
    expect(coverLifted({ net, z: holed }, levels)(approach, 1)).toBe(true);
  });

  describe('transition belts', () => {
    /** a star: long and short spikes, its sides about as long as the belt is wide */
    const star = (cx: number, cy: number): [number, number][] => Array.from({ length: 24 }, (_, k) => {
      const a = (2 * Math.PI * k) / 24, r = (k % 2 ? 15 : 40 + 10 * (k % 4)) * M;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    });
    const distToRing = (ring: [number, number][], [x, y]: [number, number]) => Math.min(...ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0;
      return Math.hypot(x - a[0] - dx * u, y - a[1] - dy * u);
    }));

    it('lies BELT_M round an area, under it and under every other cover', () => {
      // a road along the park's south side, 10 m off it
      const c = buildGroundCover(TILE, GRID, data([road({ highway: 'primary' }, [[4, 24 + 10 * M], [60, 24 + 10 * M]])], [park(square(32, 20, 4))]));
      const belt = c.shapes.findIndex((s) => s.kind === 'belt'), area = c.shapes.findIndex((s) => s.kind === 'area');
      expect(belt).toBe(c.shapes.length - 1);
      expect(c.locate(32, 20)).toBe(area);
      // 10 m and 30 m north of the park's north side
      expect(c.locate(32, 16 - 10 * M)).toBe(belt);
      expect(c.locate(32, 16 - 30 * M)).toBe(-1);
      // the road through its south belt is the road's
      expect(c.shapes[c.locate(32, 24 + 10 * M)].kind).toBe('carriageway');
    });

    it('is drawn halfway from the ground’s own colour to the area’s', () => {
      for (const tags of [{ leisure: 'park' }, { landuse: 'farmland' }, { landuse: 'residential' }, { natural: 'wood' }] as Record<string, string>[]) {
        const c = buildGroundCover(TILE, GRID, data([], [{ ...park(square(32, 32, 4)), tags }]));
        const belt = c.shapes.find((s) => s.kind === 'belt')!, own = c.shapes.find((s) => s.kind !== 'belt')!;
        const ground: [number, number, number] = [122, 126, 70];
        const mid = filterColour(ground, halfFilter(classifyArea(tags, DEFAULT_AREA_STYLES)!.filter!));
        expect(coverRamp(belt, DEFAULT_AREA_STYLES, ground)).toBe(snowy(colourOf(mid)));
        const full = filterColour(ground, classifyArea(tags, DEFAULT_AREA_STYLES)!.filter!);
        for (let i = 0; i < 3; i++) expect(mid[i]).toBeCloseTo((ground[i] + full[i]) / 2, 6);
        expect(coverRamp(own, DEFAULT_AREA_STYLES, ground)).toBe(snowy(colourOf(full)));
      }
    });

    it('none round water, pools, car parks, aerodromes, buildings, a tarmac pitch or a cliff', () => {
      for (const tags of [{ natural: 'water' }, { leisure: 'swimming_pool' }, { amenity: 'parking' }, { aeroway: 'apron' }, { building: 'yes' },
        { leisure: 'pitch', surface: 'asphalt' }, { natural: 'bare_rock', [CLIFF_TAG]: 'yes' }] as Record<string, string>[]) {
        const c = buildGroundCover(TILE, GRID, data([], [{ ...park(square(32, 32, 4)), tags }]));
        expect(c.shapes.some((s) => s.kind === 'belt'), JSON.stringify(tags)).toBe(false);
      }
      // and none at all when asked
      expect(buildGroundCover(TILE, GRID, data([], [park(square(32, 32, 4))]), undefined, false).shapes.map((s) => s.kind)).toEqual(['area']);
    });

    it('fills its hole too, and its edge is its triangles’ own boundary however spiky the area', () => {
      const ring = star(30, 30), hole = square(30, 30, 8 * M);
      const c = buildGroundCover(TILE, GRID, data([], [park(ring, hole)]));
      const si = c.shapes.findIndex((s) => s.kind === 'belt'), belt = c.shapes[si], r = BELT_M * M;
      // in the hole: the belt's
      expect(c.locate(30, 30)).toBe(si);
      // every point of its edge BELT_M from the rings (to its discs' chords) and outside the area
      for (const l of belt.outline) for (const p of l) {
        const d = Math.min(distToRing(ring, p), distToRing(hole, p));
        expect(d).toBeGreaterThan(r * Math.cos(Math.PI / capSides(BELT_M, 0.05)) - 1e-6);
        expect(d).toBeLessThan(r * Math.SQRT2 + 1e-6);
        expect(c.locate(...p, (sj) => sj === si)).not.toBe(c.shapes.findIndex((s) => s.kind === 'area'));
      }
      // across the plane: in the belt's triangles (but the area's) exactly within BELT_M of the rings, to the discs' chords
      const sag = r * (1 - Math.cos(Math.PI / capSides(BELT_M, 0.05)));
      for (let x = 30 - 4; x <= 30 + 4; x += 0.0137) for (let y = 30 - 4; y <= 30 + 4; y += 0.0149) {
        const d = Math.min(distToRing(ring, [x, y]), distToRing(hole, [x, y]));
        if (Math.abs(d - r) <= sag + 1e-6) continue;
        const at = c.locate(x, y, (sj) => c.shapes[sj].kind !== 'belt');
        expect(at === si, `${x}, ${y}`).toBe(d < r);
      }
    });
  });
});
