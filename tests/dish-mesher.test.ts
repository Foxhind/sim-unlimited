import { describe, expect, it } from 'vitest';
import { enuToLatLon, tileCenter } from '../src/world/geodesy';
import { buildManMade } from '../src/world/man-made-mesher';
import { isDishAntenna } from '../src/world/man-made-tags';
import { buildMasts, isAntenna } from '../src/world/mast-mesher';
import { filterOsmApi } from '../src/world/osm-api';
import { pmtilesToOverpass } from '../src/world/osm-pmtiles';
import type { LonLat, OsmArea, OsmTileData } from '../src/world/osm-types';
import { overpassQuery, parseOverpass, type OverpassJson } from '../src/world/overpass';
import { STRUCTURE } from '../src/world/structure-kinds';
import { layer, mvt } from './mvt-encoder';

const tile = { z: 14, x: 9517, y: 6398 };
const center = tileCenter(tile);
const at = (x: number, z: number): LonLat => {
  const ll = enuToLatLon(center, x, -z, 0);
  return [ll.lon, ll.lat];
};
const circle = (r: number, sides = 32): LonLat[] => {
  const pts = Array.from({ length: sides }, (_, i) => {
    const a = (i * 2 * Math.PI) / sides;
    return at(Math.cos(a) * r, Math.sin(a) * r);
  });
  return [...pts, pts[0]];
};
const flat = () => 20;
const data = (d: Partial<OsmTileData> = {}): OsmTileData => ({ lines: [], areas: [], points: [], buildings: [], ...d });
const heights = (vertices: Float32Array) => vertices.filter((_, i) => i % 6 === 1);

const LOVELL_TAGS = {
  area: 'yes',
  landmark: 'yes',
  man_made: 'telescope',
  name: 'Lovell Telescope',
  'telescope:diameter': '76',
  'telescope:type': 'radio',
  'tower:construction': 'dish',
};

describe('dish antenna classification', () => {
  it('recognizes Lovell Telescope, dish towers, and radio telescopes while excluding optical and array telescopes', () => {
    expect(isDishAntenna(LOVELL_TAGS)).toBe(true);
    expect(isAntenna(LOVELL_TAGS)).toBe(false);

    const dishTower = { man_made: 'tower', 'tower:type': 'communication', 'tower:construction': 'dish' };
    expect(isDishAntenna(dishTower)).toBe(true);
    expect(isAntenna(dishTower)).toBe(false);

    const dishAntenna = { man_made: 'antenna', 'tower:construction': 'dish' };
    expect(isDishAntenna(dishAntenna)).toBe(true);
    expect(isAntenna(dishAntenna)).toBe(false);

    expect(isDishAntenna({ man_made: 'tower', 'tower:construction': 'dish' })).toBe(true);
    expect(isDishAntenna({ man_made: 'telescope', 'telescope:type': 'radio' })).toBe(true);
    expect(isDishAntenna({ man_made: 'telescope', 'telescope:construction': 'dish' })).toBe(true);

    expect(isDishAntenna({ man_made: 'telescope', 'telescope:type': 'optical' })).toBe(false);
    expect(isDishAntenna({ man_made: 'telescope', 'telescope:type': 'radio', 'telescope:construction': 'array' })).toBe(false);
    expect(isDishAntenna({ man_made: 'telescope' })).toBe(false);
  });
});

describe('dish antenna meshing and OSM routing', () => {
  it('routes way/4908046-style Lovell Telescope through Overpass, API filter, PMTiles, and parseOverpass as an area', () => {
    const query = overpassQuery(tile, 'full');
    expect(query).toContain('["tower:construction"="dish"]');
    expect(query).toContain('["man_made"="telescope"]["telescope:type"="radio"]');

    const ring = circle(38);
    const raw: OverpassJson = {
      elements: [
        ...ring.slice(0, -1).map(([lon, lat], i) => ({ type: 'node' as const, id: i + 1, lat, lon })),
        { type: 'way', id: 4908046, nodes: [...ring.slice(0, -1).map((_, i) => i + 1), 1], tags: LOVELL_TAGS },
      ],
    };
    for (const osm of [parseOverpass(raw), parseOverpass(filterOsmApi(raw, 'full'))]) {
      expect(osm.areas).toHaveLength(1);
      expect(osm.areas[0].tags).toMatchObject(LOVELL_TAGS);
      expect(osm.buildings).toHaveLength(0);
      expect(osm.points).toHaveLength(0);
    }

    const mvtRing = Array.from({ length: 16 }, (_, i) => {
      const a = (i * 2 * Math.PI) / 16;
      return [Math.round(2048 + Math.cos(a) * 16), Math.round(2048 + Math.sin(a) * 16)] as [number, number];
    });
    mvtRing.push(mvtRing[0]);
    const bytes = mvt(layer('areas', [{ type: 3, props: LOVELL_TAGS, parts: [mvtRing] }]));
    const pmOsm = parseOverpass(pmtilesToOverpass(bytes, tile, { aerodromes: [], runways: [] }));
    expect(pmOsm.areas).toHaveLength(1);
    expect(pmOsm.areas[0].tags['telescope:diameter']).toBe('76');
    expect(pmOsm.buildings).toHaveLength(0);
  });

  it('builds Lovell Telescope with unit normals, 76 m span, ~85 m height, sunk footing, and point deduplication', () => {
    const area: OsmArea = { rings: [circle(38)], tags: LOVELL_TAGS };
    const result = buildManMade(tile, data({ areas: [area] }), flat);
    expect(result.parts).toHaveLength(1);
    const [mesh, kind] = result.parts[0];
    expect(kind).toBe(STRUCTURE.MAN_MADE);
    expect(mesh.vertices.every(Number.isFinite)).toBe(true);
    expect(mesh.vertices.length).toBe(mesh.ramps.length * 6);

    let maxR = 0;
    for (let i = 0; i < mesh.vertices.length; i += 6) {
      const x = mesh.vertices[i];
      const z = mesh.vertices[i + 2];
      const nLen = Math.hypot(mesh.vertices[i + 3], mesh.vertices[i + 4], mesh.vertices[i + 5]);
      expect(nLen).toBeCloseTo(1, 4);
      maxR = Math.max(maxR, Math.hypot(x, z));
    }
    expect(maxR).toBeGreaterThan(36);
    expect(maxR).toBeLessThan(45);

    const ys = heights(mesh.vertices);
    expect(Math.max(...ys)).toBeCloseTo(20 + 76 * 1.12, 2);
    expect(Math.min(...ys)).toBeCloseTo(20 - 0.3, 4);

    const deduped = buildManMade(tile, data({ areas: [area], points: [{ at: at(0, 0), tags: LOVELL_TAGS }] }), flat);
    expect(deduped.parts[0][0].vertices).toEqual(mesh.vertices);
  });

  it('renders tower:construction=dish communication towers in buildManMade under STRUCTURE.TOWER instead of buildMasts', () => {
    const tags = { man_made: 'tower', 'tower:type': 'communication', 'tower:construction': 'dish', height: '32', diameter: '14' };
    const pt = { at: at(0, 0), tags };
    expect(buildMasts([pt], tile, flat).vertices).toHaveLength(0);

    const { parts } = buildManMade(tile, data({ points: [pt] }), flat);
    expect(parts).toHaveLength(1);
    expect(parts[0][1]).toBe(STRUCTURE.TOWER);
    expect(Math.max(...heights(parts[0][0].vertices))).toBeCloseTo(20 + 32, 3);
  });

  it('routes building=yes dish structures to areas instead of buildings', () => {
    const ring = [at(-8, -8), at(8, -8), at(8, 8), at(-8, 8), at(-8, -8)];
    const nodes = ring.slice(0, -1).map(([lon, lat], i) => ({ type: 'node' as const, id: i + 1, lat, lon }));
    const nodeIds = [...nodes.map((n) => n.id), 1];
    const parsed = parseOverpass({
      elements: [
        ...nodes,
        { type: 'way', id: 10, nodes: nodeIds, tags: { building: 'yes', 'tower:construction': 'dish' } },
        { type: 'way', id: 11, nodes: nodeIds, tags: { building: 'yes', man_made: 'telescope', 'telescope:type': 'radio' } },
      ],
    });
    expect(parsed.buildings).toHaveLength(0);
    expect(parsed.areas).toHaveLength(2);
  });

  it('orients the dish bore-sight according to the direction tag', () => {
    const east = buildManMade(tile, data({ points: [{ at: at(0, 0), tags: { ...LOVELL_TAGS, direction: '90' } }] }), flat).parts[0][0].vertices;
    const north = buildManMade(tile, data({ points: [{ at: at(0, 0), tags: { ...LOVELL_TAGS, direction: '0' } }] }), flat).parts[0][0].vertices;
    const xs = east.filter((_, i) => i % 6 === 0);
    const zs = north.filter((_, i) => i % 6 === 2);
    expect(Math.max(...xs) + Math.min(...xs)).toBeGreaterThan(15);
    expect(Math.max(...zs) + Math.min(...zs)).toBeLessThan(-15);
  });
});
