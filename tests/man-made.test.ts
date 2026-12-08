import { describe, expect, it } from 'vitest';
import { fitBridgeOutlines } from '../src/world/bridge-outlines';
import { buildDecks, type DeckRun, type DeckStation } from '../src/world/bridge-mesher';
import { enuToLatLon, latLonToEnu, tileCenter } from '../src/world/geodesy';
import { manMadeKind, MAN_MADE_POINTS } from '../src/world/man-made-tags';
import { buildManMade } from '../src/world/man-made-mesher';
import { filterOsmApi } from '../src/world/osm-api';
import { pmtilesToOverpass } from '../src/world/osm-pmtiles';
import { parseOverpass } from '../src/world/overpass';
import { buildOsmMesh } from '../src/world/osm-mesher';
import type { LonLat, OsmArea, OsmPoint, OsmTileData } from '../src/world/osm-types';
import { buildProps, TREE_STRIDE } from '../src/world/props-mesher';
import { STRUCTURE } from '../src/world/structure-kinds';
import { treeClearance } from '../src/world/tree-clearance';
import { layer, mvt, square } from './mvt-encoder';
import { areaOf, data as roadData, M, osmMeshOf, road } from './roads-helpers';

const tile = { z: 14, x: 9517, y: 6398 };
const center = tileCenter(tile);
const at = (x: number, z: number): LonLat => {
  const ll = enuToLatLon(center, x, -z, 0);
  return [ll.lon, ll.lat];
};
const rectangle = (x0: number, z0: number, x1: number, z1: number): LonLat[] => [at(x0, z0), at(x1, z0), at(x1, z1), at(x0, z1), at(x0, z0)];
const enu = (lon: number, lat: number): [number, number] => {
  const [x, n] = latLonToEnu(center, lat, lon, 0);
  return [x, -n];
};
const flat = () => 20;
const data = (d: Partial<OsmTileData> = {}): OsmTileData => ({ lines: [], areas: [], points: [], buildings: [], ...d });
const heights = (vertices: Float32Array) => vertices.filter((_, i) => i % 6 === 1);

describe('man-made structures', () => {
  it.each(MAN_MADE_POINTS)('builds a %s point model at the mapped height', (kind) => {
    const osm = data({ points: [{ at: at(0, 0), tags: { man_made: kind, height: '18', diameter: '5' } }] });
    const { parts } = buildManMade(tile, osm, flat);
    const mesh = parts[0][0];
    expect(mesh.vertices.every(Number.isFinite)).toBe(true);
    expect(mesh.vertices.length).toBe(mesh.ramps.length * 6);
    expect(Math.max(...heights(mesh.vertices))).toBeCloseTo(38, 3);
    if (kind === 'chimney') {
      for (let i = 0; i < mesh.vertices.length; i += 6) {
        if (mesh.vertices[i + 1] === 38) expect(Math.hypot(mesh.vertices[i], mesh.vertices[i + 2])).toBeGreaterThan(0.8);
      }
    }
  });

  it('uses the footprint in place of a duplicate point without redrawing a tagged building', () => {
    const tags = { man_made: 'storage_tank', height: '12' };
    const area = { rings: [rectangle(-6, -6, 6, 6)], tags };
    const points = [{ at: at(0, 0), tags }];
    const result = buildManMade(tile, data({ areas: [area], points }), flat);
    expect(result.parts[0][1]).toBe(STRUCTURE.TANK);
    const v = result.parts[0][0].vertices;
    expect(v).toEqual(buildManMade(tile, data({ areas: [area] }), flat).parts[0][0].vertices);
    expect(Math.max(...heights(v))).toBeCloseTo(32, 4);
    expect(Math.max(...v.filter((_, i) => i % 6 === 0))).toBeCloseTo(6, 4);
    expect(buildManMade(tile, data({ areas: [area], points, buildings: [{ ...area, tags: { ...tags, building: 'yes' } }] }), flat).parts).toHaveLength(0);
  });

  it('leaves communication towers and coincident power supports to their existing builders', () => {
    const points: OsmPoint[] = [
      { at: at(-5, 0), tags: { man_made: 'tower', 'tower:type': 'communication' } },
      { at: at(0, 0), tags: { man_made: 'utility_pole' } },
    ];
    const lines = [{ points: [at(0.4, 0), at(30, 0)], tags: { power: 'minor_line' } }];
    expect(buildManMade(tile, data({ points, lines }), flat).parts).toHaveLength(0);
  });

  it('only draws surface pipes and reads a bare diameter in millimetres', () => {
    const points = [at(-14, 0), at(14, 0)];
    const tags = { man_made: 'pipeline', location: 'overhead', min_height: '5', diameter: '1200' };
    const above = buildManMade(tile, data({ lines: [{ points, tags }] }), flat);
    expect(above.lines[1]).toBeCloseTo(25.6, 4);
    expect(Math.max(...heights(above.parts[0][0].vertices))).toBeCloseTo(26.2, 4);
    const below = buildManMade(tile, data({ lines: [{ points, tags: { ...tags, location: 'underground' } }] }), flat);
    expect(below.parts).toHaveLength(0);
  });
});

it('loads the newly drawn point, line and polygon features from PMTiles and the API filter', () => {
  const bytes = mvt(
    layer('areas', [
      { type: 3, props: { man_made: 'bridge', layer: '1' }, parts: [square(2000, 2000, 20)] },
      { type: 3, props: { man_made: 'clearcut' }, parts: [square(2050, 2000, 20)] },
      { type: 3, props: { man_made: 'silo' }, parts: [square(2100, 2000, 10)] },
    ]),
    layer('lines', [
      { type: 2, props: { man_made: 'cutline', width: '7' }, parts: [[[1990, 2010], [2100, 2010]]] },
      { type: 2, props: { man_made: 'pipeline', location: 'overhead' }, parts: [[[2000, 2020], [2150, 2020]]] },
    ]),
    layer('points', [{ type: 1, props: { man_made: 'flagpole' }, parts: [[[2000, 2000]]] }]),
  );
  const raw = pmtilesToOverpass(bytes, tile, { aerodromes: [], runways: [] });
  for (const osm of [parseOverpass(raw), parseOverpass(filterOsmApi(raw, 'full'))]) {
    expect(osm.areas.map((a) => a.tags.man_made)).toEqual(['bridge', 'clearcut', 'silo']);
    expect(osm.lines.map((l) => l.tags.man_made)).toEqual(['cutline', 'pipeline']);
    expect(manMadeKind(osm.points[0].tags.man_made)).toBe('flagpole');
  }
});

it('keeps procedural trees out of marked clearings and preserves a surveyed tree', () => {
  const rings = [rectangle(-20, -20, 20, 20)];
  const areas: OsmArea[] = [{ rings, tags: { natural: 'wood' } }, { rings, tags: { man_made: 'clearcut' } }];
  const lines = [{ points: [at(-20, 40), at(20, 40)], tags: { man_made: 'cutline', width: '10' } }];
  const clear = treeClearance(tile, lines, areas, enu, 12);
  expect(clear(0, 0)).toBe(0);
  expect(clear(0, 43)).toBe(0);
  expect(clear(0, 49)).toBeCloseTo(4, 3);
  expect(clear(0, 0, true)).toBe(12);
  const props = buildProps({ tile, detail: 'full', data: data({ areas, lines, points: [{ at: at(0, 0), tags: { natural: 'tree' } }] }), sampleHeight: flat });
  expect(props.trees).toHaveLength(TREE_STRIDE);
});

describe('bridge outlines', () => {
  const deck = (z: number, layer = 1): DeckRun => ({
    bridge: true, earth: 0, layer, level: true,
    stations: [-18, 0, 18].map((x): DeckStation => ({ x, z, d: x + 18, y: 32, ground: 20, groundL: 20, groundR: 20, nx: 0, nz: -1, half: 2 })),
  });
  const outline = { rings: [rectangle(-20, -8, 20, 10)], tags: { man_made: 'bridge', layer: '1' } };

  it('widens the slab at the original deck height without altering the ground or the other layer', () => {
    const runs = [deck(0), deck(1, 2)];
    fitBridgeOutlines(runs, [outline], enu);
    const s = runs[0].stations[1];
    expect(s.outlineWidths?.[0]).toBeCloseTo(8, 3);
    expect(s.outlineWidths?.[1]).toBeCloseTo(10, 3);
    expect(runs[1].stations[1].outlineWidths).toBeUndefined();
    expect(s).toMatchObject({ y: 32, ground: 20, half: 2 });
    const mesh = buildDecks([runs[0]]);
    expect(Math.max(...mesh.vertices.filter((_, i) => i % 6 === 2))).toBeCloseTo(10, 3);
  });

  it.each([0, 6])('divides a shared outline between parallel carriageways with a %s m height difference', (rise) => {
    const runs = [deck(-3), deck(3)];
    for (const s of runs[1].stations) s.y += rise;
    fitBridgeOutlines(runs, [outline], enu);
    expect(runs[0].stations[1].r?.[1]).toBeCloseTo(0, 3);
    expect(runs[1].stations[1].l?.[1]).toBeCloseTo(0, 3);
    expect(runs[0].stations[1].l?.[1]).toBeCloseTo(-8, 3);
    expect(runs[1].stations[1].r?.[1]).toBeCloseTo(10, 3);
    expect(runs[1].stations[1].y - runs[0].stations[1].y).toBe(rise);
  });

  it('widens the bridge in the world mesh and leaves the road ribbons and terrain intact', () => {
    const roadDeck = road({ highway: 'residential', bridge: 'yes', layer: '1', width: '7' }, [[26, 32], [32, 32], [38, 32]]);
    const bridge = areaOf({ man_made: 'bridge', layer: '1' }, [[26, 32 - 9 * M], [38, 32 - 9 * M], [38, 32 + 13 * M], [26, 32 + 13 * M]]);
    const withOutline = osmMeshOf(roadData([roadDeck], [bridge]), flat);
    const withoutOutline = osmMeshOf(roadData([roadDeck]), flat);
    for (const cfg of [withOutline, withoutOutline]) cfg.opts.roads!.z.fill(27);
    const fitted = buildOsmMesh(withOutline.opts), plain = buildOsmMesh(withoutOutline.opts);
    expect(fitted.bridges.vertices.length).toBeGreaterThan(0);
    expect(fitted.bridges.vertices).not.toEqual(plain.bridges.vertices);
    expect(fitted.roads.vertices).toEqual(plain.roads.vertices);
    expect(withOutline.tin.tris).toEqual(withoutOutline.tin.tris);
    expect(withOutline.tin.vh).toEqual(withoutOutline.tin.vh);
  });
});
