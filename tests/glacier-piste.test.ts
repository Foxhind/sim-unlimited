import { describe, expect, it } from 'vitest';
import { RAMP, rampGlowLevel, snowy, withGlow } from '../src/engine/palette';
import { buildGroundCover } from '../src/world/ground-cover';
import { tileCenter, type Tile } from '../src/world/geodesy';
import { filterOsmApi } from '../src/world/osm-api';
import { buildOsmMesh } from '../src/world/osm-mesher';
import { pmtilesToOverpass } from '../src/world/osm-pmtiles';
import type { LonLat, OsmArea, OsmLine } from '../src/world/osm-types';
import { osmFilter, parseOverpass } from '../src/world/overpass';
import { buildProps, TREE_STRIDE } from '../src/world/props-mesher';
import { buildSurfaceTin } from '../src/world/surface-tin';
import { buildTerrainMesh } from '../src/world/terrain-mesher';
import { treeClearance } from '../src/world/tree-clearance';
import { classifyArea, GLACIER_BIAS, PISTE_BIAS, pisteRamp, pisteWidth, PITCH_GLOW, UNLIT_ROAD_GLOW } from '../src/world/way-styles';
import { DEFAULT_AREA_STYLES } from '../src/world/area-styles';
import { layer, mvt, square as mvtSquare } from './mvt-encoder';

const TILE: Tile = { z: 14, x: 8707, y: 5743 };
const GRID = 64;
const center = tileCenter(TILE);
const KX = 111320 * Math.cos((center.lat * Math.PI) / 180), KY = 111320;
const pt = (x: number, y: number): LonLat => [center.lon + x / KX, center.lat + y / KY];
const box = (cx: number, cy: number, halfM: number): LonLat[] => [
  pt(cx - halfM, cy - halfM),
  pt(cx + halfM, cy - halfM),
  pt(cx + halfM, cy + halfM),
  pt(cx - halfM, cy + halfM),
  pt(cx - halfM, cy - halfM),
];
const flat = (h = 2200) => new Float32Array((GRID + 1) * (GRID + 1)).fill(h);

describe('glaciers and ski pistes', () => {
  it('selects and parses glaciers and pistes from Overpass, OSM API, and PMTiles', () => {
    const full = osmFilter('full');
    const large = osmFilter('large');
    expect(full).toContain('glacier');
    expect(full).toContain('piste:type');
    expect(large).toContain('way["natural"="glacier"]');
    expect(large).toContain('relation["natural"="glacier"]');

    const glacierNodes = box(0, 0, 80).slice(0, -1).map(([lon, lat], i) => ({ type: 'node' as const, id: 10 + i, lon, lat }));
    const snowParkNodes = box(200, 0, 25).slice(0, -1).map(([lon, lat], i) => ({ type: 'node' as const, id: 20 + i, lon, lat }));
    const pisteLineNodes = [pt(-50, -50), pt(50, 50)].map(([lon, lat], i) => ({ type: 'node' as const, id: 30 + i, lon, lat }));
    const nordicLoopNodes = box(-200, 0, 30).slice(0, -1).map(([lon, lat], i) => ({ type: 'node' as const, id: 40 + i, lon, lat }));
    const filtered = filterOsmApi({
      elements: [
        ...glacierNodes,
        ...snowParkNodes,
        ...pisteLineNodes,
        ...nordicLoopNodes,
        { type: 'way', id: 100, nodes: [10, 11, 12, 13, 10], tags: { natural: 'glacier' } },
        { type: 'way', id: 101, nodes: [20, 21, 22, 23, 20], tags: { 'piste:type': 'snow_park' } },
        { type: 'way', id: 102, nodes: [30, 31], tags: { 'piste:type': 'downhill' } },
        { type: 'way', id: 103, nodes: [40, 41, 42, 43, 40], tags: { 'piste:type': 'nordic' } },
      ],
    }, 'full');
    const parsed = parseOverpass(filtered);
    expect(parsed.areas.map((a) => a.tags.natural ?? a.tags['piste:type'])).toEqual(['glacier', 'snow_park']);
    expect(parsed.lines.map((l) => l.tags['piste:type'])).toEqual(['downhill', 'nordic']);

    // Single-ring piste multipolygons quantized into PMTiles `areas` still parse as areas.
    const vectorTile = mvt(
      layer('areas', [
        { type: 3, props: { natural: 'glacier' }, parts: [mvtSquare(1800, 1800, 200)] },
        { type: 3, props: { 'piste:type': 'downhill' }, parts: [mvtSquare(2200, 2200, 120)] },
      ]),
      layer('lines', [
        { type: 2, props: { 'piste:type': 'downhill', 'piste:lit': 'yes' }, parts: [[[2000, 1800], [2000, 2200]]] },
      ]),
    );
    const fromPm = parseOverpass(pmtilesToOverpass(vectorTile, TILE, { aerodromes: [], runways: [] }));
    expect(fromPm.areas.map((a) => a.tags.natural ?? a.tags['piste:type'])).toEqual(['glacier', 'downhill']);
    expect(fromPm.lines.map((l) => l.tags['piste:type'])).toEqual(['downhill']);
  });

  it('classifies glacier areas, seasonal pistes, lit pistes, and piste line widths', () => {
    expect(classifyArea({ natural: 'glacier' }, DEFAULT_AREA_STYLES)).toEqual({ ramp: RAMP.GLACIER, bias: GLACIER_BIAS, water: false });
    expect(classifyArea({ 'piste:type': 'downhill', area: 'yes' }, DEFAULT_AREA_STYLES)).toEqual({
      ramp: snowy(RAMP.PISTE),
      bias: PISTE_BIAS,
      water: false,
    });
    expect(pisteRamp({ 'piste:type': 'downhill', 'piste:lit': 'yes' })).toBe(withGlow(snowy(RAMP.PISTE), PITCH_GLOW));
    expect(pisteWidth({ 'piste:type': 'downhill' })).toBe(24);
    expect(pisteWidth({ 'piste:type': 'nordic', width: '6' })).toBe(6);
    expect(pisteWidth({ 'piste:type': 'downhill', area: 'yes' })).toBeUndefined();
    expect(pisteWidth({ 'piste:type': 'downhill', tunnel: 'yes' })).toBeUndefined();
  });

  it('meshes glaciers, pistes over glaciers without summer grass, lit pistes, and pistes on tracks', () => {
    const glacier: OsmArea = { rings: [box(0, 0, 160)], tags: { natural: 'glacier' } };
    const seasonalPiste: OsmLine = { points: [pt(-400, 250), pt(400, 250)], tags: { 'piste:type': 'downhill' } };
    const glacierPiste: OsmLine = { points: [pt(-120, 0), pt(120, 0)], tags: { 'piste:type': 'downhill' } };
    const litTrackPiste: OsmLine = { points: [pt(-400, -250), pt(400, -250)], tags: { highway: 'track', 'piste:type': 'nordic', 'piste:lit': 'yes' } };

    const data = { areas: [glacier], lines: [seasonalPiste, glacierPiste, litTrackPiste], points: [], buildings: [] };
    const cover = buildGroundCover(TILE, GRID, data);
    const surface = buildSurfaceTin(TILE, GRID, flat(), { cover });
    const terrain = buildTerrainMesh({ tile: TILE, grid: GRID, heights: flat(), skirtDepth: 0, surface, cover });

    const ramps = new Set<number>(terrain.ramps);
    expect(ramps.has(RAMP.GLACIER)).toBe(true);
    expect(ramps.has(snowy(RAMP.PISTE))).toBe(true);
    expect(ramps.has(RAMP.PISTE)).toBe(true);
    expect(ramps.has(withGlow(snowy(RAMP.PISTE), PITCH_GLOW))).toBe(true);
    expect(rampGlowLevel(UNLIT_ROAD_GLOW)).toBe(0);

    // Legacy !cover fallback also emits piste ribbons over terrain.
    const legacySurface = buildSurfaceTin(TILE, GRID, flat());
    const osm = buildOsmMesh({ tile: TILE, detail: 'full', data, sampleHeight: () => 2200, tin: legacySurface });
    expect(Array.from(osm.ramps)).toContain(snowy(RAMP.PISTE));
  });

  it('clears forest trees inside glaciers and ski pistes', () => {
    const glacier: OsmArea = { rings: [box(0, 0, 120)], tags: { natural: 'glacier' } };
    const linearPiste: OsmLine = { points: [pt(-300, -250), pt(300, -250)], tags: { 'piste:type': 'downhill', width: '40' } };
    const polygonPiste: OsmArea = { rings: [box(0, 250, 60)], tags: { 'piste:type': 'snow_park' } };
    const forest: OsmArea = { rings: [box(0, 0, 400)], tags: { landuse: 'forest' } };

    const clearance = treeClearance(
      TILE,
      [linearPiste],
      [glacier, polygonPiste, forest],
      (lon, lat) => [(lon - center.lon) * KX, -(lat - center.lat) * KY],
      10,
    );
    expect(clearance(0, 0)).toBe(0);
    expect(clearance(0, -250)).toBe(0);
    expect(clearance(0, 250)).toBe(0);
    expect(clearance(250, 0)).toBeGreaterThan(0);

    const props = buildProps({
      tile: TILE,
      detail: 'full',
      data: { areas: [glacier, polygonPiste, forest], lines: [linearPiste], points: [], buildings: [] },
      sampleHeight: () => 2000,
    });
    for (let i = 0; i < props.trees.length; i += TREE_STRIDE) {
      const x = props.trees[i];
      const z = props.trees[i + 2];
      // Tree z is south (+z = -y): linearPiste at cy = -250 => z = +250; polygonPiste at cy = +250 => z = -250.
      const inGlacier = Math.abs(x) < 120 && Math.abs(z) < 120;
      const inPolygonPiste = Math.abs(x) < 60 && Math.abs(z + 250) < 60;
      const inLinearPiste = Math.abs(x) <= 300 && Math.abs(z - 250) < 20;
      expect(inGlacier || inPolygonPiste || inLinearPiste).toBe(false);
    }
  });
});
