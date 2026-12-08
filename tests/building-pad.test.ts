import { describe, expect, it, vi } from 'vitest';
import { buildBuildingPad } from '../src/world/building-pad';
import { applyBuildingFootings } from '../src/world/building-mesher';
import { enuToLatLon, latLonToEnu, mercatorYToLat, tileLattice, type Tile } from '../src/world/geodesy';
import { buildGroundTile, groundSampler } from '../src/world/ground-tile';
import { projectOutline, signedOutlineDistance } from '../src/world/level-outline';
import { outlineKey, PAD_BASE_TAG, type LonLat, type OsmBuilding } from '../src/world/osm-types';
import type { OverpassJson, RawWay } from '../src/world/overpass';
import { buildSurfaceTin } from '../src/world/surface-tin';
import { loadTerrainInputs } from '../src/world/terrain-inputs';
import type { TileBorders } from '../src/world/terrain-source';
import * as terrainSource from '../src/world/terrain-source';
import { tinLocator, tinSampler, type TinDebug } from '../src/world/terrain-tin';

const CORNER = { z: 14, x: 9000, y: 6001 };
const GRID = 64;
const LEVEL = 123;
const at = (x: number, y: number): LonLat => [
  (CORNER.x + x) / 2 ** CORNER.z * 360 - 180,
  mercatorYToLat((CORNER.y + y) / 2 ** CORNER.z),
];
const box = (w: number, n: number, e: number, s: number) => [at(w, n), at(e, n), at(e, s), at(w, s), at(w, n)];
const warehouse: OsmBuilding = {
  rings: [box(-0.12, -0.13, 0.14, 0.11), box(-0.045, -0.10, 0.045, -0.035)],
  tags: { building: 'warehouse' },
};

function fixture(): OverpassJson {
  const raw: OverpassJson = { elements: [], foundations: [warehouse] };
  const way = (id: number, ring: LonLat[], tags?: Record<string, string>): RawWay => {
    const nodes = ring.slice(0, -1).map(([lon, lat], i) => {
      const node = id * 100 + i;
      raw.elements.push({ type: 'node', id: node, lon, lat });
      return node;
    });
    return { type: 'way', id, nodes: [...nodes, nodes[0]], tags };
  };
  raw.elements.push(way(1, warehouse.rings[0]), way(2, warehouse.rings[1]), {
    type: 'relation', id: 5, tags: { ...warehouse.tags, type: 'multipolygon' },
    members: [{ type: 'way', ref: 1, role: 'outer' }, { type: 'way', ref: 2, role: 'inner' }],
  });
  const part = { 'building:part': 'yes', height: '18', 'roof:shape': 'flat' };
  raw.elements.push(way(3, box(-0.092, 0.012, -0.022, 0.068), part), way(4, box(0.022, 0.012, 0.094, 0.068), part));
  return raw;
}

function elevation(x: number, y: number): number {
  const inside = x >= -0.12 && x <= 0.14 && y >= -0.13 && y <= 0.11;
  const courtyard = x >= -0.045 && x <= 0.045 && y >= -0.10 && y <= -0.035;
  if (inside) return courtyard ? 142 : 170;
  if (x > 0.3) return 135 + 120 * y;
  return LEVEL;
}

function tileDem(tile: Tile): { heights: Float32Array; borders: TileBorders } {
  const scale = 2 ** (CORNER.z - tile.z);
  const height = (x: number, y: number) => elevation((tile.x + x / GRID) * scale - CORNER.x, (tile.y + y / GRID) * scale - CORNER.y);
  const line = (sample: (i: number) => number) => Float32Array.from({ length: GRID + 1 }, (_, i) => sample(i));
  const heights = Float32Array.from({ length: (GRID + 1) ** 2 }, (_, i) => height(i % (GRID + 1), Math.floor(i / (GRID + 1))));
  const borders: TileBorders = {
    n: line((x) => height(x, 0)), s: line((x) => height(x, GRID)),
    w: line((y) => height(0, y)), e: line((y) => height(GRID, y)),
  };
  if (tile.z === 14) borders.coarse = terrainSource.parentEdges(tile, tileDem({ z: 13, x: tile.x >> 1, y: tile.y >> 1 }).borders);
  return { heights, borders };
}

vi.mock('../src/world/tile-cache', () => ({
  setOsmRawStamp: () => undefined,
  getOsmRaw: async () => ({ key: 'raw', ts: 0, json: JSON.stringify(fixture()) }),
}));
vi.mock('../src/world/terrain-source', async (original) => ({
  ...await original<typeof import('../src/world/terrain-source')>(),
  loadTileDem: async (tile: Tile) => tileDem(tile),
  demHeights: async (points: LonLat[]) => {
    const project = tileLattice(CORNER, 1);
    return Float64Array.from(points, (p) => elevation(...project(p)));
  },
}));

describe('large building foundations', () => {
  it('levels the terrain and collision prisms on all four tiles while preserving a courtyard', async () => {
    const raw = { json: JSON.stringify(fixture()) };
    for (const dx of [-1, 0]) {
      for (const dy of [-1, 0]) {
        const tile = { ...CORNER, x: CORNER.x + dx, y: CORNER.y + dy };
        const inputs = await loadTerrainInputs(tile, GRID, raw);
        const debug = {} as TinDebug;
        const tin = buildSurfaceTin(tile, GRID, inputs.heights, { ...inputs, debug });
        expect(debug.missing).toBe(0);
        const rendered = tinSampler(tin, tile);
        const packed = await buildGroundTile(tile);
        const collision = groundSampler(packed, tile);
        const interior = at(dx < 0 ? -0.07 : 0.072, dy < 0 ? -0.06 : 0.045);
        expect(rendered(...at(0, 0))).toBeCloseTo(LEVEL, 6);
        const located = tinLocator(tin, tile)(...interior)!;
        const tri = tin.tris[located.tri];
        const vertices = [tri.a, tri.b, tri.c].map((i) => [tin.vx[i], tin.vy[i], tin.vh[i]]);
        expect(rendered(...interior), JSON.stringify({ tile, vertices, missing: debug.missing })).toBeCloseTo(LEVEL, 6);
        expect(collision(...interior)).toBeCloseTo(LEVEL, 6);
        if (dy < 0) expect(rendered(...at(dx < 0 ? -0.015 : 0.015, -0.065))).toBeGreaterThan(135);
        expect(packed.prisms).toHaveLength(2);
        for (const prism of packed.prisms!) expect(prism.top).toBeCloseTo(LEVEL + 18, 6);
      }
    }
  });

  it('joins the z14 foundation to the z13 surface along the courtyard and the exterior wall', async () => {
    const coarse = { z: 13, x: (CORNER.x >> 1) - 1, y: CORNER.y >> 1 };
    const fine = { ...CORNER, y: CORNER.y - 1 };
    const raw = { json: JSON.stringify(fixture()) };
    const [coarseInputs, fineInputs] = await Promise.all([
      loadTerrainInputs(coarse, GRID, undefined, { areas: [], foundations: [warehouse] }), loadTerrainInputs(fine, GRID, raw),
    ]);
    const coarseTin = buildSurfaceTin(coarse, GRID, coarseInputs.heights, coarseInputs);
    const fineTin = buildSurfaceTin(fine, GRID, fineInputs.heights, fineInputs);
    const west = 4;
    const morphed = { ...fineTin, vh: fineTin.vh.map((h, i) => (fineTin.coarse!.edges[i] & west) ? h + fineTin.coarse!.dh[i] : h) };
    const a = tinSampler(morphed, fine), b = tinSampler(coarseTin, coarse);
    for (let i = 0; i <= 100; i++) {
      const p = at(0, -i / 100);
      expect(a(...p), `Seam sample ${i}`).toBeCloseTo(b(...p), 4);
    }
  });

  it('rejects a footprint when the ground around its walls has a large height difference', async () => {
    const building = { ...warehouse, rings: [box(0.4, -0.08, 0.6, 0.08)] };
    expect(await buildBuildingPad({ key: 'on-slope', building })).toBeNull();
  });

  it('uses closer DEM samples when a steep slope begins beyond the ground next to the building', async () => {
    const site = { lat: 69, lon: 33 };
    const ring = [[0, 0], [100, 0], [100, 60], [0, 60], [0, 0]].map(([east, north]): LonLat => {
      const { lon, lat } = enuToLatLon(site, east, north, 0);
      return [lon, lat];
    });
    const building = { rings: [ring] };
    const { origin, polygon } = projectOutline(building.rings);
    const sampler = vi.spyOn(terrainSource, 'demHeights').mockImplementation(async (points) =>
      Float64Array.from(points, ([lon, lat]) => {
        const [east, north] = latLonToEnu(origin, lat, lon, 0);
        return signedOutlineDistance(polygon.local, east, north) > 18 && east < 0 ? 110 : LEVEL;
      }));
    try {
      expect((await buildBuildingPad({ key: 'arctic-station', building }))?.h0).toBe(LEVEL);
    } finally {
      sampler.mockRestore();
    }
  });

  it('samples outside a deeply recessed footprint while keeping the recess out of the pad', async () => {
    const ring = [
      at(0.16, 0.35), at(0.20, 0.35), at(0.20, 0.39), at(0.16, 0.39),
      at(0.16, 0.376), at(0.195, 0.376), at(0.195, 0.364), at(0.16, 0.364),
      at(0.16, 0.35),
    ];
    const pad = await buildBuildingPad({ key: 'recessed', building: { rings: [ring] } });
    expect(pad?.h0).toBe(LEVEL);
    expect(pad?.polygon?.rings).toEqual([ring]);
  });

  it('puts the buildings on a shared pad at the same absolute height', async () => {
    const annex: OsmBuilding = { rings: [box(0.14, -0.13, 0.19, 0.11)], tags: { building: 'yes' } };
    const building = {
      rings: [box(-0.12, -0.13, 0.19, 0.11), warehouse.rings[1]],
      buildingOutlines: [outlineKey(warehouse.rings[0]), outlineKey(annex.rings[0])],
    };
    const pad = await buildBuildingPad({ key: 'shared', building });
    expect(pad?.h0).toBe(LEVEL);
    const members = applyBuildingFootings([warehouse, annex], [pad!]);
    expect(members.map(({ rings }) => rings)).toEqual([warehouse.rings, annex.rings]);
    expect(members.map(({ tags }) => Number(tags[PAD_BASE_TAG]))).toEqual([LEVEL, LEVEL]);
  });
});
