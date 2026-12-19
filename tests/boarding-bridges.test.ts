import { describe, expect, it } from 'vitest';
import { buildBuildingMesh, WINDOW_ATTR_FLOATS } from '../src/world/building-mesher';
import { clipTileData } from '../src/world/clip';
import { latLonToEnu, tileCenter, tileForLatLon } from '../src/world/geodesy';
import { filterOsmApi } from '../src/world/osm-api';
import { pmtilesToOverpass } from '../src/world/osm-pmtiles';
import { outlineKey, type LonLat } from '../src/world/osm-types';
import { parseOverpass, type OverpassJson } from '../src/world/overpass';
import { layer, mvt } from './mvt-encoder';
import yakutskApron from './fixtures/yakutsk-apron.json';
import yakutskOutline from './fixtures/yakutsk-terminal.json';

// Vertices of OSM way 261041140, the main Yakutsk passenger terminal.
const outline = yakutskOutline as LonLat[];
const tile = tileForLatLon(62.08627, 129.75182, 14);

function way(id: number, points: LonLat[], tags: Record<string, string>): OverpassJson['elements'] {
  const nodes = points.map(([lon, lat], i) => ({ type: 'node' as const, id: id * 1000 + i, lon, lat }));
  const ids = nodes.map((node) => node.id);
  if (nodes[0].lon === nodes.at(-1)?.lon && nodes[0].lat === nodes.at(-1)?.lat) ids[ids.length - 1] = ids[0];
  return [...nodes, { type: 'way', id, nodes: ids, tags }];
}

function terminalFrom(ring: LonLat[], apron = yakutskApron as LonLat[]): OverpassJson {
  return {
    elements: [...way(1, ring, { building: 'transportation', aeroway: 'terminal' }),
      ...(apron.length ? way(2, apron, { aeroway: 'apron' }) : [])],
    foundations: [{ rings: [ring], buildingOutlines: [outlineKey(ring)] }],
  };
}

describe('boarding bridge inference from terminal footprints', () => {
  it.each([false, true])('separates all three bridges and their footing edge (reversed, relocated ring: %s)', (reverse) => {
    const open = outline.slice(0, -1);
    const rotated = reverse ? [...open.slice(16), ...open.slice(0, 16)].reverse() : open;
    // Rotate the footprint by 90 degrees in metres and move it to another latitude.
    const transform = ([lon, lat]: LonLat): LonLat => reverse ? [12 - (lat - 62.08627) / Math.cos(45 * Math.PI / 180),
      45 + (lon - 129.75182) * Math.cos(62.08627 * Math.PI / 180)] : [lon, lat];
    const data = parseOverpass(terminalFrom([...rotated, rotated[0]].map(transform), (yakutskApron as LonLat[]).map(transform)));
    const terminal = data.buildings.find((b) => b.tags.aeroway === 'terminal')!;
    expect(terminal.rings[0].length).toBeLessThan(outline.length - 45);
    expect(data.foundations?.[0].rings).toEqual(terminal.rings);
    expect(data.foundations?.[0].buildingOutlines).toEqual([outlineKey(terminal.rings[0])]);
    expect(data.buildings.filter((b) => b.boardingBridge)).toHaveLength(3);
  });

  it('leaves protrusions without airside evidence and extensions as wide as a building intact', () => {
    const original = parseOverpass(terminalFrom(outline, []));
    expect(original.buildings).toHaveLength(1);
    expect(original.buildings[0].rings).toEqual([outline]);
    // Widen the wings well beyond a boarding corridor, retaining the same OSM tags and positions relative to the apron.
    const widen = ([lon, lat]: LonLat): LonLat => [lon, 62.08627 + (lat - 62.08627) * 2.5];
    const wide = parseOverpass(terminalFrom(outline.map(widen), (yakutskApron as LonLat[]).map(widen)));
    expect(wide.buildings).toHaveLength(1);
  });

  it('draws an elevated passage between its support and wheel assembly', () => {
    const data = clipTileData(parseOverpass(terminalFrom(outline)), tile);
    const bridge = data.buildings.filter((b) => b.boardingBridge).at(-1)!;
    const mesh = buildBuildingMesh({ tile, sampleHeight: () => 100, buildings: [bridge], bakeWindowLight: true });
    expect(mesh.coreVertexCount).toBeGreaterThan(0);
    expect(mesh.windows).toHaveLength(mesh.ramps.length * WINDOW_ATTR_FLOATS);
    const [x] = latLonToEnu(tileCenter(tile), 62.08614, 129.75115, 0);
    let passage = 0, ground = 0;
    for (let i = 0; i < mesh.vertices.length; i += 18) {
      const xs = [mesh.vertices[i], mesh.vertices[i + 6], mesh.vertices[i + 12]];
      const ys = [mesh.vertices[i + 1], mesh.vertices[i + 7], mesh.vertices[i + 13]];
      if (Math.min(...ys) <= 100.05) ground++;
      if (Math.min(...xs) < x && Math.max(...xs) > x) {
        expect(Math.min(...ys)).toBeGreaterThan(103);
        passage++;
      }
    }
    expect(ground).toBeGreaterThan(0);
    expect(passage).toBeGreaterThan(0);
  });
});

describe('boarding bridge OSM tags', () => {
  it('keeps and meshes a tagged centreline in the OSM API source', () => {
    // OSM way 437909060, Seattle–Tacoma airport, gate S16.
    const points: LonLat[] = [[-122.3031211, 47.4384421], [-122.3033232, 47.4384088],
      [-122.303363, 47.4384023], [-122.3034641, 47.4382932]];
    const raw = { elements: way(4, points, { aeroway: 'jet_bridge', highway: 'corridor', ref: 'S16', width: '4', min_height: '4.8' }) };
    const data = parseOverpass(filterOsmApi(raw, 'full'));
    expect(data.lines).toHaveLength(0);
    expect(data.buildings).toHaveLength(1);
    const bridge = data.buildings[0];
    expect(bridge.boardingBridge).toBeDefined();
    expect(bridge.tags.ref).toBe('S16');
    const mesh = buildBuildingMesh({ tile: tileForLatLon(47.4384, -122.3033, 14), sampleHeight: () => 100, buildings: [bridge] });
    const top = mesh.vertices.reduce((y, v, i) => i % 6 === 1 ? Math.max(y, v) : y, -Infinity);
    expect(top).toBeGreaterThan(107.4);
  });

  it('uses the tagged centreline when the same bridge is also part of the terminal outline', () => {
    const raw = terminalFrom(outline);
    raw.elements.push(...way(3, [[129.75081, 62.086154], [129.75108, 62.086153], [129.75137, 62.08613]],
      { aeroway: 'jet_bridge', ref: 'B03', width: '3.8' }));
    const bridges = parseOverpass(raw).buildings.filter((b) => b.boardingBridge);
    expect(bridges).toHaveLength(3);
    expect(bridges.find((b) => b.tags.ref === 'B03')?.boardingBridge?.connected).toBe(true);
  });

  it('reads tagged ways and polygons emitted in vector tiles', () => {
    const tags = { aeroway: 'jet_bridge' };
    const raw = pmtilesToOverpass(mvt(
      layer('lines', [{ type: 2, props: { ...tags, ref: 'A1' }, parts: [[[520, 300], [562, 320], [590, 322]]] }]),
      layer('areas', [{ type: 3, props: { ...tags, ref: 'A2' }, parts: [[[520, 350], [570, 350], [570, 358], [520, 358], [520, 350]]] }]),
    ), tile, { aerodromes: [], runways: [] });
    const data = parseOverpass(raw);
    expect(data.buildings.filter((b) => b.boardingBridge).map((b) => b.tags.ref).sort()).toEqual(['A1', 'A2']);
  });
});
