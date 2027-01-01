import { describe, expect, it, vi } from 'vitest';
import { CellBatch } from '../src/engine/cell-batch';
import { APRON_ROAD_PAINT, TRACK_EDGE, RAMP } from '../src/engine/palette';
import { RequestQueue, UploadQueue } from '../src/engine/queue';
import { BUILDING_LOD, buildingLod, compactSilhouettes } from '../src/world/building-silhouettes';
import { WINDOW_ATTR_FLOATS } from '../src/world/building-mesher';
import { CITY_DETAIL, CityDetail, cityRoadRadius, detailFor, FULL_DETAIL, REDUCED_DETAIL } from '../src/world/detail';
import { VEGETATION } from '../src/engine/grass';
import { surfaceEdges } from '../src/world/ground-transitions';
import { groundVertexTransitions } from '../src/world/ground-vertices';
import { partitionIndex, roadPasses } from '../src/world/draw-cells';

describe('city LOD', () => {
  it('keeps the profile through small changes in density and respects manual settings', () => {
    const city = new CityDetail();
    expect(city.select('auto', false, 200000)).toBe(FULL_DETAIL);
    expect(city.select('auto', false, 350000)).toBe(CITY_DETAIL);
    expect(city.select('auto', false, 200000)).toBe(CITY_DETAIL);
    expect(city.select('auto', false, 100000)).toBe(FULL_DETAIL);
    expect(city.select('auto', true, 0)).toBe(detailFor('auto', true));
    expect(city.select('reduced', false, 500000)).toBe(REDUCED_DETAIL);
    expect(city.select('medium', true, 500000).detailRadiusM).toBe(4000);
    expect(city.select('full', true, 500000)).toBe(FULL_DETAIL);
  });

  it('covers the corner of a wide equatorial tile at altitude', () => {
    expect(cityRoadRadius(2444, 950)).toBeGreaterThan(Math.hypot(1222, 1222, 950));
    expect(cityRoadRadius(1374, 340)).toBe(CITY_DETAIL.houseRadiusM);
  });

  it('only flattens distant buildings at grazing or steep angles', () => {
    expect(buildingLod(3500, 800, 200)).toBe(BUILDING_LOD.BOX);
    expect(buildingLod(7000, 800, 200)).toBe(BUILDING_LOD.FACADE);
    expect(buildingLod(7000, 800, 2000)).toBe(BUILDING_LOD.BOX);
    expect(buildingLod(0, 800, 800)).toBe(BUILDING_LOD.BOX);
    expect(buildingLod(500, 800, 6500)).toBe(BUILDING_LOD.ROOF);
    expect(buildingLod(0, 800, 6500, true)).toBe(BUILDING_LOD.BOX);
  });

  it('drops small appendages while keeping narrow towers and the primary volumes', () => {
    const part = (r: number, height: number) => [0, 10, 0, 10 + height, 1, 0, r, r, 12, 10, 20, 0, 10, height];
    const tower = part(1, 34), house = part(8, 12);
    const data = new Float32Array([...part(1, 4), ...tower, ...part(5, 1), ...house]);
    expect(Array.from(compactSilhouettes(data.buffer))).toEqual([...tower, ...house]);
  });
});

describe('draw ranges', () => {
  it('keeps complete triangles within their pass and bounds every stitched corner', () => {
    const v = new Float32Array(6 * 6);
    for (let i = 0; i < 6; i++) v.set([i < 3 ? 10 : -10, 1, -5], 6 * i);
    v[0] = -4;
    const m = new Float32Array(12);
    m.set([5, 1, -2, 1]);
    const index = new Uint32Array(12003);
    for (let i = 0; i < 12000; i += 6) index.set([0, 1, 2, 3, 4, 5], i);
    index.set([5, 3, 4], 12000);
    const cells = partitionIndex(v.buffer, index.buffer, 24, [12000], m.buffer)!;
    expect(Array.from(cells)).toEqual([
      0, 6000, -10, 1, -5, -10, 1, -5,
      6000, 6000, -4, -1, -5, 10, 6, -5,
      12000, 3, -10, 1, -5, -10, 1, -5,
    ]);
    expect(Array.from(index.slice(5997, 6003))).toEqual([3, 4, 5, 0, 1, 2]);
    expect(Array.from(index.slice(-3))).toEqual([5, 3, 4]);
  });

  it('keeps sleepers, rails and apron paint in separate ranges after opaque surfaces', () => {
    const attrs = new Float32Array(12 * WINDOW_ATTR_FLOATS);
    attrs.set([TRACK_EDGE, 1, 0], 2);
    attrs.set([TRACK_EDGE, 0, 1], 3 * WINDOW_ATTR_FLOATS + 2);
    attrs.set([APRON_ROAD_PAINT.EDGE, 3.5, 1], 6 * WINDOW_ATTR_FLOATS + 2);
    const pass = roadPasses(new ArrayBuffer(12 * 24), attrs, new ArrayBuffer(0), 100);
    expect(pass.starts).toEqual([0, 3, 6, 9, 12]);
    expect(Array.from(new Uint32Array(pass.index))).toEqual([9, 10, 11, 3, 4, 5, 0, 1, 2, 6, 7, 8]);
  });

  it.each([true, false])('merges visible runs with shared buffer offsets (multi draw %s)', multi => {
    const draws: number[][] = [];
    const ext = { multiDrawElementsWEBGL: (_: number, n: Int32Array, _a: number, _b: number, o: Int32Array, _c: number, count: number) => {
      for (let i = 0; i < count; i++) draws.push([n[i], o[i]]);
    } };
    const batch = new CellBatch({
      getExtension: () => multi ? ext : null,
      drawElements: (_: number, n: number, _type: number, offset: number) => draws.push([n, offset]),
    } as unknown as WebGL2RenderingContext);
    const cells = new Float32Array([2, 5, -7, 10].flatMap((x, i) => [6 * i, 6, x, 0, 0, x + 1, 1, 1]));
    const plane = new Float32Array([1, 0, 0, 0]);
    expect(batch.draw(cells, 30, 33, 18, [0, 0, 0, 0], [0, 0, 0], [plane])).toBe(12);
    expect(draws).toEqual([[9, 132], [3, 192]]);
    draws.length = 0;
    expect(batch.draw(cells, 0, 0, 24, [0, 0, 0, 0], [0, 0, 0], [], 8, [plane])).toBe(6);
    expect(draws).toEqual([[6, 48]]);
  });
});

describe('ground vertex transitions', () => {
  it('keeps opposite edges independent when all three corners lie on the boundary', () => {
    const left = { shape: 0, ramp: RAMP.GRASS, plants: VEGETATION.grass, water: false };
    const right = { shape: 1, ramp: RAMP.FIELD, plants: VEGETATION.crop, water: false };
    const source = surfaceEdges([], [], [], [], 768, [
      { a: [0, 0], b: [32, 0], left, right, inside: 1 },
      { a: [32, 4], b: [0, 4], left, right, inside: 1 },
    ]).groundEdges!;
    const xyz = new Float32Array([0, 0, 0, 0, 1, 0, 32, 0, 0, 0, 1, 0, 0, 0, 4, 0, 1, 0]);
    const ramps = new Uint32Array(3).fill(left.ramp);
    expect(groundVertexTransitions(source, xyz, ramps, false)).toBeUndefined();
    const attrs = groundVertexTransitions(source, xyz, ramps, true)!;
    const data = new Uint16Array(attrs.buffer);
    const four = 0x4400; // 4 m in binary16
    expect([data[0], data[8], data[16]]).toEqual([0, 0, four]);
    expect([data[4], data[12], data[20]]).toEqual([four, four, 0]);
    for (let i = 1; i < attrs.length; i += 2) expect(attrs[i]).toBe(right.ramp);
  });
});

describe('post-render uploads', () => {
  it('holds a worker slot until upload and skips a cancelled result after a replacement', async () => {
    const q = new RequestQueue(1);
    q.uploads = new UploadQueue();
    const upload = vi.fn();
    const stale = q.submit('tile', 0, async () => 1, upload).catch(() => -1);
    await Promise.resolve();
    q.cancel('tile');
    const next = q.submit('tile', 0, async () => 2, upload);
    expect(q.pendingCount).toBe(1);
    q.uploads.drain(0);
    expect(await stale).toBe(-1);
    await Promise.resolve();
    expect(upload).not.toHaveBeenCalled();
    q.uploads.drain(0);
    expect(await next).toBe(2);
    expect(upload).toHaveBeenCalledExactlyOnceWith(2);
    expect(q.activeCount).toBe(0);
  });
});
