import { describe, expect, it, vi } from 'vitest';
import { archiveWaterReference, type WaterTile } from '../src/world/archive-water';
import { applyPads, loadPads, type Pad } from '../src/world/aerodrome';
import { gridLatLon, tileBounds, tileSizeMeters, type Tile } from '../src/world/geodesy';
import type { LonLat, OsmArea } from '../src/world/osm-types';
import { buildGroundCover } from '../src/world/ground-cover';
import { gradeWaterPad } from '../src/world/standing-water';
import { buildRoadNet } from '../src/world/road-net';
import { roadPullOf } from '../src/world/road-pull';
import { buildSurfaceTin, roadSurfaceOf } from '../src/world/surface-tin';
import { waterAxes, waterBounds } from '../src/world/water-reference';
import { RAMP, withoutPavingDirection } from '../src/engine/palette';
import { buildTerrainMesh } from '../src/world/terrain-mesher';
import { areaFlow, CHANNEL_RAMP, flowRamp } from '../src/world/water-flow';
import { tinLocator, tinSampler } from '../src/world/terrain-tin';

const west: Tile = { z: 14, x: 8191, y: 8192 };
const east = { ...west, x: west.x + 1 };
const point = (x: number, y: number): LonLat => {
  const ll = gridLatLon(west, x, y, 1);
  return [ll.lon, ll.lat];
};
const ring = (left: number, right: number) => [
  point(left, 0.1), point(right, 0.1), point(right, 0.9), point(left, 0.9), point(left, 0.1),
];
const area = (left: number, right: number): OsmArea => ({ tags: { natural: 'water' }, rings: [ring(left, right)] });
const western = area(0.2, 1.125), eastern = area(0.875, 1.8);
const axis = { tags: { waterway: 'river' }, points: [point(0.55, 0), point(0.55, 1)] };
const empty: WaterTile = { areas: new Map(), lines: [], coast: new Set() };
const read = async (tile: Tile): Promise<WaterTile> => tile.y !== west.y ? empty :
  tile.x === west.x ? { ...empty, areas: new Map([[7, [western]]]), lines: [axis] } :
    tile.x === east.x ? { ...empty, areas: new Map([[7, [eastern]]]) } : empty;

vi.mock('../src/world/terrain-source', async (original) => ({
  ...await original<typeof import('../src/world/terrain-source')>(),
  demHeights: async (points: LonLat[]) => Float64Array.from(points, ([lon, lat]) => 100 + 3000 * lon + 800 * lat),
}));

function surface(tile: Tile, pads: Pad[]) {
  const grid = 24;
  const heights = new Float32Array((grid + 1) ** 2).fill(300);
  applyPads({ heights }, tile, grid, pads);
  return tinSampler(buildSurfaceTin(tile, grid, heights, { pads }), tile);
}

describe('shared water surface across clipped tile polygons', () => {
  it('finds the same longitudinal profile from a tile with only one bank and no centreline', async () => {
    const reference = await archiveWaterReference(7, east, read);
    expect(reference).toEqual(await archiveWaterReference(7, west, read));
    expect(reference!.axes).toHaveLength(1);
    const fitted = async (part: OsmArea) => loadPads({ areas: [{ ...part, waterReference: reference }], lines: [] });
    const a = surface(west, await fitted(western)), b = surface(east, await fitted(eastern));
    const coarse = surface({ z: 13, x: east.x >> 1, y: east.y >> 1 }, await fitted(eastern));
    for (const y of [0.2, 0.37, 0.5, 0.73, 0.82]) {
      const level = a(...point(0.55, y));
      expect(a(...point(0.2, y))).toBeCloseTo(level, 3);
      expect(b(...point(1.8, y))).toBeCloseTo(level, 3);
      expect(a(...point(1, y))).toBeCloseTo(b(...point(1, y)), 4);
      expect(a(...point(1, y))).toBeCloseTo(coarse(...point(1, y)), 4);
    }
    expect(b(...point(1.5, 0.2)) - b(...point(1.5, 0.8))).toBeGreaterThan(8);
    expect(b(...point(1.95, 0.5))).toBeGreaterThan(b(...point(1.8, 0.5)) + 50);
  });

  it('grades both banks and the protruding ribbon together on an off-centre stream', async () => {
    // The stream extends past the west bank while the polygon extends past the east one.
    const stream = { tags: { waterway: 'stream', width: '8' }, points: [point(0.5, 0.1), point(0.5, 0.9)] };
    const river = { ...area(0.4994, 0.503), tags: { natural: 'water', water: 'river' },
      waterReference: { samples: [], mouths: [], axes: [stream.points] } };
    const data = { areas: [river], lines: [stream], points: [] };
    const pads = await loadPads(data);
    const original = structuredClone(pads[0].profile);
    const grid = 64, heights = new Float32Array((grid + 1) ** 2).fill(65);
    applyPads({ heights }, west, grid, pads);
    const net = buildRoadNet(data.lines);
    const roads = { net, z: Float64Array.from(net.samples, s => 62 + s.lat * 400) };
    const cover = buildGroundCover(west, grid, data, roads);
    const mesh = tinSampler(buildSurfaceTin(west, grid, heights, { pads, roads, cover }), west);
    for (const y of [0.2, 0.4, 0.6, 0.8]) {
      const expected = 62 + point(0.5, y)[1] * 400;
      for (const x of [0.4985, 0.4994, 0.5, 0.5015, 0.5029])
        expect(mesh(...point(x, y))).toBeCloseTo(expected, 3);
    }
    expect(pads[0].profile).toEqual(original);
  });

  it('keeps a canal open between paved banks and a short footbridge level on a crowded tile', async () => {
    // As on İnönü Bulvarı, one sidewalk overlaps the channel ribbon, the
    // other only the mapped polygon. Both must stay at the approach grade.
    const m = 1 / tileSizeMeters(west);
    const at = (x: number, y: number) => point(0.5 + x * m, 0.5 + y * m);
    const canal = { tags: { waterway: 'canal', width: '8' }, points: [at(0, -120), at(0, 120)] };
    const polygon = {
      tags: { natural: 'water', water: 'canal' },
      rings: [[at(-4, -120), at(5, -120), at(5, 120), at(-4, 120), at(-4, -120)]],
      waterReference: { samples: [], mouths: [], axes: [canal.points] },
    };
    const walks = [-4.4, 5.5].map(x => ({ tags: { highway: 'footway' }, points: [at(x, -120), at(x, 0), at(x, 120)] }));
    const bridge = { tags: { highway: 'footway', bridge: 'yes', layer: '1' }, points: walks.map(w => w.points[1]) };
    const drives = Array.from({ length: 40 }, (_, i) => ({
      tags: { highway: 'service' }, points: [at(50 + i * 12, -140), at(50 + i * 12, 140)],
    }));
    const data = { areas: [polygon], lines: [...drives, canal, bridge, ...walks], points: [] };
    const pads = await loadPads(data), net = buildRoadNet(data.lines);
    const roads = roadSurfaceOf(west, data, net, new Float64Array(net.samples.length).fill(60));
    const grid = 64, heights = new Float32Array((grid + 1) ** 2).fill(60);
    applyPads({ heights }, west, grid, pads);
    const cover = buildGroundCover(west, grid, data, roads);
    const tin = buildSurfaceTin(west, grid, heights, { pads, roads, cover, maxSurfaceVerts: 1100 });
    const sample = tinSampler(tin, west), locate = tinLocator(tin, west);
    expect(tin.vx.length).toBeLessThanOrEqual(1100);
    const { landingPoints } = roadPullOf(west, grid, roads, true);
    for (const x of [-4.4, 5.5]) {
      expect(landingPoints.some(p => Math.abs(p.x / grid - (0.5 + x * m)) < 0.01 * m)).toBe(true);
    }
    expect(drives.some(d => tin.loose?.has(d))).toBe(true);
    expect(walks.some(w => tin.loose?.has(w))).toBe(false);
    for (let y = -100; y <= 100; y += 5) {
      for (const x of [-4.4, 5.5]) expect(sample(...at(x, y))).toBeCloseTo(60, 1);
      for (const x of [-2, 0, 2]) {
        const face = locate(...at(x, y))!.tri;
        expect(cover.shapes[tin.cover![face]]?.kind).toBe('water');
        expect(sample(...at(x, y))).toBeCloseTo(57.5, 1);
      }
    }
    tin.tris.forEach(({ a, b, c }, f) => {
      if (!tin.standingWater?.[f] && cover.shapes[tin.cover![f]]?.kind !== 'water') return;
      expect(Math.max(tin.vh[a], tin.vh[b], tin.vh[c])).toBeLessThan(58);
    });
  });

  it('keeps the same descent across a clipped network, preserving the sea and unsolved stations', async () => {
    const line = [point(0.5, 0.1), point(0.5, 0.9)];
    const river = { ...area(0.49, 0.51), waterReference: { samples: [], mouths: [line[1]], axes: [line] } };
    const [pad] = await loadPads({ areas: [river], lines: [] });
    const fit = (values: number[]) => gradeWaterPad(pad, () => values.shift()).profile![0].map(s => s.h);
    const full = fit([5, 6, 5.5, 4, -1, ...pad.profile![0].map(() => 1)]);
    const clipped = fit([5, 6, 5.5]);
    expect(clipped.slice(0, 3)).toEqual(full.slice(0, 3));
    expect(clipped[3]).toBe(pad.profile![0][3].h);
    expect(full.slice(0, 5)).toEqual([5, 5, 5, 4, 0]);
    expect(full.at(-1)).toBe(0);
  });

  it('keeps the longitudinal grade through a tile that contains neither bank', async () => {
    const middle = area(0.875, 2.125);
    const far = { ...east, x: east.x + 1 };
    const pieces = new Map([[west.x, western], [east.x, middle], [far.x, area(1.875, 2.8)]]);
    const ref = await archiveWaterReference(7, east, async t => {
      const part = t.y === west.y && pieces.get(t.x);
      return part ? { ...empty, areas: new Map([[7, [part]]]), lines: t.x === west.x ? [axis] : [] } : empty;
    });
    const pads = await loadPads({ areas: [{ ...middle, waterReference: ref }], lines: [] });
    const mesh = surface(east, pads);
    for (const y of [0.25, 0.5, 0.75]) {
      expect(mesh(...point(1.01, y))).toBeCloseTo(mesh(...point(1.99, y)), 3);
    }
    expect(mesh(...point(1.5, 0.25)) - mesh(...point(1.5, 0.75))).toBeGreaterThan(6);
  });

  it('keeps the same downstream heading in terrain-only tiles and the clipped water layer', async () => {
    const channel = { ...western, tags: { natural: 'water', water: 'river' },
      waterReference: { samples: [], mouths: [], axes: [axis.points] } };
    const pads = await loadPads({ areas: [channel], lines: [] });
    const grid = 24;
    const heights = new Float32Array((grid + 1) ** 2).fill(300);
    applyPads({ heights }, west, grid, pads);
    const surface = buildSurfaceTin(west, grid, heights, { pads });
    const mesh = buildTerrainMesh({ tile: west, grid, heights, surface });
    const south = flowRamp(0, 1);
    expect(mesh.ramps).toContain(south);
    expect(withoutPavingDirection(south)).toBe(RAMP.WATER);
    expect(areaFlow(channel, west, [], ([lon, lat]) => [lon, -lat])?.(0, 0)).toBe(south);
    expect(areaFlow({ ...channel, tags: { water: 'lake' } }, west, [], p => p)).toBeUndefined();
  });

  it('uses a local axis through a river polygon and never follows its shoreline', () => {
    const river = { ...western, tags: { waterway: 'riverbank' } };
    expect(areaFlow(river, west, [axis], ([lon, lat]) => [lon, -lat])?.(0, 0)).toBe(flowRamp(0, 1));
    expect(areaFlow(river, west, [], p => p)?.(0, 0)).toBe(CHANNEL_RAMP);
    expect(flowRamp(0, -1)).not.toBe(flowRamp(0, 1));
  });

  it('turns the direction of slope with a bend in the channel', async () => {
    const line = [point(0.28, 0.15), point(0.28, 0.65), point(0.85, 0.65)];
    const banks = [[0.22, 0.15], [0.34, 0.15], [0.34, 0.59], [0.85, 0.59], [0.85, 0.71],
      [0.22, 0.71], [0.22, 0.15]].map(([x, y]) => point(x, y));
    const channel = { tags: { water: 'river' }, rings: [banks], waterReference: { samples: [], axes: [line], mouths: [] } };
    const mesh = surface(west, await loadPads({ areas: [channel], lines: [] }));
    expect(mesh(...point(0.23, 0.4))).toBeCloseTo(mesh(...point(0.33, 0.4)), 3);
    expect(mesh(...point(0.6, 0.6))).toBeCloseTo(mesh(...point(0.6, 0.7)), 3);
    expect(Math.abs(mesh(...point(0.28, 0.4)) - mesh(...point(0.28, 0.55)))).toBeGreaterThan(1);
    expect(Math.abs(mesh(...point(0.6, 0.65)) - mesh(...point(0.8, 0.65)))).toBeGreaterThan(5);
  });

  it('meets the sea at zero even when the mapped channel stops short of the mouth', async () => {
    const channel = { ...area(0.4, 0.6), waterReference: {
      samples: [], axes: [[point(0.5, 0.1), point(0.5, 0.875)]], mouths: [],
    } };
    const pads = await loadPads({ areas: [channel], lines: [] });
    // The last station is still a metre above sea level, 60 m before the outlet.
    const run = pads[0].profile![0];
    run.forEach((s, i) => { s.h = 1 + 5 * (1 - i / (run.length - 1)); });
    const grid = 32, heights = new Float32Array((grid + 1) ** 2).fill(6);
    applyPads({ heights }, west, grid, pads);
    const coast = [[point(-0.1, 0.9), point(1.1, 0.9)]];
    const tin = buildSurfaceTin(west, grid, heights, { pads, coast });
    const sample = tinSampler(tin, west);
    expect(sample(...point(0.5, 0.2))).toBeGreaterThan(sample(...point(0.5, 0.75)) + 2);
    expect(sample(...point(0.5, 0.875))).toBeCloseTo(1, 2);
    expect(sample(...point(0.5, 0.9))).toBeCloseTo(0, 3);
    expect(tin.sea?.some(Boolean)).toBe(true);
    tin.tris.forEach(({ a, b, c }, i) => {
      if (tin.sea?.[i]) expect(Math.max(tin.vh[a], tin.vh[b], tin.vh[c])).toBe(0);
    });
  });

  it('clips a sparse centreline at the banks and stops it at an island and a culvert', () => {
    const outer = ring(0.1, 0.9);
    const hole = [point(0.4, 0.4), point(0.6, 0.4), point(0.6, 0.6), point(0.4, 0.6), point(0.4, 0.4)];
    const polygon = { tags: { water: 'river' }, rings: [outer, hole] };
    const crossing = { tags: { waterway: 'river' }, points: [point(0, 0.5), point(1, 0.5)] };
    const runs = waterAxes(polygon, [crossing, { ...crossing, tags: { waterway: 'stream', tunnel: 'culvert' } }], waterBounds(outer));
    expect(runs).toHaveLength(2);
    expect(runs[0][0][0]).toBeCloseTo(point(0.1, 0.5)[0], 9);
    expect(runs[0][1][0]).toBeCloseTo(point(0.4, 0.5)[0], 9);
    expect(runs[1][0][0]).toBeCloseTo(point(0.6, 0.5)[0], 9);
    expect(runs[1][1][0]).toBeCloseTo(point(0.9, 0.5)[0], 9);
  });

  it('fits one lake level even when a bank-only tile has different local DEM heights', async () => {
    const lake = async (t: Tile) => ({ ...await read(t), lines: [] });
    const ref = await archiveWaterReference(7, east, lake);
    expect(ref).toEqual(await archiveWaterReference(7, west, lake));
    expect(ref!.axes).toEqual([]);
    const [w, e] = await Promise.all([western, eastern].map(part => loadPads({ areas: [{ ...part, waterReference: ref }], lines: [] })));
    expect(w[0].h0).toBe(e[0].h0);
    expect(w[0].h0).toBeGreaterThan(0);
    expect(tileBounds(east).west).toBeGreaterThan(axis.points[0][0]);
  });
});
