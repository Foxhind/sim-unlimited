/**
 * The far ring's thinned faces (far-lod.ts thinFaces): vertices go inside a patch of one colour and
 * along a straight line between two, never the locked ones, a corner of three colours or a bend;
 * and a real tile's far faces (terrain-mesher lodFirst, lodCount)
 */
import { describe, expect, it } from 'vitest';
import { mat4, vec3, vec4 } from 'gl-matrix';
import { thinFaces, TOL_H_M, TOL_LINE_M } from '../src/world/far-lod';
import { GeometryBounds } from '../src/world/geometry-bounds';
import { useMediumSurface } from '../src/world/surface-lod';
import { coastlineWays } from '../src/world/coast';
import { buildGroundCover } from '../src/world/ground-cover';
import { buildRoadNet } from '../src/world/road-net';
import { roadSurfaceOf } from '../src/world/surface-tin';
import { buildTerrainMesh, terrainMeshBuffers } from '../src/world/terrain-mesher';

/** a square lattice n × n cells, `cell` metres each, two triangles a cell; heights and colours by callbacks */
function lattice(n: number, cell: number, height: (i: number, j: number) => number, colourOf: (ci: number, cj: number) => number) {
  const x: number[] = [], y: number[] = [], z: number[] = [], faces: number[] = [], colour: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { x.push(i * cell); z.push(j * cell); y.push(height(i, j)); }
  const at = (i: number, j: number) => j * (n + 1) + i;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    faces.push(at(i, j), at(i, j + 1), at(i + 1, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1));
    colour.push(colourOf(i, j), colourOf(i, j));
  }
  const rim = (v: number) => { const i = v % (n + 1), j = Math.floor(v / (n + 1)); return i === 0 || j === 0 || i === n || j === n; };
  return { x, y, z, faces, colour, rim, at };
}
const area = (m: { x: number[]; z: number[] }, f: ArrayLike<number>): number => {
  let s = 0;
  for (let k = 0; k < f.length; k += 3) s += Math.abs((m.x[f[k + 1]] - m.x[f[k]]) * (m.z[f[k + 2]] - m.z[f[k]]) - (m.x[f[k + 2]] - m.x[f[k]]) * (m.z[f[k + 1]] - m.z[f[k]])) / 2;
  return s;
};
const used = (f: ArrayLike<number>) => new Set(Array.from(f));

describe('thinning a tile’s faces for the far ring', () => {
  it('a level patch of one colour: every vertex inside goes, its rim stays, the ground covered as before', () => {
    const m = lattice(8, 10, () => 100, () => 0);
    const out = thinFaces({ ...m, locked: m.rim });
    expect(out.faces.length).toBeLessThan(m.faces.length / 2);
    const left = used(out.faces);
    for (let v = 0; v < m.x.length; v++) if (m.rim(v)) expect(left.has(v)).toBe(true);
    expect([...left].every((v) => m.rim(v))).toBe(true);
    expect(area(m, out.faces)).toBeCloseTo(area(m, m.faces), 6);
    // each face left is one of the input's: the same colour
    for (const i of out.from) expect(m.colour[i]).toBe(0);
  });
  it('a straight line between two colours loses its vertices and stays where it ran; each colour keeps its area', () => {
    // the western half one colour, the eastern another
    const m = lattice(8, 10, () => 0, (ci) => (ci < 4 ? 0 : 1));
    const out = thinFaces({ ...m, locked: m.rim });
    const byColour = [0, 1].map((c) => area(m, Array.from(out.from).flatMap((i, k) => (m.colour[i] === c ? [out.faces[3 * k], out.faces[3 * k + 1], out.faces[3 * k + 2]] : []))));
    expect(byColour[0]).toBeCloseTo(3200, 6);
    expect(byColour[1]).toBeCloseTo(3200, 6);
    // nothing left inside but, at most, on the line itself (x = 40)
    for (const v of used(out.faces)) if (!m.rim(v)) expect(m.x[v]).toBe(40);
    expect(out.faces.length).toBeLessThan(m.faces.length / 3);
  });
  it('keeps a bend of the line, a corner of three colours and a ridge', () => {
    // an L of colour 1 in colour 0: its inner corner at (40, 40) is a bend of more than TOL_LINE_M
    const bend = lattice(8, 10, () => 0, (ci, cj) => (ci < 4 && cj < 4 ? 1 : 0));
    expect(used(thinFaces({ ...bend, locked: bend.rim }).faces).has(bend.at(4, 4))).toBe(true);
    // three colours meeting at (40, 40)
    const three = lattice(8, 10, () => 0, (ci, cj) => (cj < 4 ? (ci < 4 ? 0 : 1) : 2));
    expect(used(thinFaces({ ...three, locked: three.rim }).faces).has(three.at(4, 4))).toBe(true);
    // a ridge 20 m high along x = 40: its crest's vertices cannot go sideways (the ground would move by metres)
    const ridge = lattice(8, 10, (i) => 20 - 5 * Math.abs(i - 4), () => 0);
    const out = thinFaces({ ...ridge, locked: ridge.rim });
    // every vertex taken out lay within TOL_H_M of the faces left: here on the slopes' planes exactly
    expect(out.faces.length).toBeLessThan(ridge.faces.length);
    expect(out.faces.length).toBeGreaterThanOrEqual(3 * 4);
    expect(TOL_H_M).toBeLessThanOrEqual(1);
    expect(TOL_LINE_M).toBeLessThanOrEqual(1);
  });
  it('rough ground keeps its vertices: none may move the ground more than TOL_H_M', () => {
    // heights scattered over 20 m, the same every run: hardly a vertex lies within a metre of its neighbours' planes
    let seed = 12345;
    const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296;
    const hs = Array.from({ length: 49 }, () => rnd() * 20);
    const m = lattice(6, 10, (i, j) => hs[j * 7 + i], () => 0);
    const out = thinFaces({ ...m, locked: m.rim });
    expect(out.faces.length).toBeGreaterThanOrEqual(m.faces.length * 0.9);
  });
});

describe('a real tile’s far faces', () => {
  it.each(['surface-14-9517-6397', 'surface-14-8710-5744'])('%s: under two thirds of its full faces, on the tile’s own border, with its skirts', async (name) => {
    const fx = (await import(`./fixtures/${name}.json`)).default as { tile: { z: number; x: number; y: number }; grid: number; heights: number[]; borders: Record<string, number[]>; pads: never[]; roadDem: number[] | null; data: { lines: never[]; areas: never[]; points: never[] } };
    const f32 = (a: number[]) => Float32Array.from(a);
    const borders = { n: f32(fx.borders.n), s: f32(fx.borders.s), w: f32(fx.borders.w), e: f32(fx.borders.e) };
    const net = buildRoadNet(fx.data.lines);
    const roads = fx.roadDem ? roadSurfaceOf(fx.tile, fx.data, net, Float64Array.from(fx.roadDem)) : undefined;
    const cover = buildGroundCover(fx.tile, fx.grid, fx.data, roads);
    const t = buildTerrainMesh({ tile: fx.tile, grid: fx.grid, heights: f32(fx.heights), borders, coast: coastlineWays(fx.data.lines), pads: fx.pads, roads, cover });
    expect(t.lodFirst).toBeGreaterThan(t.farCount!);
    expect(t.lodFirst! + t.lodCount!).toBe(t.vertexCount);
    expect(t.lodCount! % 3).toBe(0);
    expect(t.lodCount!).toBeLessThan((t.farCount! * 2) / 3);
    // the far faces stand on the full mesh's own vertices: no position of theirs is new
    const bits = new Uint32Array(t.vertices.buffer, t.vertices.byteOffset, t.vertices.length);
    const key = (v: number) => `${bits[v * 6]},${bits[v * 6 + 1]},${bits[v * 6 + 2]}`;
    const own = new Set<string>();
    for (let v = 0; v < t.farCount!; v++) own.add(key(v));
    for (let v = t.lodFirst!; v < t.vertexCount; v++) expect(own.has(key(v))).toBe(true);
    // and every colour of theirs is one the full faces have (glow levels and all)
    const ramps = new Set(t.ramps.subarray(0, t.farCount!));
    for (let v = t.lodFirst!; v < t.vertexCount; v++) expect(ramps.has(t.ramps[v])).toBe(true);

    const shadowCorners = t.shadowCorners!;
    expect(shadowCorners.length).toBeGreaterThan(0);
    expect(shadowCorners.length).toBeLessThan(t.farCount!);
    expect(shadowCorners.every((v) => v < t.farCount!)).toBe(true);
    const packed = terrainMeshBuffers(t, true);
    const index = new Uint32Array(packed.index);
    const shadowFirst = t.vertexCount + (packed.grassCount ?? 0);
    expect(packed.shadowCount).toBe(shadowCorners.length);
    expect(index.length).toBe(shadowFirst + shadowCorners.length);
    expect(index.subarray(shadowFirst)).toEqual(shadowCorners.map((corner) => index[corner]));
  });
});

describe('intermediate surface LOD', () => {
  it('simplifies an open outline without moving its corners or collapsing across a paint discontinuity', () => {
    const m = lattice(5, 4, () => 0, () => 0);
    const corners = new Set([m.at(0, 0), m.at(0, 5), m.at(5, 0), m.at(5, 5)]);
    const plain = thinFaces({ ...m, locked: (v) => corners.has(v) }, 0.035, 100, 0.006);
    expect(area(m, plain.faces)).toBeCloseTo(area(m, m.faces), 8);
    expect(plain.faces.length).toBeLessThan(m.faces.length / 3);
    for (const corner of corners) expect(used(plain.faces).has(corner)).toBe(true);

    const painted = m.x.map((x, i) => i === m.at(2, 0) ? x + 1 : x);
    const road = thinFaces({ ...m, locked: (v) => corners.has(v), attributes: [{ values: painted, tolerance: 0.008 }] }, 0.035, 100, 0.006);
    expect(used(road.faces).has(m.at(2, 0))).toBe(true);
  });

  it('keeps the current detail level between two screen-space thresholds', () => {
    const view = mat4.create(), proj = mat4.perspective(mat4.create(), Math.PI / 3, 1.5, 0.5, 200000);
    const bounds = new GeometryBounds();
    bounds.include(0, 0, 0);
    const check = (depth: number, height: number, previous: boolean) =>
      useMediumSurface(bounds, vec4.fromValues(0, 0, -depth, 0), vec3.create(), view, proj, height, previous);
    expect(check(60, 1760, true)).toBe(false);
    expect(check(120, 1760, false)).toBe(false);
    expect(check(120, 1760, true)).toBe(true);
    expect(check(120, 880, false)).toBe(true);
    expect(check(200, 1760, false)).toBe(true);
  });
});
