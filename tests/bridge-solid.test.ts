import { describe, expect, it } from 'vitest';
import { ELEVATED_SURFACE_FLAG, PAVING_DIRECTION_MASK, PAVING_DIRECTION_SHIFT, PAVING_DIRECTION_STEPS, TIMBER_DECK_UV, withGlow } from '../src/engine/palette';
import { enuToLatLon, latLonToEnu, tileCenter } from '../src/world/geodesy';
import { buildOsmMesh, classifyLine } from '../src/world/osm-mesher';
import { underbridges } from '../src/world/underbridge';
import type { PackedMesh } from '../src/world/mesh-buffers';
import { data, M, osmMeshOf, road, TILE } from './roads-helpers';

type Point = [number, number, number];
type Face = [Point, Point, Point];
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normal = ([a, b, c]: Face) => cross(sub(b, a), sub(c, a));
const edges = (f: Face) => f.map((a, i) => sub(f[(i + 1) % 3], a));

/** Separating axes for triangle interiors, including coplanar overlaps. */
function overlaps(a: Face, b: Face) {
  const u = normal(a), v = normal(b);
  const ea = edges(a), eb = edges(b);
  const coplanar = Math.hypot(...cross(u, v)) < 1e-7 * Math.hypot(...u) * Math.hypot(...v);
  const axes = coplanar ? [...ea, ...eb].map(e => cross(u, e)) : [u, v, ...ea.flatMap(e => eb.map(f => cross(e, f)))];
  if (coplanar && Math.abs(dot(sub(a[0], b[0]), u)) > 1e-6 * Math.hypot(...u)) return false;
  for (const axis of axes) {
    const len = Math.hypot(...axis);
    if (len < 1e-12) continue;
    const p = a.map(x => dot(x, axis)), q = b.map(x => dot(x, axis));
    if (Math.max(...p) <= Math.min(...q) + 1e-6 * len || Math.max(...q) <= Math.min(...p) + 1e-6 * len) return false;
  }
  return true;
}

function faces(mesh: PackedMesh, include: (i: number) => boolean): Face[] {
  const result: Face[] = [];
  for (let i = 0; i < mesh.ramps.length; i += 3) {
    if (!include(i)) continue;
    const p = (v: number): Point => [mesh.vertices[v * 6], mesh.vertices[v * 6 + 1], mesh.vertices[v * 6 + 2]];
    result.push([p(i), p(i + 1), p(i + 2)]);
  }
  return result;
}

/** Follow shared edges from the wearing surface into the structural mesh.
 * Piers, bracing and alpha-tested fence cards are separate components. */
function checkShell(mesh: ReturnType<typeof buildOsmMesh>) {
  const deck = faces(mesh.roads, i => !!(mesh.roads.ramps[i] & ELEVATED_SURFACE_FLAG));
  expect(deck.length).toBeGreaterThan(0);
  const all = deck.concat(faces(mesh.bridges, i => (mesh.bridges.attrs?.[5 * i + 3] ?? 0) >= 0));
  const uses = new Map<string, number[]>();
  const directed = (f: Face) => f.map((p, i) => [String(p), String(f[(i + 1) % 3])]);
  for (const [i, f] of all.entries()) for (const [a, b] of directed(f)) {
    const key = a + '/' + b;
    uses.set(key, [...(uses.get(key) ?? []), i]);
  }
  const shell = new Set([0]), vertices = new Set<string>();
  for (const i of shell) {
    const f = all[i];
    expect(Math.hypot(...normal(f))).toBeGreaterThan(1e-8);
    for (const [a, b] of directed(f)) {
      vertices.add(a);
      const reverse = uses.get(b + '/' + a) ?? [];
      expect(reverse, 'Unpaired or reversed edge ' + a + ' to ' + b).toHaveLength(1);
      shell.add(reverse[0]);
    }
  }
  for (const i of deck.keys()) expect(shell.has(i), 'Detached road triangle ' + i).toBe(true);
  expect(vertices.size - shell.size / 2).toBe(2);
  for (const i of shell) for (const j of shell) {
    if (j >= i || !overlaps(all[i], all[j])) continue;
    throw new Error('Intersecting faces ' + JSON.stringify([all[i], all[j]]));
  }
  return deck;
}

const at = (x: number, z: number): [number, number] => [32 + x * M, 32 + z * M];
const bridge = { highway: 'footway', bridge: 'yes', width: '1', layer: '1', surface: 'wood' };
const crossing = road({ highway: 'residential' }, [at(-30, 10), at(30, 10)]);
const flat = () => 100;

describe('bridge shell in the final tile buffers', () => {
  it.each([['1', 3.5], ['3', 3.5], ['3', 5.6]] as const)(
    'meets a bank street and both staggered sidewalks on one grade (road layer %s, sidewalk end at %s m)',
    (layer, walkEnd) => {
      // Barış Manço Bulvarı, Fethiye. The sidewalk ways run back towards
      // the crossing and end inside the bank street.
      const span = road({ highway: 'tertiary', lanes: '2', bridge: 'yes', layer }, [at(0, 0), at(48, 0)]);
      const walks = [-4.5, 3].map(z => road({ highway: 'footway', footway: 'sidewalk', bridge: 'yes', layer: '1' },
        [at(39, z), at(walkEnd, z)]));
      const bank = road({ highway: 'tertiary' }, [at(0, -80), at(0, -4), at(0, 0)]);
      const { opts, cover } = osmMeshOf(data([
        span, ...walks, bank, road({ highway: 'residential' }, [at(0, 0), at(0, 3), at(0, 80)]),
        road({ highway: 'footway', footway: 'crossing' }, [at(-5, -4), at(0, -4), at(walkEnd, -4.5)]),
        road({ waterway: 'stream', width: '8' }, [at(24, -80), at(24, 80)]),
      ]), flat);
      for (const walk of walks) expect(opts.roads!.deckGroups?.get(walk)).toBe(span);
      const mesh = buildOsmMesh({ ...opts, cover });
      const deck = faces(mesh.roads, i => !!(mesh.roads.ramps[i] & ELEVATED_SURFACE_FLAG)).flat();
      const kerb = classifyLine(bank.tags)!.width / 2 + classifyLine(bank.tags)!.shoulder!;
      expect(Math.min(...deck.map(p => p[0]))).toBeCloseTo(kerb, 1);
      const seam = deck.filter(p => Math.abs(p[0] - kerb) < 0.04);
      expect(seam.some(p => p[2] < -4)).toBe(true);
      expect(seam.some(p => p[2] > 3)).toBe(true);
      for (const [x, y, z] of seam) {
        const { lon, lat } = enuToLatLon(tileCenter(TILE), x, -z, 0);
        expect(Math.abs(opts.sampleHeight(lon, lat) - y)).toBeLessThan(0.02);
      }
      for (let i = 0; i < mesh.signs.length; i += 5) {
        expect(mesh.signs[i] < kerb || Math.abs(mesh.signs[i + 2]) > 3.5).toBe(true);
      }
    },
  );

  it('keeps the entire deck above a covered slip road at a skew landing', () => {
    const low = road({ highway: 'primary_link', lanes: '2', covered: 'yes' }, [at(-60, 0), at(60, 0)]);
    const sidewalk = road({ highway: 'footway', layer: '-1', covered: 'yes' }, [at(-60, 6), at(60, 6)]);
    const street = { highway: 'primary', lanes: '4' };
    const span = road({ ...street, bridge: 'yes', layer: '1' }, [at(-25, -25), at(8, 8)]);
    const bank = road(street, [at(8, 8), at(38, 38)]);
    const { opts, cover } = osmMeshOf(data(underbridges([low, sidewalk, span, bank])), flat);
    const mesh = buildOsmMesh({ ...opts, cover });
    const deck = faces(mesh.roads, i => !!(mesh.roads.ramps[i] & ELEVATED_SURFACE_FLAG)).flat();
    const over = deck.filter(([, , z]) => Math.abs(z) < 9);
    expect(over.length).toBeGreaterThan(0);
    for (const [, y] of over) expect(y).toBeGreaterThan(104);
    for (const p of sidewalk.points) expect(opts.sampleHeight(...p)).toBeCloseTo(100, 1);
  });

  it.each([false, true])('keeps both side paths open on a short promenade bridge (reversed: %s)', reversed => {
    // Fethiye: the two paths along the canal join the promenade on the same side.
    const promenade = { highway: 'pedestrian', surface: 'unhewn_cobblestone', width: '5' };
    const path = { highway: 'footway', width: '2' };
    const ends = [at(0, 0), at(0, 9.98)];
    const span = road({ ...promenade, bridge: 'yes', layer: '1' }, reversed ? [...ends].reverse() : ends);
    const approach = road({ ...path, width: '4' }, [at(0, -30), ends[0]]);
    const { opts, cover } = osmMeshOf(data([
      span, approach, road(promenade, [ends[1], at(0, 40)]),
      road(path, [ends[0], at(20, -3)]), road(path, [ends[1], at(20, 6.98)]),
      road({ waterway: 'canal', layer: '-1', width: '8' }, [at(-30, 5), at(30, 5)]),
    ]), flat);
    // The narrower approach must not leave a round cap projecting into the canal.
    const bank = cover.shapes.find(s => s.source === approach && s.kind === 'path')!;
    expect(Math.max(...bank.outline.flat().map(p => p[1]))).toBeCloseTo(ends[0][1], 6);
    const mesh = buildOsmMesh({ ...opts, cover });
    const deck = checkShell(mesh).flat();
    const c = tileCenter(TILE);
    const [lon0, lat0] = span.points[reversed ? 1 : 0];
    const [x0, n0] = latLonToEnu(c, lat0, lon0, 0);
    // Only the two ends and the exposed edge of each opening touch the paths.
    const checkHeight = ([x, y, z]: Point) => {
      const { lon, lat } = enuToLatLon(c, x, -z, 0);
      expect(y).toBeCloseTo(opts.sampleHeight(lon, lat), 3);
    };
    for (const end of [0, 9.98]) {
      const seam = deck.filter(p => Math.abs(p[2] + n0 - end) < 0.01);
      // The paving now extends under the rail to the full width of the deck.
      expect(Math.min(...seam.map(p => p[0] - x0))).toBeCloseTo(-2.5, 2);
      expect(Math.max(...seam.map(p => p[0] - x0))).toBeCloseTo(2.5, 2);
      seam.forEach(checkHeight);
    }
    deck.filter(p => p[0] - x0 > 2.49).forEach(checkHeight);
    const rails = faces(mesh.bridges, () => true).flat().filter(p => p[1] > 100.5);
    for (const side of [-1, 1]) {
      const edge = rails.filter(p => (p[0] - x0) * side > 2);
      const along = edge.map(([x, , z]) => z + n0 + (side > 0 ? 0.15 * (x - x0) : 0));
      const inset = side > 0 ? Math.hypot(1, 0.15) : 0;
      expect(Math.min(...along)).toBeCloseTo(inset, 2);
      expect(Math.max(...along)).toBeCloseTo(9.98 - inset, 2);
    }
  });

  it.each([false, true])('cuts the whole oblique landing at the asphalt edge (approach: %s)', approach => {
    const street = road({ highway: 'tertiary', width: '8' }, [at(0, -30), at(0, 0), at(0, 30)]);
    const under = road({ highway: 'residential' }, [at(14, -30), at(14, 30)]);
    // As in Saklikent, the approach can continue through the street's centre node.
    const ramp = road({ highway: 'footway', width: '1' }, [at(8, -3), at(0, 0), at(-12, 5)]);
    const span = road(bridge, [...(approach ? [] : [at(0, 0)]), at(8, -3), at(27, -4)]);
    const { opts, cover } = osmMeshOf(data([street, under, span, ...(approach ? [ramp] : [])]), flat);
    const mesh = buildOsmMesh({ ...opts, cover });
    const deck = checkShell(mesh);
    const body = faces(mesh.bridges, () => true).flat();
    const c = tileCenter(TILE);
    const [x] = latLonToEnu(c, street.points[1][1], street.points[1][0], 0);
    const boundary = x + 4;
    for (const points of [deck.flat(), body]) {
      const end = points.filter(p => p[0] < boundary + 0.01);
      expect(new Set(end.map(p => p[2])).size).toBeGreaterThanOrEqual(3);
      for (const p of end) expect(p[0]).toBeCloseTo(boundary, 2);
    }
    for (const [e, y] of deck.flat()) if (e < boundary + 0.01) expect(y).toBeCloseTo(100, 2);
  });

  it('leaves a span above a street intact without a shared junction node', () => {
    const street = road({ highway: 'tertiary', width: '8' }, [at(0, -30), at(0, 30)]);
    const span = road(bridge, [at(-2, 0), at(12, 0)]);
    const { opts, cover } = osmMeshOf(data([street, span]), flat);
    const deck = checkShell(buildOsmMesh({ ...opts, cover })).flat();
    expect(Math.min(...deck.map(p => p[0]))).toBeCloseTo(-2, 2);
    expect(Math.max(...deck.filter(p => p[0] < 0).map(p => p[1]))).toBeGreaterThan(100);
  });

  it('joins a narrow timber span to a wider paved ground path at an angle', () => {
    // Saklikent, translated to the fixture tile. OSM way order runs from the bank to the river.
    const approach = road({ highway: 'footway', surface: 'paved' }, [at(8.17, -13.44), at(0, 0)]);
    const span = road(bridge, [at(0, 0), at(-5.28, 21.12)]);
    const { opts, cover } = osmMeshOf(data([approach, span, crossing]), flat);
    const mesh = buildOsmMesh({ ...opts, cover });
    const deck = checkShell(mesh);
    const materials = [span, approach].map(l => withGlow(classifyLine(l.tags)!.ramp, 0));
    const found = new Set<number>();
    for (const [i, col] of mesh.roads.ramps.entries()) {
      if (!(col & ELEVATED_SURFACE_FLAG)) continue;
      const material = withGlow(col & ~ELEVATED_SURFACE_FLAG, 0);
      found.add(material);
      expect(mesh.roadAttrs[i * 5 + 4] === TIMBER_DECK_UV).toBe(material === materials[0]);
    }
    expect(found).toEqual(new Set(materials));
    const c = tileCenter(TILE);
    const [x, n] = latLonToEnu(c, approach.points[0][1], approach.points[0][0], 0);
    const along = ([e, , z]: Point) => (e - x) * -8.17 + (z + n) * 13.44;
    const min = Math.min(...deck.flat().map(along));
    const landing = deck.flat().filter(p => along(p) < min + 0.02);
    expect(new Set(landing.map(String)).size).toBeGreaterThanOrEqual(3);
    for (const [east, y, south] of landing) {
      const { lon, lat } = enuToLatLon(c, east, -south, 0);
      expect(y).toBeCloseTo(opts.sampleHeight(lon, lat), 3);
    }
  });

  it.each(['footway', 'residential'])('welds a reversed %s span across a change of width, material and layer', highway => {
    const timber = road({ ...bridge, highway }, [at(0, 0), at(0, 10)]);
    const concrete = road({ ...bridge, highway, layer: '0', width: '2', surface: 'concrete' }, [at(6, 25), at(0, 10)]);
    const { opts, cover } = osmMeshOf(data([timber, concrete, crossing]), flat);
    const mesh = buildOsmMesh({ ...opts, cover });
    checkShell(mesh);
    const upper = mesh.roads.ramps.filter(r => r & ELEVATED_SURFACE_FLAG);
    for (const span of [timber, concrete]) {
      const expected = withGlow(classifyLine(span.tags)!.ramp, 0);
      expect(upper.some(r => withGlow(r & ~ELEVATED_SURFACE_FLAG, 0) === expected)).toBe(true);
    }
  });

  it.each(['wood', 'concrete'])('closes all three branches where a side path meets a %s deck', surface => {
    const joint = at(0, 10);
    const trunk = road({ ...bridge, surface }, [at(0, 0), joint, at(0, 22)]);
    const side = road({ ...bridge, surface: surface === 'wood' ? 'concrete' : 'wood' }, [joint, at(8, 10)]);
    const { opts, cover } = osmMeshOf(data([trunk, side, crossing]), flat);
    checkShell(buildOsmMesh({ ...opts, cover }));
  });

  it('keeps the inside edges of consecutive tight turns in travel order', () => {
    const span = road({ ...bridge, width: '2' }, [at(0, 0), at(0, 10), at(0.3, 10.12), at(8, 4)]);
    const { opts, cover } = osmMeshOf(data([span, crossing]), flat);
    checkShell(buildOsmMesh({ ...opts, cover }));
  });

  it.each(['paving_stones', 'metal'])('aligns the %s deck with each leg of a bent bridge', surface => {
    const span = road({ ...bridge, surface }, [at(-8, 0), at(0, 8), at(0, 20)]);
    const { opts, cover } = osmMeshOf(data([span, crossing]), flat);
    const { roads } = buildOsmMesh({ ...opts, cover });
    const deck = roads.ramps.filter(r => (r & ELEVATED_SURFACE_FLAG) !== 0);
    const headings = new Set(Array.from(deck, r => ((r & PAVING_DIRECTION_MASK) >>> PAVING_DIRECTION_SHIFT) - 1));
    expect([...headings].sort((a, b) => a - b)).toEqual([0.25, 0.5].map(turn => Math.round((PAVING_DIRECTION_STEPS - 1) * turn)));
  });

  it.each(['wood', 'concrete'])('keeps a bent %s deck watertight on a grade', surface => {
    const span = road({ ...bridge, width: '2', surface }, [at(-3, -4), at(0, 8), at(0, 11), at(5, 16), at(6, 23)]);
    const { opts, cover } = osmMeshOf(data([span, crossing]), (x, z) => 100 + 0.04 * x + 0.12 * z);
    const mesh = buildOsmMesh({ ...opts, cover });
    checkShell(mesh);
    if (surface === 'wood') {
      const u = new Map<string, number>();
      for (let i = 0; i < mesh.roads.vertexCount; i++) {
        if (mesh.roadAttrs[5 * i + 4] !== TIMBER_DECK_UV) continue;
        const key = mesh.roads.vertices.slice(i * 6, i * 6 + 3).join();
        const d = mesh.roadAttrs[5 * i];
        expect(u.get(key) ?? d).toBeCloseTo(d, 4);
        u.set(key, d);
      }
      expect(u.size).toBeGreaterThan(4);
    }
  });
});
