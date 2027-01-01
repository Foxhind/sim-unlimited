import { describe, expect, it } from 'vitest';
import { MAT, RAMP } from '../src/engine/palette';
import { surfaceEdges, type GroundEdgeSurface } from '../src/world/ground-transitions';
import { gridLatLon, tileSizeMeters } from '../src/world/geodesy';
import { buildSurfaceTin, type SurfaceTin } from '../src/world/surface-tin';
import { waterRows } from '../src/world/water-rows';
import { BANK_MATERIAL, BANK_SAND, BANK_WIDTH_SHIFT, waterDistanceBaker } from '../src/world/water-vertices';
import { SHORE_REACH_M, ShoreSegments } from '../src/world/shore-distance';
import { flowRamp } from '../src/world/water-flow';

// A channel crosses both tile cuts. Each strip consists of two triangles
// with all three corners on banks, and a constant longitudinal grade.
function channel(width: number): SurfaceTin {
  const vx = [], vy = [], vh = [], tris = [];
  for (let x = 0; x <= 40; x += 10) {
    const i = vx.length;
    vx.push(x, x);
    vy.push(10, 10 + width);
    vh.push(50 - x / 4, 50 - x / 4);
    if (i) tris.push({ a: i - 2, b: i, c: i - 1 }, { a: i - 1, b: i, c: i + 1 });
  }
  return {
    vx, vy, vh, tris, grid: 40, standingWater: new Uint8Array(tris.length).fill(1),
    sea: new Uint8Array(tris.length), riverRamps: new Uint32Array(tris.length).fill(flowRamp(1, 0)),
    coarse: { dh: vx.map(() => 0), edges: vx.map(() => 0) },
  };
}

function checkSurface(tin: SurfaceTin, width: number) {
  const { vx, vy, vh, tris } = tin;
  const boundary = new Set<string>();
  let area = 0;
  for (const { a, b, c } of tris) {
    const twice = (vx[b] - vx[a]) * (vy[c] - vy[a]) - (vy[b] - vy[a]) * (vx[c] - vx[a]);
    expect(twice).toBeGreaterThan(0);
    area += twice / 2;
    for (const [i, j] of [[a, b], [b, c], [c, a]]) {
      if (!boundary.delete(j + '/' + i)) boundary.add(i + '/' + j);
    }
  }
  expect(area).toBeCloseTo(40 * width, 8);
  expect(boundary.size).toBe(10);
  for (const pair of boundary) expect(pair.split('/').map(Number).every(id => id < 10)).toBe(true);
  expect(vh).toHaveLength(vx.length);
  expect(tin.coarse!.edges).toHaveLength(vx.length);
  expect(tin.coarse!.dh).toHaveLength(vx.length);
  expect(tin.standingWater).toHaveLength(tris.length);
  expect(tin.sea).toHaveLength(tris.length);
  expect(tin.riverRamps).toHaveLength(tris.length);
  expect(tin.riverRamps!.every(r => r === flowRamp(1, 0))).toBe(true);
  for (let i = 0; i < vx.length; i++) expect(vh[i]).toBeCloseTo(50 - vx[i] / 4, 9);
}

describe('water rows', () => {
  it.each([8, -1])('keeps deep water deep with a coast at lattice x=%i, including on tile cuts', x => {
    const tile = { x: 9516, y: 6396, z: 14 }, grid = 64;
    const coast = [65, -1].map(y => {
      const { lon, lat } = gridLatLon(tile, x, y, grid);
      return [lon, lat] as [number, number];
    });
    const tin = buildSurfaceTin(tile, grid, new Float32Array((grid + 1) ** 2), { coast: [coast] });
    const distance = (i: number) => (tin.vx[i] - x) * tileSizeMeters(tile) / grid;
    let deep = 0;
    tin.tris.forEach(({ a, b, c }, f) => {
      if (!tin.sea?.[f]) return;
      const d = [a, b, c].map(distance);
      if (Math.max(...d) < SHORE_REACH_M * 2) return;
      deep++;
      expect(Math.min(...d)).toBeGreaterThanOrEqual(SHORE_REACH_M);
    });
    expect(deep).toBeGreaterThan(0);
    expect(tin.vx.length).toBeLessThan(grid * grid / 2);
  });

  it.each([2.5, 12])('connects both bank rows and the axis on a %i metre sloping channel', width => {
    const tin = waterRows(channel(width), undefined, 1, 500);
    checkSurface(tin, width);
    const offset = Math.min(2, width * 0.2);
    for (const row of [10 + offset, 10 + width / 2, 10 + width - offset]) {
      const on = (i: number) => Math.abs(tin.vy[i] - row) < 0.01;
      const edges = tin.tris.flatMap(({ a, b, c }) => [[a, b], [b, c], [c, a]]).filter(([a, b]) => on(a) && on(b));
      expect(edges.length).toBeGreaterThan(4);
      const xs = edges.flat().map(i => tin.vx[i]);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(20);
    }
  });

  it('finds the distance ridge when an existing interior vertex is off centre', () => {
    const tin = channel(12);
    // Move the diagonal through an extra vertex two metres from the low bank.
    tin.vx.push(15);
    tin.vy.push(12);
    tin.vh.push(46.25);
    tin.coarse!.dh.push(0);
    tin.coarse!.edges.push(0);
    tin.tris.splice(2, 2, { a: 2, b: 4, c: 10 }, { a: 4, b: 5, c: 10 },
      { a: 5, b: 3, c: 10 }, { a: 3, b: 2, c: 10 });
    tin.sea = new Uint8Array(10);
    tin.standingWater = new Uint8Array(10).fill(1);
    tin.riverRamps = new Uint32Array(10).fill(flowRamp(1, 0));
    const result = waterRows(tin, undefined, 1, 500);
    checkSurface(result, 12);
    expect(result.vx.some((x, i) => Math.abs(x - 17) < 0.01 && Math.abs(result.vy[i] - 16) < 0.01)).toBe(true);
  });

  it.each([9, 100])('keeps a spit dry between two shorelines with a vertex budget of %i', cap => {
    const tin: SurfaceTin = {
      grid: 40, vx: [0, 40, 0, 40, 0, 40, 0, 40], vy: [0, 0, 14, 14, 26, 26, 40, 40],
      vh: Array(8).fill(0),
      tris: [0, 2, 4].flatMap(a => [{ a, b: a + 1, c: a + 2 }, { a: a + 2, b: a + 1, c: a + 3 }]),
      sea: new Uint8Array([1, 1, 0, 0, 1, 1]),
    };
    const out = waterRows(tin, undefined, 1, cap);
    expect(out.vx.length).toBeLessThanOrEqual(cap);
    const centre = out.vx.findIndex((x, i) => x === 20 && out.vy[i] === 20);
    expect(centre).toBeGreaterThan(7);
    expect(out.tris.filter(({ a, b, c }, f) => !out.sea![f] && [a, b, c].includes(centre))).toHaveLength(4);
    expect(out.vx.slice(8).every(x => x > 0 && x < 40)).toBe(true);
  });

  it('keeps shared edges conforming even when the budget ends inside a strip', () => {
    for (const cap of [10, 11, 14, 18, 24]) {
      const tin = waterRows(channel(12), undefined, 1, cap);
      expect(tin.vx.length).toBeLessThanOrEqual(cap);
      checkSurface(tin, 12);
    }
  });
});

describe('baked water vertices', () => {
  const wet: GroundEdgeSurface = { water: true, ramp: RAMP.WATER, channelWidth: 10, shape: 0, plants: 0 };
  const land = { ...wet, water: false, ramp: RAMP.GRASS };
  const banks = new ShoreSegments(128);
  const edges = surfaceEdges([], [], [], [], 128, [0, 10].map(z => ({
    a: [-20, z], b: [20, z], left: land, right: wet, inside: 1,
  })), banks).waterEdges!;
  const vertices = new Float32Array([0, 0, 0, 0, 1, 0, 5, 0, 0, 0, 1, 0, 0, 0, 5, 0, 1, 0, 5, 0, 10, 0, 1, 0]);
  function bake(indices: number[], ramp = flowRamp(1, 0)) {
    return waterDistanceBaker(edges.buffer)({
      vertices: vertices.buffer, ramps: new Uint32Array(4).fill(ramp).buffer, index: new Uint32Array(indices).buffer,
    });
  }
  it('keeps shared distances and material independent of the order of incident faces', () => {
    const linear = new Uint16Array(bake([0, 1, 2])!);
    expect(linear[0] & 255).toBe(255);
    expect(linear[8] & 255).toBe(170); // 5 m from the bank, 15 m reach.
    const bank = linear[10] | (linear[11] << 16);
    expect(bank & BANK_MATERIAL).toBe(BANK_MATERIAL);
    expect(bank & BANK_SAND).toBe(0);
    expect(bank & 0xffffff).toBe(MAT.GRASS);
    expect(bank >>> BANK_WIDTH_SHIFT).toBe(20);
    for (const indices of [[0, 1, 2, 0, 3, 2], [0, 3, 2, 0, 1, 2]]) {
      const mixed = new Uint16Array(bake(indices)!);
      expect(mixed.slice(0, 12)).toEqual(linear.slice(0, 12));
    }
    expect(bake([0, 1, 2], RAMP.POOL)).toBeUndefined();
    expect(new Uint16Array(bake([0, 1, 2], RAMP.GRASS)!)[8] & 255).toBe(170);
  });

  it('keeps offshore vertices deep while passing the beach colour to the face', () => {
    const beach = surfaceEdges([], [], [], [], 128, [{
      a: [-20, 0], b: [20, 0], left: { ...land, ramp: 0xddeeff, sand: true }, right: wet, inside: 1,
    }]).waterEdges!;
    const xyz = vertices.slice(0, 18);
    xyz[14] = 32;
    const values = new Uint16Array(waterDistanceBaker(beach.buffer)({
      vertices: xyz.buffer, ramps: new Uint32Array(3).fill(RAMP.WATER).buffer,
    })!);
    expect(values[8]).toBe(0);
    const bank = values[10] | (values[11] << 16);
    expect(bank & BANK_MATERIAL).toBe(0);
    expect(bank & BANK_SAND).toBe(BANK_SAND);
    expect(bank & 0xffffff).toBe(0xddeeff);
  });
});
