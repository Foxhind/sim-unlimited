import { describe, expect, it } from 'vitest';
import { BUILDING_TEXTURE, colour, isMaterial, rgbOf, SNOW_FLAG, WOOD_FLAG } from '../src/engine/palette';
import { enuToLatLon, tileBounds, tileCenter, type Tile } from '../src/world/geodesy';
import {
  standingOf,
  buildBuildingMesh,
  buildingHeights,
  buildingSeed,
  buildingTags,
  BOOTH_TAG,
  FACADE_ZONES,
  footprintHeight,
  GARAGES,
  garageDoors,
  ARCHED_TAG,
  archDirection,
  archDoorHeight,
  HANGAR,
  hangarDoorEdge,
  CARPORT_M,
  SHED,
  FARM,
  withDefaultTags,
  GREENHOUSE,
  lineInside,
  PARAPET,
  CHIMNEY,
  ROOFTOP,
  computeHeights,
  parseColor,
  parseLength,
  PLINTH_MAX_M,
  roofRamp,
  wallRamp,
  isCarPark,
  isLitBuilding,
  SMALL_WALL_M,
  WINDOW_ATTR_FLOATS,
} from '../src/world/building-mesher';
import { STYLE_AT_TAG, type OsmBuilding } from '../src/world/osm-types';
import { parseOverpass, shareStyleInParts, type OverpassJson } from '../src/world/overpass';
import { FOOTING_TAG } from '../src/world/temples';
import { roundProfile } from '../src/world/roof-shapes';
import { AC_SIZE, INSTANCE, TREE_STRIDE } from '../src/world/props-mesher';
import { FACADE, FACADE_PROFILE_M, FACADE_SEED_BITS, WINDOWS } from '../src/engine/palette';

const TILE: Tile = { z: 14, x: 8800, y: 5500 };

function rect(w = 0.0004, h = 0.0003): [number, number][] {
  const b = tileBounds(TILE);
  const cx = (b.west + b.east) / 2, cy = (b.south + b.north) / 2;
  return [[cx - w, cy - h], [cx + w, cy - h], [cx + w, cy + h], [cx - w, cy + h], [cx - w, cy - h]];
}

function rectM(w: number, h: number): [number, number][] {
  const center = tileCenter(TILE);
  return [[-w, -h], [w, -h], [w, h], [-w, h], [-w, -h]].map(([x, z]) => {
    const { lon, lat } = enuToLatLon(center, x, -z, 0);
    return [lon, lat];
  });
}

function build(buildings: OsmBuilding[], sample: (lon: number, lat: number) => number = () => 100) {
  return buildBuildingMesh({ tile: TILE, buildings, sampleHeight: sample });
}

/** the top of the outline (walls, parapet) at the footprint's east edge: rooftop structures stay off it */
function edgeTop(m: { vertices: Float32Array; vertexCount: number }): number {
  let maxX = -Infinity, top = -Infinity;
  for (let i = 0; i < m.vertexCount; i++) maxX = Math.max(maxX, m.vertices[i * 6]);
  for (let i = 0; i < m.vertexCount; i++) if (m.vertices[i * 6] > maxX - 0.01) top = Math.max(top, m.vertices[i * 6 + 1]);
  return top;
}

function ys(m: { vertices: Float32Array; vertexCount: number }): number[] {
  const out: number[] = [];
  for (let i = 0; i < m.vertexCount; i++) out.push(m.vertices[i * 6 + 1]);
  return out;
}

describe('baked window spill', () => {
  const strip = (z: number, building: string, halfWidth = 40): OsmBuilding => {
    const center = tileCenter(TILE);
    const ring = [[-halfWidth, z - 4], [halfWidth, z - 4], [halfWidth, z + 4], [-halfWidth, z + 4], [-halfWidth, z - 4]];
    return {
      rings: [ring.map(([x, zz]) => {
        const { lon, lat } = enuToLatLon(center, x, -zz, 0);
        return [lon, lat];
      })],
      tags: { building, height: '12', 'roof:shape': 'flat' },
    };
  };
  const receiver = strip(0, 'warehouse');
  const bake = (...nearbyBuildings: OsmBuilding[]) => buildBuildingMesh({
    tile: TILE, buildings: [receiver], nearbyBuildings, sampleHeight: () => 100, bakeWindowLight: true,
  });

  it('illuminates the middle of the facing wall using sources owned by other tiles', () => {
    const mesh = bake(strip(24, 'apartments', 10));
    expect(mesh.windowLight.length).toBe(mesh.vertexCount);
    let litMiddle = false;
    for (let i = 0; i < mesh.coreVertexCount; i++) {
      const [x, , , , , nz] = mesh.vertices.subarray(i * 6, i * 6 + 6);
      if (nz < -0.99) expect(mesh.windowLight[i]).toBe(0);
      if (nz > 0.99 && Math.abs(x) < 8 && (mesh.windowLight[i] & 0xffff) > 0) litMiddle = true;
    }
    expect(litMiddle).toBe(true);
    expect(mesh.windowLight.every((packed) => packed >>> 16 === 0)).toBe(true);
  });

  it('keeps the all-night channel separate and respects intervening unlit buildings', () => {
    const hospital = strip(28, 'hospital');
    const open = bake(hospital);
    expect(open.windowLight.some((packed) => packed >>> 16 > 0)).toBe(true);
    expect(open.windowLight.every((packed) => (packed & 0xffff) === 0)).toBe(true);
    expect(bake(hospital, strip(14, 'warehouse', 45)).windowLight.length).toBe(0);
    expect(bake(strip(80, 'hospital')).windowLight.length).toBe(0);
    expect(bake().windowLight.length).toBe(0);
  });
});

describe('covered roads through buildings', () => {
  const at = (x: number, z: number): [number, number] => {
    const { lon, lat } = enuToLatLon(tileCenter(TILE), x, -z, 0);
    return [lon, lat];
  };
  const building = { rings: [rectM(15, 8)], tags: { building: 'apartments', height: '12', 'roof:shape': 'flat' } };
  const mouths = [at(0, -8), at(0, 8)];

  it.each([['covered', 'yes'], ['tunnel', 'building_passage']])('opens both facades and lines the passage for %s=%s', (key, value) => {
    const coveredRoads = [{ points: [mouths[0], at(1, 0), mouths[1]], tags: { highway: 'service', 'maxheight:physical': '3.5', [key]: value } }];
    const mesh = buildBuildingMesh({ tile: TILE, buildings: [building], coveredRoads, sampleHeight: () => 100 });
    const triangles = [];
    for (let i = 0; i < mesh.coreVertexCount; i += 3) {
      const points = [0, 1, 2].map((j) => mesh.vertices.subarray((i + j) * 6, (i + j) * 6 + 6));
      triangles.push(points);
    }
    for (const z of [-8, 8]) {
      const facade = triangles.filter((tri) => tri.every((p) => Math.abs(p[2] - z) < 0.01));
      const spansMouth = (tri: Float32Array[]) => Math.min(...tri.map((p) => p[0])) < -1
        && Math.max(...tri.map((p) => p[0])) > 1;
      expect(facade.some((tri) => spansMouth(tri) && Math.min(...tri.map((p) => p[1])) < 103.49)).toBe(false);
      expect(facade.some((tri) => spansMouth(tri) && Math.min(...tri.map((p) => p[1])) >= 103.49)).toBe(true);
    }
    const ceiling = triangles.filter((tri) => tri.every((p) => p[4] < -0.99));
    expect(ceiling.length).toBeGreaterThan(0);
    expect(ceiling.every((tri) => tri.every((p) => Math.abs(p[1] - 103.5) < 0.01))).toBe(true);
    expect(edgeTop(mesh)).toBeCloseTo(edgeTop(build([building])), 4);
  });

  it('recovers legacy tunnel=yes only when both mouths are on one building and the road is at grade', () => {
    const elements: OverpassJson['elements'] = [];
    let nextId = 1;
    const way = (points: [number, number][], tags: Record<string, string>) => {
      const nodes = points.map(([lon, lat]) => {
        const id = nextId++;
        elements.push({ type: 'node', id, lon, lat });
        return id;
      });
      if (points[0] === points[points.length - 1]) nodes[nodes.length - 1] = nodes[0];
      elements.push({ type: 'way', id: nextId++, nodes, tags });
    };
    const ring = building.rings[0];
    way([...ring.slice(0, -1), ring[0]], building.tags);
    way([at(0, -8.1), at(0, 8.1)], { highway: 'service', tunnel: 'yes' });
    way(mouths, { highway: 'service', tunnel: 'yes', layer: '-1' });
    way([at(2, -8), at(2, 11)], { highway: 'service', tunnel: 'yes' });
    expect(parseOverpass({ elements }).lines.map(({ tags }) => tags.tunnel)).toEqual(['building_passage', 'yes', 'yes']);
  });
});

describe('warehouses', () => {
  const at = (x: number, z: number): [number, number] => {
    const { lon, lat } = enuToLatLon(tileCenter(TILE), x, -z, 0);
    return [lon, lat];
  };
  const building = { rings: [rectM(21, 8)], tags: { building: 'warehouse' } };
  const shutters = (m: ReturnType<typeof build>) => Array.from(m.textures.entries())
    .filter(([, texture]) => texture === BUILDING_TEXTURE.SHUTTER)
    .map(([i]) => m.vertices.subarray(i * 6, i * 6 + 3));

  it('uses a low gable and road-facing loading bays for an untagged warehouse', () => {
    const industrial = { ...building, tags: { building: 'industrial', industrial: 'warehouse' } };
    const m = buildBuildingMesh({ tile: TILE, buildings: [industrial], roads: [[at(-25, 14), at(25, 14)]], sampleHeight: () => 100 });
    expect(buildingHeights(industrial)).toMatchObject({ wall: 6 + FACADE_ZONES.PITCHED_TECH_FLOOR_M });
    expect(buildingHeights(industrial).roof).toBeCloseTo(1.41, 2);
    expect(isLitBuilding(industrial.tags)).toBe(false);
    expect(m.textures).toContain(BUILDING_TEXTURE.ROOF_METAL);
    const doors = shutters(m);
    expect(doors).toHaveLength(30);
    expect(doors.every(([, , z]) => Math.abs(z - 8.09) < 0.01)).toBe(true);
  });

  it('places a tagged loading dock at its location and preserves mapped roof dimensions', () => {
    const b = { ...building, tags: { ...building.tags, height: '9', 'roof:shape': 'flat' } };
    const dock = { at: at(-9, -8), tags: { amenity: 'loading_dock', 'door:width': '4', 'door:height': '4.2' } };
    const m = buildBuildingMesh({ tile: TILE, buildings: [b], points: [dock], sampleHeight: () => 100 });
    expect(buildingHeights(b)).toEqual({ min: 0, wall: 9, roof: 0 });
    const doors = shutters(m);
    expect(doors).toHaveLength(6);
    expect(Math.min(...doors.map(([x]) => x))).toBeCloseTo(-11, 3);
    expect(Math.max(...doors.map(([x]) => x))).toBeCloseTo(-7, 3);
    expect(Math.max(...doors.map(([, y]) => y))).toBeCloseTo(104.2, 3);
    expect(doors.every(([, , z]) => Math.abs(z + 8.09) < 0.01)).toBe(true);
  });
});

it('keeps facade and roof textures aligned across packed building batches', () => {
  const house = { rings: [rect()], tags: { building: 'apartments', 'building:levels': '5', 'building:material': 'cement_block', 'roof:material': 'tar_paper' } };
  const one = build([house]);
  const count = Math.ceil(9000 / one.coreVertexCount);
  const town = build(Array<OsmBuilding>(count).fill(house));
  expect(town.coreVertexCount).toBe(one.coreVertexCount * count);
  expect(town.vertexCount).toBe(one.vertexCount * count);
  const start = town.coreVertexCount - one.coreVertexCount;
  expect(town.textures.slice(start, town.coreVertexCount)).toEqual(one.textures.slice(0, one.coreVertexCount));
  expect(town.vertices.slice(start * 6, town.coreVertexCount * 6)).toEqual(one.vertices.slice(0, one.coreVertexCount * 6));
  expect(town.footprints[(count - 1) * 3]).toBe(start);
});

describe('roof eaves', () => {
  function roofVertices(m: ReturnType<typeof build>, first: number, end: number, texture: number = BUILDING_TEXTURE.ROOF_TILE) {
    return Array.from({ length: end - first }, (_, i) => first + i)
      .filter((i) => m.textures[i] === texture)
      .map((i) => m.vertices.subarray(i * 6, (i + 1) * 6));
  }

  it.each([[20, 0.8], [30, 0.5], [50, 0.5]])('at %s° projects %s m beyond the walls in the close mesh', (angle, width) => {
    const m = build([{
      rings: [rectM(8, 5)],
      tags: { building: 'house', height: '12', 'roof:shape': 'gabled', 'roof:angle': String(angle), 'roof:material': 'roof_tiles' },
    }]);
    const core = roofVertices(m, 0, m.coreVertexCount);
    const details = roofVertices(m, m.coreVertexCount, m.vertexCount);
    const top = details.filter(([, , , , ny]) => ny > 0);
    const maxX = (verts: Float32Array[]) => Math.max(...verts.map(([x]) => x));
    const maxZ = (verts: Float32Array[]) => Math.max(...verts.map(([, , z]) => z));
    expect(maxX(core)).toBeCloseTo(8, 3);
    expect(maxZ(core)).toBeCloseTo(5, 3);
    expect(maxX(top) - maxX(core)).toBeCloseTo(width, 3);
    expect(maxZ(top) - maxZ(core)).toBeCloseTo(width, 3);
    const eavesY = Math.min(...core.map(([, y]) => y));
    expect(eavesY - Math.min(...top.map(([, y]) => y))).toBeCloseTo(width * Math.tan(angle * Math.PI / 180), 3);
    expect(details.some(([, , , , ny]) => ny < 0)).toBe(true);
    expect(details.some(([, , , , ny]) => ny === 0)).toBe(true);
  });

  it('sets the wall shade to follow the sloped gable edge', () => {
    const m = build([{
      rings: [rectM(8, 5)],
      tags: { building: 'house', height: '12', 'roof:shape': 'gabled', 'roof:height': '3', 'roof:material': 'roof_tiles' },
    }]);
    expect(m.eaveShade).toHaveLength(m.vertexCount);
    const shadedTops: number[] = [];
    for (let i = 0; i < m.vertexCount; i += 6) {
      const values = m.eaveShade.subarray(i, i + 6);
      if (!values.some((v) => v > 0)) continue;
      expect(m.vertices[i * 6 + 4]).toBe(0);
      expect(m.textures[i]).not.toBe(BUILDING_TEXTURE.ROOF_TILE);
      expect(values[0]).toBeLessThan(0);
      expect(values[1]).toBeLessThan(0);
      expect(values[2]).toBeCloseTo(values[5]);
      const wallHeight = m.vertices[(i + 5) * 6 + 1] - m.vertices[i * 6 + 1];
      expect(wallHeight / (values[5] - values[0])).toBeCloseTo(0.35, 4);
      shadedTops.push(m.vertices[(i + 5) * 6 + 1]);
    }
    expect(Math.min(...shadedTops)).toBeCloseTo(109, 3);
    expect(Math.max(...shadedTops)).toBeCloseTo(112, 3);
    expect(m.eaveShade.subarray(m.coreVertexCount).every((v) => v === 0)).toBe(true);
  });

  it.each(['yes', 'kiosk'])('omits eaves on a pitched booth tagged building=%s', (building) => {
    const booth = {
      rings: [rectM(2, 1.5)],
      tags: { building, 'roof:shape': 'gabled', 'roof:height': '1', 'roof:material': 'roof_tiles' },
    };
    expect(buildingTags(booth)[BOOTH_TAG]).toBe('yes');
    expect(buildingHeights(booth).wall).toBeCloseTo(building === 'kiosk' ? SMALL_WALL_M.kiosk : 3);
    const m = build([booth]);
    expect(m.eaveShade).toHaveLength(0);
    expect(roofVertices(m, 0, m.coreVertexCount).some(([, , , , ny]) => ny > 0)).toBe(true);
    expect(roofVertices(m, m.coreVertexCount, m.vertexCount)).toHaveLength(0);
  });

  it('omits the technical floor when a narrow recess prevents the eaves from fitting', () => {
    const center = tileCenter(TILE);
    const ring: OsmBuilding['rings'][number] = [[-8, -6], [8, -6], [8, 6], [0.4, 6], [0.4, 0], [-0.4, 0], [-0.4, 6], [-8, 6]]
      .map(([x, z]) => {
        const { lon, lat } = enuToLatLon(center, x, -z, 0);
        return [lon, lat];
      });
    const b = {
      rings: [ring],
      tags: { building: 'house', 'building:levels': '2', 'roof:shape': 'hipped', 'roof:height': '2', 'roof:material': 'roof_tiles' },
    };
    expect(buildingHeights(b).wall).toBeCloseTo(7);
    const m = build([b]);
    expect(m.eaveShade).toHaveLength(0);
    expect(Math.max(...ys({ ...m, vertexCount: m.coreVertexCount }))).toBeCloseTo(109);
    expect(roofVertices(m, m.coreVertexCount, m.vertexCount)).toHaveLength(0);
  });

  it('extends a hipped roof into a courtyard with room for the eaves', () => {
    const m = build([{
      rings: [rectM(16, 12), rectM(5, 4)],
      tags: { building: 'house', height: '10', 'roof:shape': 'hipped', 'roof:angle': '20', 'roof:material': 'roof_tiles' },
    }]);
    const nearRoof = roofVertices(m, m.coreVertexCount, m.vertexCount);
    const courtyard = nearRoof.filter(([x, , z, , ny]) => ny > 0 && Math.abs(x) <= 5.001 && Math.abs(z) <= 4.001);
    expect(Math.min(...courtyard.map(([, , z]) => Math.abs(z)))).toBeCloseTo(3.2, 3);
    expect(Math.min(...courtyard.map(([x]) => Math.abs(x)))).toBeCloseTo(4.2, 3);
    const caps = roofVertices(m, m.coreVertexCount, m.vertexCount, BUILDING_TEXTURE.ROOF_CAP);
    expect(caps.some(([x, , z]) => Math.abs(x) < 4.7 && Math.abs(z) < 3.7)).toBe(true);
  });

  it('covers the full tiled ridge through the overhang and keeps it in the close mesh', () => {
    const m = build([{
      rings: [rectM(8, 5)],
      tags: { building: 'house', height: '12', 'roof:shape': 'gabled', 'roof:height': '3', 'roof:material': 'roof_tiles' },
    }]);
    expect(roofVertices(m, 0, m.coreVertexCount, BUILDING_TEXTURE.ROOF_CAP)).toHaveLength(0);
    const caps = roofVertices(m, m.coreVertexCount, m.vertexCount, BUILDING_TEXTURE.ROOF_CAP);
    expect(Math.min(...caps.map(([x]) => x))).toBeCloseTo(-8.5, 3);
    expect(Math.max(...caps.map(([x]) => x))).toBeCloseTo(8.5, 3);
    expect(Math.max(...caps.map(([, , z]) => Math.abs(z)))).toBeCloseTo(0.18, 3);
    expect(Math.max(...caps.map(([, y]) => y))).toBeGreaterThan(112);
    const phases = Array.from(m.textures, (id, i) => id === BUILDING_TEXTURE.ROOF_CAP ? m.windows[i * WINDOW_ATTR_FLOATS] : 0);
    expect(Math.max(...phases)).toBeCloseTo(47, 3);
  });

  it('lays tiled rows on a mansard’s slope breaks as well as its ridge', () => {
    const m = build([{
      rings: [rectM(12, 5)],
      tags: { building: 'house', height: '12', 'roof:shape': 'mansard', 'roof:height': '4', 'roof:material': 'tiles' },
    }]);
    const caps = roofVertices(m, m.coreVertexCount, m.vertexCount, BUILDING_TEXTURE.ROOF_CAP);
    for (const side of [-1, 1]) {
      expect(caps.some(([, y, z]) => Math.abs(z - side * 3.75) < 0.01 && y > 110.4)).toBe(true);
    }
    expect(caps.some(([, y, z]) => Math.abs(z) < 0.01 && y > 112)).toBe(true);
  });

  it.each([['skillion', 'roof_tiles'], ['hipped', 'metal']])('omits cap rows for a %s roof in %s', (shape, material) => {
    const m = build([{
      rings: [rectM(8, 5)],
      tags: { building: 'house', height: '12', 'roof:shape': shape, 'roof:height': '3', 'roof:material': material },
    }]);
    expect(m.textures).not.toContain(BUILDING_TEXTURE.ROOF_CAP);
  });

  it('keeps a nearly flat tiled roof free of cap rows, including at its eaves', () => {
    const m = build([{
      rings: [rectM(8, 5)],
      tags: { building: 'house', height: '12', 'roof:shape': 'gabled', 'roof:angle': '4', 'roof:material': 'roof_tiles' },
    }]);
    expect(m.textures).toContain(BUILDING_TEXTURE.ROOF_TILE);
    expect(m.textures).not.toContain(BUILDING_TEXTURE.ROOF_CAP);
  });
});

describe('default height and roof', () => {
  it('height without height/levels is the mean bbox side, at least 2.5 m', () => {
    expect(footprintHeight([[0, 0], [10, 0], [10, 6], [0, 6]])).toBe(8);
    expect(footprintHeight([[0, 0], [2, 0], [2, 1], [0, 1]])).toBe(2.5);
    // bbox of a rotated square in the local axes, not its sides
    expect(footprintHeight([[5, 0], [10, 5], [5, 10], [0, 5]])).toBe(10);
  });

  it('building=residential without height/levels: footprint facade, roof on top', () => {
    const big: OsmBuilding = { rings: [rect()], tags: { building: 'residential' } }; // ~50 m mean side
    const t = buildingTags(big);
    const h = buildingHeights(big);
    expect(t.height).toBeUndefined();
    expect(t['roof:shape']).toBeUndefined(); // not low-rise
    expect(h.roof).toBe(0);
    expect(h.wall).toBeCloseTo(Number(t['sim:footprint_wall']), 6);
    const small: OsmBuilding = { rings: [rect(0.00005, 0.00004)], tags: { building: 'residential' } };
    const ts = buildingTags(small);
    const hs = buildingHeights(small);
    expect(ts['roof:shape']).toBe('hipped');
    expect(hs.roof).toBeGreaterThan(0);
    expect(hs.wall).toBeCloseTo(Number(ts['sim:footprint_wall']) + FACADE_ZONES.PITCHED_TECH_FLOOR_M, 6);
    expect(hs.wall).toBeGreaterThanOrEqual(2.5);
  });

  it('other types without height/levels: 2 floors (plus the plinth and the technical floor), whatever the footprint', () => {
    // flat roofs: 1 m plinth + 2 × 3 m + 1.5 m technical floor + 0.5 m parapet; a service building has no facade zones
    for (const [building, wall] of [['yes', 9], ['house', 9], ['industrial', 9], ['service', 6]] as const) {
      const b: OsmBuilding = { rings: [rect()], tags: { building } };
      expect(buildingTags(b)['sim:footprint_wall']).toBeUndefined();
      expect(buildingHeights(b).wall).toBe(wall);
    }
    // a garage is one storey (GARAGES), a shed low (SHED)
    expect(buildingHeights({ rings: [rect()], tags: { building: 'shed' } }).wall).toBeCloseTo(SHED.WALL_M);
    expect(buildingHeights({ rings: [rect()], tags: { building: 'garage' } }).wall).toBeCloseTo(GARAGES.WALL_M);
    // A low-rise default hipped roof has a technical floor above the occupied floors.
    const yes: OsmBuilding = { rings: [rect(0.00005, 0.00004)], tags: { building: 'yes' } };
    expect(buildingTags(yes)['roof:shape']).toBe('hipped');
    expect(buildingHeights(yes).wall).toBe(7 + FACADE_ZONES.PITCHED_TECH_FLOOR_M);
    expect(buildingHeights(yes).roof).toBeGreaterThan(0);
  });

  it('a small yes/residential without height/levels is a one-storey outbuilding under a flat roof', () => {
    const shed = rect(0.00004, 0.00003); // ~ 40 m², over a booth (BOOTH_MAX_AREA_M2), under OUTBUILDING
    for (const building of ['yes', 'residential']) {
      const b: OsmBuilding = { rings: [shed], tags: { building } };
      expect(buildingTags(b)['roof:shape']).toBe('flat');
      expect(buildingTags(b)[BOOTH_TAG]).toBeUndefined();
      expect(buildingHeights(b)).toMatchObject({ min: 0, wall: 3, roof: 0 });
    }
    // OSM levels, height or roof shape win; other types and the ~ 80 m² house keep their defaults
    expect(buildingHeights({ rings: [shed], tags: { building: 'yes', 'building:levels': '2' } }).wall).toBeCloseTo(7 + FACADE_ZONES.PITCHED_TECH_FLOOR_M, 6);
    expect(buildingTags({ rings: [shed], tags: { building: 'yes', 'roof:shape': 'gabled' } })['roof:shape']).toBe('gabled');
    // a house that small is still two floors over its plinth, under a pitched roof (HOUSE_ROOFS)
    expect(buildingHeights({ rings: [shed], tags: { building: 'house' } }).wall).toBeCloseTo(7 + FACADE_ZONES.PITCHED_TECH_FLOOR_M, 6);
    expect(buildingTags({ rings: [shed], tags: { building: 'house' } })['roof:shape']).toBe('hipped');
    expect(buildingTags({ rings: [rect(0.00005, 0.00004)], tags: { building: 'yes' } })['roof:shape']).toBe('hipped');
  });

  it('default hipped only for low-rise yes/residential (and houses); OSM tags, other types and parts stay as they are', () => {
    const ring = rect(0.00005, 0.00004);
    const roof = (tags: Record<string, string>) => buildingTags({ rings: [ring], tags })['roof:shape'];
    expect(buildingTags({ rings: [ring], tags: { building: 'yes', 'building:levels': '2' } })).toEqual({ building: 'yes', 'building:levels': '2', 'roof:shape': 'hipped' });
    expect(roof({ building: 'residential', 'building:levels': '3' })).toBe('hipped');
    expect(roof({ building: 'yes', 'building:levels': '5' })).toBeUndefined();
    expect(roof({ building: 'yes', height: '20' })).toBeUndefined();
    expect(roof({ building: 'yes', height: '7', 'roof:shape': 'flat' })).toBe('flat');
    for (const building of ['apartments', 'industrial', 'school', 'garage']) {
      expect(roof({ building, 'building:levels': '2' })).toBeUndefined();
    }
    for (const building of ['house', 'detached']) expect(roof({ building, 'building:levels': '2' })).toBe('hipped');
    expect(roof({ 'building:part': 'yes', building: 'yes', height: '7' })).toBeUndefined();
    // a large footprint (~ 63 × 67 m) keeps the flat default; the small one above (~ 6 × 9 m) is hipped
    expect(buildingTags({ rings: [rect()], tags: { building: 'yes' } })['roof:shape']).toBeUndefined();
    expect(buildingTags({ rings: [rect()], tags: { building: 'residential', 'building:levels': '2' } })['roof:shape']).toBeUndefined();
    expect(buildingHeights({ rings: [rect()], tags: { building: 'yes' } }).roof).toBe(0);
  });
});

describe('parapet', () => {
  const upAt = (m: ReturnType<typeof build>, y: number) => {
    const out: number[] = [];
    for (let i = 0; i < m.vertexCount; i++) {
      if (Math.abs(m.vertices[i * 6 + 1] - y) < 1e-3 && m.vertices[i * 6 + 4] > 0.99) out.push(m.vertices[i * 6]);
    }
    return out;
  };

  it('a flat roof sits 50 cm under the wall top behind a parapet 20 cm wide; the top stays at height', () => {
    const m = build([{ rings: [rect()], tags: { building: 'industrial', height: '10' } }]);
    expect(edgeTop(m)).toBeCloseTo(110, 4);
    const maxX = Math.max(...Array.from({ length: m.vertexCount }, (_, i) => m.vertices[i * 6]));
    // parapet top: from the wall face to 20 cm inside; the roof surface ends 20 cm inside, 50 cm lower
    expect(Math.min(...upAt(m, 110).filter((x) => x > maxX - 1))).toBeCloseTo(maxX - PARAPET.WIDTH_M, 3);
    expect(Math.max(...upAt(m, 110 - PARAPET.HEIGHT_M))).toBeCloseTo(maxX - PARAPET.WIDTH_M, 3);
    expect(m.windows.length / 5).toBe(m.vertexCount);
  });

  it('one storey (a shed, a garage, an outbuilding) has its flat roof on the walls, no parapet; a one-level shop keeps it', () => {
    const small = rect(0.00006, 0.00005);
    const cases: Record<string, string>[] = [{ building: 'shed' }, { building: 'garages' }, { building: 'garage' }, { building: 'yes' }, { building: 'industrial', height: '3' }];
    for (const tags of cases) {
      const m = build([{ rings: [tags.building === 'yes' ? rect(0.00004, 0.00003) : small], tags }]);
      // the top of the whole mesh (a garage's doors stand out of its east wall: not edgeTop)
      const top = Math.max(...ys(m));
      // the roof is the top: nothing up there sits PARAPET.HEIGHT_M under it
      expect(upAt(m, top - PARAPET.HEIGHT_M)).toHaveLength(0);
      expect(upAt(m, top).length).toBeGreaterThan(0);
    }
    const shop = build([{ rings: [small], tags: { building: 'retail', 'building:levels': '1' } }]);
    expect(upAt(shop, Math.max(...ys(shop)) - PARAPET.HEIGHT_M).length).toBeGreaterThan(0);
  });

  it('a chimney is open: a 50 cm rim, a soot-black shaft, its floor sunk 80% of the wall', () => {
    // OSM way 53521351: a 250 m power station chimney mapped as building=industrial
    const m = build([{ rings: [rect()], tags: { building: 'industrial', man_made: 'chimney', height: '250' } }]);
    expect(edgeTop(m)).toBeCloseTo(350, 3);
    const maxX = Math.max(...Array.from({ length: m.vertexCount }, (_, i) => m.vertices[i * 6]));
    const floorY = 350 - CHIMNEY.DEPTH * 250;
    expect(Math.max(...upAt(m, floorY))).toBeCloseTo(maxX - CHIMNEY.WALL_M, 3);
    expect(Math.min(...upAt(m, 350).filter((x) => x > maxX - 2))).toBeCloseTo(maxX - CHIMNEY.WALL_M, 3);
    // the floor and the shaft's inner faces are soot, the rim keeps the wall's colour
    const soot = colour(...CHIMNEY.SOOT);
    let sootFaces = 0;
    for (let i = 0; i < m.vertexCount; i++) {
      const y = m.vertices[i * 6 + 1];
      if (Math.abs(y - floorY) < 1e-3 && m.vertices[i * 6 + 4] > 0.99) expect(m.ramps[i] & 0xffffff).toBe(soot);
      if (Math.abs(y - 350) < 1e-3 && m.vertices[i * 6 + 4] > 0.99) expect(m.ramps[i] & 0xffffff).not.toBe(soot);
      if (Math.abs(m.vertices[i * 6 + 4]) < 0.01 && y > floorY - 1e-3 && (m.ramps[i] & 0xffffff) === soot) sootFaces++;
    }
    expect(sootFaces).toBeGreaterThan(0);
    // nothing on the roof: no up-facing surface between the floor and the rim
    for (let i = 0; i < m.vertexCount; i++) {
      const y = m.vertices[i * 6 + 1];
      if (m.vertices[i * 6 + 4] > 0.99) expect(Math.abs(y - floorY) < 1e-3 || Math.abs(y - 350) < 1e-3).toBe(true);
    }
  });

  it('no parapet on a canopy, a pitched roof or a too low building', () => {
    expect(upAt(build([{ rings: [rect()], tags: { building: 'roof', height: '4' } }]), 103.5)).toHaveLength(0);
    expect(upAt(build([{ rings: [rect()], tags: { building: 'shed', height: '2' } }]), 101.5)).toHaveLength(0);
    expect(upAt(build([{ rings: [rect()], tags: { building: 'shed', height: '2' } }]), 102).length).toBeGreaterThan(0);
  });

  it('a courtyard gets a parapet on its edge too', () => {
    const hole = rect(0.0001, 0.0001).reverse();
    const m = build([{ rings: [rect(), hole], tags: { building: 'apartments', height: '10' } }]);
    const flat = build([{ rings: [rect()], tags: { building: 'apartments', height: '10' } }]);
    expect(m.vertexCount).toBeGreaterThan(flat.vertexCount);
    expect(edgeTop(m)).toBeCloseTo(110, 4);
  });
});

describe('rooftop structures and air conditioners', () => {
  const tops = (m: ReturnType<typeof build>, roofY: number) => {
    // distinct heights of up-facing faces above the roof surface, below the parapet top excluded
    const s = new Set<number>();
    for (let i = 0; i < m.vertexCount; i++) {
      const y = m.vertices[i * 6 + 1];
      if (m.vertices[i * 6 + 4] > 0.99 && y > roofY + 0.6) s.add(Math.round((y - roofY) * 10) / 10);
    }
    return s;
  };

  it('a large flat roof carries grey structures of the four kinds; a small one none', () => {
    const big = build([{ rings: [rect()], tags: { building: 'industrial', height: '10' } }]);
    const heights = tops(big, 109.5);
    expect(heights.size).toBeGreaterThan(0);
    for (const h of heights) expect(ROOFTOP.UNITS.map((u) => u[2])).toContain(h);
    for (const [, , , [r, g, b]] of ROOFTOP.UNITS) expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(6);
    const small = build([{ rings: [rect(0.0001, 0.00008)], tags: { building: 'industrial', height: '10' } }]); // ~ 13 × 18 m
    expect(tops(small, 109.5).size).toBe(0);
    // deterministic
    expect(build([{ rings: [rect()], tags: { building: 'industrial', height: '10' } }]).vertices).toEqual(big.vertices);
  });

  it('structures stand inside the parapet', () => {
    const m = build([{ rings: [rect()], tags: { building: 'industrial', height: '10' } }]);
    let minX = Infinity, maxX = -Infinity;
    for (let i = 0; i < m.vertexCount; i++) { minX = Math.min(minX, m.vertices[i * 6]); maxX = Math.max(maxX, m.vertices[i * 6]); }
    for (let i = 0; i < m.vertexCount; i++) {
      if (m.vertices[i * 6 + 1] > 110.01) {
        expect(m.vertices[i * 6]).toBeGreaterThan(minX + PARAPET.WIDTH_M + ROOFTOP.MARGIN_M - 0.01);
        expect(m.vertices[i * 6]).toBeLessThan(maxX - PARAPET.WIDTH_M - ROOFTOP.MARGIN_M + 0.01);
      }
    }
  });

  it('air conditioners: instances on the walls of homes, turned to face out; none on industry', () => {
    const tall = { building: 'apartments', 'building:levels': '9' };
    const m = build([{ rings: [rect()], tags: tall }]);
    const n = m.acs.length / TREE_STRIDE;
    expect(n).toBeGreaterThan(0);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < m.vertexCount; i++) {
      minX = Math.min(minX, m.vertices[i * 6]); maxX = Math.max(maxX, m.vertices[i * 6]);
      minZ = Math.min(minZ, m.vertices[i * 6 + 2]); maxZ = Math.max(maxZ, m.vertices[i * 6 + 2]);
    }
    for (let i = 0; i < n; i++) {
      const [x, y, z, scale, , type, , yaw] = m.acs.subarray(i * TREE_STRIDE, (i + 1) * TREE_STRIDE);
      expect(type).toBe(INSTANCE.AC);
      expect(scale).toBe(1);
      // under a pane of the window grid (1 m plinth, 9 floors of 3 m), never on the ground floor
      const fh = 3, inFloor = (y - 101) - Math.floor((y - 101) / fh) * fh;
      expect(y).toBeGreaterThanOrEqual(101 + fh);
      expect(inFloor + AC_SIZE.HEIGHT).toBeLessThanOrEqual(0.55 * fh - Math.min(0.75, 0.27 * fh) + 1e-3);
      expect(y + AC_SIZE.HEIGHT).toBeLessThan(128);
      // on the outline, facing away from the building
      const onEast = Math.abs(x - maxX) < 0.01, onWest = Math.abs(x - minX) < 0.01;
      const onSouth = Math.abs(z - maxZ) < 0.01, onNorth = Math.abs(z - minZ) < 0.01;
      expect(onEast || onWest || onSouth || onNorth).toBe(true);
      const [dx, dz] = [Math.cos(yaw), Math.sin(yaw)];
      if (onEast) expect(dx).toBeCloseTo(1, 3);
      if (onWest) expect(dx).toBeCloseTo(-1, 3);
      if (onSouth) expect(dz).toBeCloseTo(1, 3);
      if (onNorth) expect(dz).toBeCloseTo(-1, 3);
      // at a slot centre along its edge
      const [lo, hi, at] = onEast || onWest ? [minZ, maxZ, z] : [minX, maxX, x];
      const len = hi - lo, slots = Math.max(1, Math.floor(len / WINDOWS.SPACING_M));
      const k = ((at - lo) / len) * slots - 0.5;
      expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-3);
    }
    expect(build([{ rings: [rect()], tags: tall }]).acs).toEqual(m.acs);
    expect(build([{ rings: [rect()], tags: { building: 'industrial', 'building:levels': '9' } }]).acs.length).toBe(0);
  });
});

describe('facade zones', () => {
  const facade = (m: ReturnType<typeof build>) =>
    Array.from({ length: m.vertexCount }, (_, i) => ({ y: m.vertices[i * 6 + 1], a: Array.from(m.windows.subarray(i * 5, i * 5 + 5)) }))
      .filter((p) => p.a[3] > 0);

  it('windows run from the top of a 1 m plinth to under a 1.5 m technical floor on a flat roof', () => {
    const m = build([{ rings: [rect()], tags: { building: 'apartments', 'building:levels': '5' } }]);
    const f = facade(m);
    expect(f.length).toBeGreaterThan(0);
    for (const { y, a: [, v, , winH] } of f) {
      expect(winH).toBeCloseTo(15, 4);
      // v counts from the plinth top (ground 100 + 1 m)
      expect(y - v).toBeCloseTo(100 + FACADE_ZONES.PLINTH_M, 3);
    }
    // the parapet stands above the technical floor
    expect(edgeTop(m)).toBeCloseTo(100 + FACADE_ZONES.PLINTH_M + 15 + FACADE_ZONES.TECH_FLOOR_M + PARAPET.HEIGHT_M, 3);
  });

  it('keeps all 13 window rows and a 1.5 m technical floor below the roof surface of an exposed part', () => {
    const [part] = shareStyleInParts([{ rings: [rect()], tags: { 'building:part': 'yes', 'building:levels': '13' } }]);
    for (const height of [undefined, '42.5']) {
      const tags = height ? { ...part.tags, height } : part.tags;
      const wallTop = 100 + (height ? Number(height) : 42);
      const mesh = build([{ ...part, tags }]);
      const walls = facade(mesh);
      expect(walls.length).toBeGreaterThan(0);
      for (const { a: [, , , winH] } of walls) {
        expect(Math.floor(winH / WINDOWS.FLOOR_M)).toBe(13);
        expect(wallTop - PARAPET.HEIGHT_M - (101 + winH)).toBe(1.5);
      }
      // The actual roof cap is in the core mesh, below the parapet and above the last occupied ceiling.
      const roofY = wallTop - PARAPET.HEIGHT_M;
      const hasRoof = Array.from({ length: mesh.coreVertexCount }, (_, i) => i)
        .some(i => mesh.vertices[i * 6 + 4] > 0.99 && Math.abs(mesh.vertices[i * 6 + 1] - roofY) < 0.001);
      expect(hasRoof).toBe(true);
      expect(edgeTop(mesh)).toBeCloseTo(wallTop, 3);
    }
  });

  it('adds the roof band to the exposed wing and crown, keeping the storeys below the crown flush', () => {
    const ring = rectM(8, 6);
    const wing = ring.map(([x, y]): [number, number] => [x + ring[1][0] - ring[0][0], y]);
    const part = (ring: OsmBuilding['rings'][number], levels: string, min = '0') => ({
      rings: [ring], tags: { 'building:part': 'yes', 'building:levels': levels, 'building:min_level': min },
    });
    const [ground, crown, next] = shareStyleInParts([part(ring, '2'), part(rectM(6, 4), '4', '2'), part(wing, '2')]);
    expect(buildingHeights(ground).wall).toBe(7);
    expect(buildingHeights(crown)).toEqual({ min: 7, wall: 8, roof: 0 });
    expect(buildingHeights(next).wall).toBe(9);
  });

  it.each([
    [{ 'building:levels': '3' }, { 'building:min_level': '3' }, 10],
    [{ height: '9' }, { 'building:min_level': '3' }, 9],
  ] as const)('meshes a retained raised body flush with its base and rooftop part (%j)', (lower, raised, join) => {
    const elements: OverpassJson['elements'] = [];
    const way = (id: number, ring: [number, number][], tags: Record<string, string>) => {
      const nodes = ring.slice(0, -1).map(([lon, lat], i) => {
        const node = 10 * id + i;
        elements.push({ type: 'node', id: node, lon, lat });
        return node;
      });
      elements.push({ type: 'way', id, nodes: [...nodes, nodes[0]], tags });
    };
    way(1, rectM(15, 10), { building: 'apartments', ...raised, 'building:levels': '14' });
    way(2, rectM(6, 10), { 'building:part': 'basement', ...lower });
    way(3, rectM(3, 2), { 'building:part': 'yes', 'building:min_level': '14', 'building:levels': '15' });
    way(4, rectM(1.2, 4).map(([lon, lat]) => [lon + 0.00012, lat]), { 'building:part': 'pillar', 'building:levels': '3' });
    const { buildings } = parseOverpass({ elements });
    const [body, base, rooftop, pillar] = buildings;
    expect(body.tags.building).toBe('apartments');
    expect(buildingHeights(base)).toEqual({ min: 0, wall: join, roof: 0 });
    expect(buildingHeights(pillar)).toEqual({ min: 0, wall: join, roof: 0 });
    expect(buildingHeights(body)).toEqual({ min: join, wall: 43 - join, roof: 0 });
    expect(buildingHeights(rooftop).min).toBe(43);
    const faces = (b: OsmBuilding, normalY: number) => {
      const mesh = build([b]);
      return ys(mesh).filter((_, i) => Math.abs(mesh.vertices[i * 6 + 4] - normalY) < 0.01);
    };
    expect(new Set(faces(base, 1))).toEqual(new Set([100 + join]));
    expect(new Set(faces(body, -1))).toEqual(new Set([100 + join]));
    expect(new Set(faces(body, 1))).toEqual(new Set([143]));
    expect(new Set(faces(rooftop, -1))).toEqual(new Set([143]));
  });

  it('raises a pitched roof with eaves by a technical floor above the window band', () => {
    const b = { rings: [rectM(8, 5)], tags: { building: 'house', 'building:levels': '2', 'roof:shape': 'gabled', 'roof:height': '2' } };
    const m = build([b]);
    const walls = facade(m);
    expect(walls.length).toBeGreaterThan(0);
    for (const { y, a: [, v, , winH] } of walls) {
      expect(winH).toBeCloseTo(6, 4);
      expect(y - v).toBeCloseTo(101, 3);
    }
    expect(buildingHeights(b)).toEqual({ min: 0, wall: 7.5, roof: 2 });
    expect(Math.max(...ys(m))).toBeCloseTo(109.5, 3);
  });

  it('a booth has no windows and no facade zones', () => {
    const booth = { rings: [rect(0.00002, 0.00002)], tags: { building: 'yes' } }; // ~ 2.5 × 4.5 m
    expect(buildingTags(booth)[BOOTH_TAG]).toBe('yes');
    expect(facade(build([booth]))).toHaveLength(0);
    expect(buildingHeights(booth).wall).toBe(3); // a booth of building=yes is an outbuilding (OUTBUILDING)
  });
});

describe('car parks and small buildings', () => {
  const facade = (m: ReturnType<typeof build>) =>
    Array.from({ length: m.vertexCount }, (_, i) => ({ y: m.vertices[i * 6 + 1], a: Array.from(m.windows.subarray(i * 5, i * 5 + 5)) }))
      .filter((p) => p.a[3] > 0);
  it('a multi-storey car park: open decks from the ground up, no plinth nor technical floor', () => {
    expect(isCarPark({ building: 'parking' })).toBe(true);
    expect(isCarPark({ building: 'yes', amenity: 'parking', parking: 'multi-storey' })).toBe(true);
    expect(isCarPark({ building: 'yes', amenity: 'parking' })).toBe(false);
    const park = { rings: [rect()], tags: { building: 'parking', 'building:levels': '4' } };
    expect(buildingHeights(park).wall).toBeCloseTo(12, 4);
    const f = facade(build([park]));
    expect(f.length).toBeGreaterThan(0);
    for (const { y, a: [, v, , winH, code] } of f) {
      expect(winH).toBeCloseTo(12, 4);
      expect(y - v).toBeCloseTo(100, 3);
      expect((code >> FACADE_SEED_BITS) & 3).toBe(FACADE.OPEN_DECKS);
    }
  });
  it('a kiosk, a pavilion, a container, a boathouse, a footbridge, toilets: one storey without height or levels', () => {
    for (const [type, wall] of Object.entries(SMALL_WALL_M)) {
      const h = buildingHeights({ rings: [rect(0.00005, 0.00004)], tags: { building: type, 'roof:shape': 'flat' } });
      expect(h.wall, type).toBeCloseTo(wall, 4);
    }
    // a told one keeps its height
    expect(buildingHeights({ rings: [rect()], tags: { building: 'pavilion', height: '7' } }).wall).toBeCloseTo(7, 4);
  });
  it('a tower, a pavilion, a boathouse have no lit windows', () => {
    for (const building of ['tower', 'pavilion', 'boathouse', 'kiosk']) expect(isLitBuilding({ building }), building).toBe(false);
    expect(isLitBuilding({ building: 'bridge' })).toBe(true);
  });
});

describe('the foot of a roof', () => {
  it('faces without windows carry their height over the ground the building stands on', () => {
    const m = build([{ rings: [rect()], tags: { building: 'apartments', 'building:levels': '5' } }]);
    let roofs = 0;
    for (let i = 0; i < m.vertexCount; i++) {
      const a = m.windows.subarray(i * 5, i * 5 + 5);
      if (a[2] !== 0 || a[3] !== 0 || a[4] !== 0 || a[0] !== 0) continue;
      // ground 100: the shader takes the climate at y - v
      expect(m.vertices[i * 6 + 1] - a[1]).toBeCloseTo(100, 3);
      if (m.vertices[i * 6 + 4] > 0.99 && m.vertices[i * 6 + 1] > 110) roofs++;
    }
    expect(roofs).toBeGreaterThan(0);
  });
});

describe('parseLength', () => {
  it('parses meters, feet and feet-inches', () => {
    expect(parseLength('12')).toBe(12);
    expect(parseLength('12 m')).toBe(12);
    expect(parseLength('3,7')).toBeCloseTo(3.7, 6);
    expect(parseLength('3,7 m')).toBeCloseTo(3.7, 6);
    expect(parseLength('40 ft')).toBeCloseTo(12.192, 3);
    expect(parseLength("40'")).toBeCloseTo(12.192, 3);
    expect(parseLength('12\'6"')).toBeCloseTo(12 * 0.3048 + 6 * 0.0254, 4);
    expect(parseLength('garbage')).toBeUndefined();
    expect(parseLength(undefined)).toBeUndefined();
  });
});

describe('computeHeights', () => {
  it('prefers height, then levels, then 2 floors; counted levels get the plinth and the technical floor', () => {
    expect(computeHeights({ height: '20', building: 'house' })).toEqual({ min: 0, wall: 20, roof: 0 });
    expect(computeHeights({ 'building:levels': '4', building: 'house' }).wall).toBe(15);
    expect(computeHeights({ building: 'house' }).wall).toBe(9);
    expect(computeHeights({ building: 'garage' }).wall).toBe(6);
    expect(computeHeights({ building: 'apartments' }).wall).toBe(9);
    expect(computeHeights({ building: 'apartments', 'roof:shape': 'gabled', 'roof:height': '3' }).wall).toBe(7 + FACADE_ZONES.PITCHED_TECH_FLOOR_M);
    expect(computeHeights({ building: 'apartments', 'sim:booth': 'yes' }).wall).toBe(6);
    expect(computeHeights({}).wall).toBe(9);
  });

  it('splits roof height off pitched roofs and honors min_height', () => {
    const h = computeHeights({ height: '15', 'roof:shape': 'gabled', 'roof:height': '4', min_height: '3' });
    expect(h.min).toBe(3);
    expect(h.roof).toBe(4);
    expect(h.wall).toBe(8);
    expect(computeHeights({ 'building:levels': '3', 'roof:levels': '1', 'roof:shape': 'flat' }).wall).toBe(15);
  });

  it('stacks building:part levels without overlaps: each part lifted by the plinth, no technical floor', () => {
    // OSM relation 7036075: a ground floor, a body from level 1 to 7, a crown from level 7 to 8
    const ground = computeHeights({ 'building:part': 'yes', 'building:levels': '1' });
    const body = computeHeights({ 'building:part': 'yes', building: 'apartments', 'building:min_level': '1', 'building:levels': '7' });
    const crown = computeHeights({ 'building:part': 'yes', 'building:min_level': '7', 'building:levels': '8' });
    expect(ground.min).toBe(0);
    expect(ground.min + ground.wall).toBe(3 + FACADE_ZONES.PLINTH_M);
    expect(body.min).toBe(ground.min + ground.wall);
    expect(body.min + body.wall).toBe(21 + FACADE_ZONES.PLINTH_M);
    expect(crown.min).toBe(body.min + body.wall);
    expect(crown.min + crown.wall).toBe(24 + FACADE_ZONES.PLINTH_M);
  });
});

describe('colors', () => {
  const isRgb = (ramp: number) => !isMaterial(ramp);

  it('parses hex, rgb() and the full CSS name list', () => {
    expect(parseColor('#ff0000')).toEqual([255, 0, 0]);
    expect(parseColor('#f00')).toEqual([255, 0, 0]);
    expect(parseColor('rgb(10, 20, 30)')).toEqual([10, 20, 30]);
    expect(parseColor('Light Gray')).toEqual([211, 211, 211]);
    expect(parseColor('red;white')).toEqual([255, 0, 0]);
    expect(parseColor('salmon')).toEqual([250, 128, 114]);
    expect(parseColor('nonsense')).toBeUndefined();
  });

  const rgb = (ramp: number) => rgbOf(ramp);
  const sat = (ramp: number) => {
    const c = rgb(ramp), mx = Math.max(...c), mn = Math.min(...c);
    return mx ? (mx - mn) / mx : 0;
  };

  it('takes OSM wall colours, materials and type defaults as exact RGB colours', () => {
    expect(wallRamp({ 'building:colour': '#646464' })).toBe(colour(100, 100, 100));
    expect(wallRamp({ 'building:colour': '#f4f2ec', 'building:material': 'brick' })).toBe(colour(0xf4, 0xf2, 0xec));
    expect(wallRamp({ 'building:colour': '#ffffff', 'building:material': 'brick' })).toBe(wallRamp({ 'building:colour': 'white' }));
    expect(wallRamp({ building: 'yes', 'building:material': 'brick' })).toBe(colour(156, 88, 64));
    expect(wallRamp({ 'building:colour': '#7a5c3d' })).toBe(colour(0x7a, 0x5c, 0x3d)); // no palette snap
    expect(isRgb(wallRamp({ building: 'garage' }))).toBe(true);
    expect(isRgb(wallRamp({}))).toBe(true);
  });

  it('takes roof colour, then roof material, from OSM', () => {
    const gabled = { 'roof:shape': 'gabled' };
    expect(roofRamp({ ...gabled, 'roof:colour': '#a06858' })).toBe(colour(0xa0, 0x68, 0x58));
    expect(roofRamp({ ...gabled, 'roof:material': 'slate' })).toBe(colour(72, 76, 84));
    expect(roofRamp({ ...gabled, 'roof:colour': 'red', 'roof:material': 'slate' })).toBe(roofRamp({ ...gabled, 'roof:colour': 'red' }));
  });

  it('reads a CSS colour name or a CGA / basic 16-colour code as the shade it stands for on a building; measured hex stays as tagged', () => {
    const hue = (ramp: number) => {
      const [r, g, b] = rgb(ramp);
      return r > g && r > b ? 'r' : g > r && g > b ? 'g' : b > r && b > g ? 'b' : '?';
    };
    for (const [name, h] of [['red', 'r'], ['green', 'g'], ['lime', 'g'], ['blue', 'b'], ['yellow', 'r'], ['orange', 'r'], ['maroon', 'r']] as const) {
      for (const ramp of [roofRamp({ 'roof:colour': name }), wallRamp({ 'building:colour': name })]) {
        expect(sat(ramp)).toBeLessThanOrEqual(0.65); // brick-red at most, never a swatch
        expect(hue(ramp)).toBe(h);
      }
    }
    // red: red brick, not a swatch; a red roof its own shade
    expect(rgb(wallRamp({ 'building:colour': 'red' }))).toEqual([152, 76, 58]);
    expect(roofRamp({ 'roof:colour': 'red' })).not.toBe(wallRamp({ 'building:colour': 'red' }));
    // a list: its first colour; spaces and case as in parseColor
    expect(wallRamp({ 'building:colour': 'Light Grey;grey' })).toBe(wallRamp({ 'building:colour': 'lightgrey' }));
    // no pure white or black from a name
    expect(rgb(wallRamp({ 'building:colour': 'white' }))[0]).toBeLessThan(255);
    expect(rgb(wallRamp({ 'building:colour': 'black' }))[0]).toBeGreaterThan(0);
    // CGA 16-colour swatches read like the colour names they stand for (hex, 3-digit hex, rgb())
    expect(wallRamp({ 'building:colour': '#aa0000' })).toBe(wallRamp({ 'building:colour': 'red' }));
    expect(wallRamp({ 'building:colour': '#a00' })).toBe(wallRamp({ 'building:colour': 'red' }));
    expect(wallRamp({ 'building:colour': 'rgb(170, 0, 0)' })).toBe(wallRamp({ 'building:colour': 'red' }));
    expect(wallRamp({ 'building:colour': '#ffff55' })).toBe(wallRamp({ 'building:colour': 'yellow' }));
    expect(wallRamp({ 'building:colour': '#aa5500' })).toBe(wallRamp({ 'building:colour': 'brown' }));
    expect(wallRamp({ 'building:colour': '#00aa00' })).toBe(wallRamp({ 'building:colour': 'green' }));
    expect(wallRamp({ 'building:colour': '#ffffff' })).toBe(wallRamp({ 'building:colour': 'white' }));
    expect(wallRamp({ 'building:colour': '#000000' })).toBe(wallRamp({ 'building:colour': 'black' }));
    expect(roofRamp({ 'roof:colour': '#aa0000' })).toBe(roofRamp({ 'roof:colour': 'red' }));
    // basic 16-colour VGA / CSS1 swatches also read as named building shades
    expect(wallRamp({ 'building:colour': '#ff0000' })).toBe(wallRamp({ 'building:colour': 'red' }));
    expect(roofRamp({ 'roof:colour': '#ff0000' })).toBe(roofRamp({ 'roof:colour': 'red' }));
    expect(wallRamp({ 'building:colour': '#ffff00' })).toBe(wallRamp({ 'building:colour': 'yellow' }));
    expect(wallRamp({ 'building:colour': '#008000' })).toBe(wallRamp({ 'building:colour': 'green' }));
    expect(wallRamp({ 'building:colour': 'rgb(0,255,0)' })).toBe(wallRamp({ 'building:colour': 'lime' }));
    expect(wallRamp({ 'building:colour': '#0000ff' })).toBe(wallRamp({ 'building:colour': 'blue' }));
    // an exact non-palette value is a measurement: as tagged, however loud
    expect(wallRamp({ 'building:colour': '#D2242B' })).toBe(colour(0xd2, 0x24, 0x2b));
    expect(roofRamp({ 'roof:colour': '#A44C32' })).toBe(colour(0xa4, 0x4c, 0x32));
    expect(wallRamp({ 'building:colour': '#ff1234' })).toBe(colour(0xff, 0x12, 0x34));
  });

  it('untagged walls: a palette per building type, picked by seed', () => {
    const seeds = Array.from({ length: 200 }, (_, i) => (i + 0.5) / 200);
    const colours = (tags: Record<string, string>) => new Set(seeds.map((x) => wallRamp(tags, x)));
    const warm = ([r, , b]: readonly number[]) => r - b > 25;
    const brick = ([r, g, b]: readonly number[]) => r - b > 50 && r < 170 && g < 110;
    for (const type of ['house', 'apartments', 'industrial', 'warehouse', 'retail', 'office', 'school', 'kindergarten', 'yes', 'church']) {
      const set = colours({ building: type });
      expect(set.size).toBeGreaterThan(2);
      for (const c of set) expect(sat(c)).toBeLessThanOrEqual(0.5);
      expect(wallRamp({ building: type }, 0.3)).toBe(wallRamp({ building: type }, 0.3));
    }
    for (const c of colours({ building: 'industrial' })) expect(warm(rgb(c))).toBe(false);
    for (const c of colours({ building: 'commercial' })) expect(brick(rgb(c))).toBe(false);
    for (const c of colours({ building: 'school' })) { const [r, , b] = rgb(c); expect(b).toBeGreaterThanOrEqual(r); }
    const house = [...colours({ building: 'house' })].map(rgb);
    expect(house.filter(warm).length).toBeGreaterThan(house.length / 2);
    expect(house.some(brick)).toBe(true);
    // OSM material still wins over the palette
    expect(wallRamp({ building: 'school', 'building:material': 'brick' }, 0.1)).toBe(colour(156, 88, 64));
  });

  const isGrey = (ramp: number) => {
    const [r, g, b] = rgbOf(ramp);
    return r === g && g === b;
  };

  it('lets OSM colour a flat roof; only an untagged flat roof is forced grey', () => {
    expect(isGrey(roofRamp({ 'roof:colour': '#ff0000' }))).toBe(false);
    expect(isGrey(roofRamp({ 'roof:shape': 'flat', 'roof:colour': 'green' }))).toBe(false);
    expect(roofRamp({ 'roof:shape': 'flat', 'roof:material': 'copper' })).toBe(colour(96, 160, 140));
  });

  it('in a warm climate an untagged roof is terracotta or pale concrete, never dark; OSM still wins', () => {
    const low = { building: 'house', height: '6', 'roof:shape': 'gabled' };
    const flat = { building: 'apartments', height: '15' };
    const lum = (ramp: number) => { const [r, g, b] = rgbOf(ramp); return 0.299 * r + 0.587 * g + 0.114 * b; };
    const terracotta = (ramp: number) => { const [r, g, b] = rgbOf(ramp); return r > g + 40 && g > b; };
    let orange = 0;
    for (let i = 0; i < 200; i++) {
      const seed = i / 200;
      const fethiye = roofRamp(low, seed, 36.6);
      if (terracotta(fethiye)) orange++;
      else expect(lum(fethiye)).toBeGreaterThan(150);
      expect(terracotta(roofRamp(flat, seed, 36.6))).toBe(false);
      expect(lum(roofRamp(flat, seed, 36.6))).toBeGreaterThan(150);
      // a cool climate keeps the old mix, as does no latitude at all
      expect(roofRamp(low, seed, 55.7)).toBe(roofRamp(low, seed));
    }
    expect(orange / 200).toBeGreaterThan(0.5);
    expect(roofRamp({ ...low, 'roof:colour': '#404040' }, 0.1, 36.6)).toBe(colour(0x40, 0x40, 0x40));
  });

  it('picks an untagged roof deterministically: grey/dark grey, orange only on low-rise pitched roofs', () => {
    const tall = { building: 'apartments', height: '40', 'roof:shape': 'gabled' };
    const low = { building: 'house', height: '6', 'roof:shape': 'gabled' };
    const lowFlat = { building: 'house', height: '6' };
    const tallSet = new Set<number>(), lowSet = new Set<number>(), flatSet = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const seed = i / 200;
      expect(roofRamp(low, seed)).toBe(roofRamp(low, seed));
      tallSet.add(roofRamp(tall, seed));
      lowSet.add(roofRamp(low, seed));
      flatSet.add(roofRamp(lowFlat, seed));
    }
    const orange = (ramp: number) => {
      const [r, g, b] = rgbOf(ramp);
      return r > g + 40 && g > b;
    };
    for (const r of tallSet) expect(isGrey(r)).toBe(true);
    for (const r of flatSet) expect(isGrey(r)).toBe(true);
    expect(flatSet.size).toBeGreaterThan(1);
    expect([...lowSet].some(orange)).toBe(true);
    expect([...lowSet].some((r) => !orange(r))).toBe(true);
  });

  it('seeds from the footprint, not from the tile build', () => {
    expect(buildingSeed(rect())).toBe(buildingSeed(rect()));
    expect(buildingSeed(undefined)).toBe(0.5);
  });
});

describe('buildBuildingMesh', () => {
  it('emits valid interleaved geometry with no NaN', () => {
    const m = build([{ rings: [rect()], tags: { building: 'house', height: '9' } }]);
    expect(m.vertexCount).toBeGreaterThan(0);
    expect(m.vertices.length).toBe(m.vertexCount * 6);
    for (let i = 0; i < m.vertices.length; i++) expect(Number.isFinite(m.vertices[i])).toBe(true);
  });

  it('stands PLINTH_MAX_M over the lowest ground where the ground under it rises more, its plinth down into the ground', () => {
    const b = tileBounds(TILE);
    const westLon = (b.west + b.east) / 2 - 0.0004;
    const sample = (lon: number) => 100 + (lon - westLon) * 10000; // 8 m across
    const m = build([{ rings: [rect()], tags: { building: 'house', height: '10' } }], sample);
    const minY = Math.min(...ys(m));
    expect(minY).toBeCloseTo(100 - 0.5, 2);
    expect(edgeTop(m)).toBeCloseTo(100 + PLINTH_MAX_M + 10, 2);
  });

  it('raises elevated parts and adds a ceiling (arch)', () => {
    const m = build([{ rings: [rect()], tags: { 'building:part': 'yes', min_height: '4', height: '10' } }]);
    const minY = Math.min(...ys(m));
    expect(minY).toBeCloseTo(104, 3);
    let downFaces = 0;
    for (let i = 0; i < m.vertexCount; i++) if (m.vertices[i * 6 + 4] < -0.9) downFaces++;
    expect(downFaces).toBeGreaterThanOrEqual(3);
  });

  it.each(['building', 'building:part'])('centres a five-metre pylon grid beneath %s=roof', (key) => {
    const roof: OsmBuilding = { rings: [rectM(8, 5.6)], tags: { [key]: 'roof', min_height: '4', height: '5' } };
    const mesh = build([roof]);
    const floors: number[][] = [];
    for (let i = 0; i < mesh.vertices.length; i += 6) {
      if (mesh.vertices[i + 1] < 100) floors.push([mesh.vertices[i], mesh.vertices[i + 2]]);
    }
    const cols = [...new Set(floors.map(([x]) => Math.round(x)))].sort((a, b) => a - b);
    const rows = [...new Set(floors.map(([, z]) => Math.sign(z) * Math.round(Math.abs(z) * 2) / 2))].sort((a, b) => a - b);
    expect(floors).toHaveLength(6 * 12);
    expect(cols).toEqual([-5, 0, 5]);
    expect(rows).toEqual([-2.5, 2.5]);
    const topY = key === 'building:part' ? 104 : 105;
    expect(ys(mesh).filter((y) => Math.abs(y - topY) < 1e-3).length).toBeGreaterThanOrEqual(6 * 12);
  });

  it('keeps the roof and skips the grid when the whole fetch contains a column below it', () => {
    const roof: OsmBuilding = { rings: [rectM(8, 5.6)], tags: { building: 'roof', height: '5' } };
    const column: OsmBuilding = { rings: [rectM(0.3, 0.3)], tags: { 'building:part': 'column', height: '5' } };
    const mesh = buildBuildingMesh({ tile: TILE, buildings: [roof], nearbyBuildings: [roof, column], sampleHeight: () => 100 });
    expect(mesh.vertexCount).toBeGreaterThan(0);
    expect(ys(mesh).every((y) => y === 105)).toBe(true);
  });

  it('runs the pylons from a raised platform slab to the underside of its roof', () => {
    const rings = [rectM(8, 2)];
    const roof: OsmBuilding = { rings, tags: { 'building:part': 'roof', min_height: '4', height: '4.5' } };
    const platform: OsmBuilding = { rings, tags: { 'building:part': 'yes', height: '1' } };
    const mesh = buildBuildingMesh({ tile: TILE, buildings: [roof], nearbyBuildings: [roof, platform], sampleHeight: () => 100 });
    const heights = ys(mesh);
    expect(Math.min(...heights)).toBeCloseTo(101, 1);
    expect(heights.filter((y) => y < 102)).toHaveLength(3 * 12);
    expect(Math.max(...heights)).toBeCloseTo(104.5);
  });

  it('keeps columns out of a roof courtyard', () => {
    const roof: OsmBuilding = { rings: [rectM(8, 8), rectM(1, 1)], tags: { building: 'roof', height: '5' } };
    const mesh = build([roof]);
    const floors: number[][] = [];
    for (let i = 0; i < mesh.vertices.length; i += 6) {
      if (mesh.vertices[i + 1] < 100) floors.push([mesh.vertices[i], mesh.vertices[i + 2]]);
    }
    expect(floors).toHaveLength(8 * 12);
    expect(floors.every(([x, z]) => Math.abs(x) >= 1 || Math.abs(z) >= 1)).toBe(true);
  });

  it.each(['flat', 'gabled', 'hipped', 'pyramidal', 'dome', 'skillion', 'half-hipped'])('roof %s rises above the walls', (shape) => {
    // a small footprint: no rooftop structures on the flat one
    const m = build([{ rings: [rect(0.0001, 0.00008)], tags: { building: 'house', height: '12', 'roof:shape': shape, 'roof:height': '3' } }]);
    const maxY = Math.max(...ys(m));
    expect(maxY).toBeGreaterThanOrEqual(110.5);
    expect(maxY).toBeLessThanOrEqual(112.01);
    expect(m.vertexCount).toBeGreaterThan(0);
  });

  it.each([
    ['brick', BUILDING_TEXTURE.BRICK, 'roof_tiles', BUILDING_TEXTURE.ROOF_TILE, 'gabled'],
    ['plaster', BUILDING_TEXTURE.PLASTER, 'metal sheet', BUILDING_TEXTURE.ROOF_METAL, 'hipped'],
    ['cement_block', BUILDING_TEXTURE.CEMENT_BLOCK, 'tar_paper', BUILDING_TEXTURE.ROOF_FELT, 'flat'],
    ['glass', BUILDING_TEXTURE.GLASS, 'metal', BUILDING_TEXTURE.ROOF_METAL, 'flat'],
    ['Acrylic glass', BUILDING_TEXTURE.GLASS, 'roof_tiles', BUILDING_TEXTURE.ROOF_TILE, 'gabled'],
  ] as const)('keeps %s walls and %s roof textures when recoloured', (wall, wallId, roof, roofId, shape) => {
    const tags = { building: 'house', height: '12', 'roof:shape': shape, 'building:material': wall, 'roof:material': roof };
    const paint = { 'building:colour': '#46644f', 'roof:color': '#547a8b' };
    const bare = build([{ rings: [rect()], tags }]);
    const painted = build([{ rings: [rect()], tags: { ...tags, ...paint } }]);
    expect(painted.textures).toEqual(bare.textures);
    expect(painted.windows).toEqual(bare.windows);
    const wallVertex = painted.textures.findIndex((id) => id === wallId);
    const roofVertex = painted.textures.findIndex((id) => id === roofId);
    expect(wallVertex).toBeGreaterThanOrEqual(0);
    expect(roofVertex).toBeGreaterThanOrEqual(0);
    expect(painted.vertices[wallVertex * 6 + 4]).toBe(0);
    expect(painted.vertices[roofVertex * 6 + 4]).toBeGreaterThan(0);
    expect(rgbOf(painted.ramps[wallVertex])).toEqual([70, 100, 79]);
    expect(rgbOf(painted.ramps[roofVertex])).toEqual([84, 122, 139]);
    expect(rgbOf(bare.ramps[wallVertex])).not.toEqual(rgbOf(painted.ramps[wallVertex]));
    expect(rgbOf(bare.ramps[roofVertex])).not.toEqual(rgbOf(painted.ramps[roofVertex]));
  });

  it('gives an elevated glass part facade coordinates measured from its own base', () => {
    const tags = {
      building: 'office', 'building:part': 'yes', 'building:material': 'glass',
      'roof:material': 'concrete', 'roof:shape': 'flat', min_height: '8.4', height: '12.6',
    };
    const m = build([{ rings: [rect()], tags }]);
    const glassVertices = Array.from(m.textures.keys()).filter((i) => m.textures[i] === BUILDING_TEXTURE.GLASS);
    const v = glassVertices.map((i) => m.windows[i * WINDOW_ATTR_FLOATS + 1]);
    expect(Math.min(...v)).toBe(0);
    expect(Math.max(...v)).toBeCloseTo(4.2);
    expect(glassVertices.every((i) => m.vertices[i * 6 + 4] === 0)).toBe(true);
    expect(m.glass.vertexCount).toBe(0);
  });

  it('uses a common room-lighting seed across the glazed parts of an office', () => {
    const tags = {
      building: 'office', 'building:part': 'yes', 'building:material': 'glass',
      'roof:shape': 'flat', [STYLE_AT_TAG]: rect()[0].join(','),
    };
    const seeds = (building: OsmBuilding) => {
      const mesh = build([building]);
      return new Set(Array.from(mesh.textures.keys())
        .filter((i) => mesh.textures[i] === BUILDING_TEXTURE.GLASS)
        .map((i) => Math.floor(mesh.windows[i * WINDOW_ATTR_FLOATS + 3] / FACADE_PROFILE_M)));
    };
    const lower = { rings: [rect()], tags: { ...tags, height: '42' } };
    const upper = { rings: [rect(0.00025, 0.0002)], tags: { ...tags, min_height: '42', height: '84' } };
    const common = seeds(lower);
    expect(common.size).toBe(1);
    expect(common.has(0)).toBe(false);
    expect(seeds(upper)).toEqual(common);
    expect(seeds({ ...lower, tags: { ...lower.tags, building: 'hospital', 'building:part': 'hospital' } })).toEqual(new Set([0]));
    expect(seeds({ ...lower, tags: { ...lower.tags, building: 'apartments' } })).toEqual(new Set([0]));
  });

  it('winter: snow can lie on a flat roof only (not on walls or a pitched roof)', () => {
    const flagged = (m: { vertices: Float32Array; ramps: Uint32Array; vertexCount: number }, up: boolean) => {
      const out: boolean[] = [];
      for (let i = 0; i < m.vertexCount; i++) {
        const ny = m.vertices[i * 6 + 4];
        if (up ? ny > 0.99 : Math.abs(ny) < 0.01) out.push((m.ramps[i] & SNOW_FLAG) !== 0);
      }
      return out;
    };
    const flat = build([{ rings: [rect()], tags: { building: 'apartments', height: '15' } }]);
    expect(flagged(flat, true).length).toBeGreaterThan(0);
    expect(flagged(flat, true).every(Boolean)).toBe(true);
    expect(flagged(flat, false).some(Boolean)).toBe(false);
    const gabled = build([{ rings: [rect()], tags: { building: 'house', height: '12', 'roof:shape': 'gabled', 'roof:height': '3' } }]);
    for (let i = 0; i < gabled.vertexCount; i++) expect(gabled.ramps[i] & SNOW_FLAG).toBe(0);
  });

  it('handles multipolygon footprints with a hole', () => {
    const outer = rect();
    const b = tileBounds(TILE);
    const cx = (b.west + b.east) / 2, cy = (b.south + b.north) / 2;
    const d = 0.0001;
    const hole: [number, number][] = [[cx - d, cy - d], [cx + d, cy - d], [cx + d, cy + d], [cx - d, cy + d], [cx - d, cy - d]];
    const m = build([{ rings: [outer, hole], tags: { building: 'yes', height: '8' } }]);
    expect(m.vertexCount).toBeGreaterThan(0);
    for (let i = 0; i < m.vertices.length; i++) expect(Number.isFinite(m.vertices[i])).toBe(true);
  });
});
describe('a house on a slope stands on a plinth', () => {
  const b = tileBounds(TILE);
  const cx = (b.west + b.east) / 2;
  const mPerLon = 111320 * Math.cos((((b.south + b.north) / 2) * Math.PI) / 180);
  /** ground rising east at `grade`, 100 m at the footprint's centre */
  const slope = (grade: number) => (lon: number) => 100 + grade * (lon - cx) * mPerLon;
  const house: OsmBuilding = { rings: [rect(0.0001, 0.0001)], tags: { building: 'yes', 'building:levels': '2', 'roof:shape': 'flat' } };
  const h = buildingHeights(house);
  const halfW = 0.0001 * mPerLon;
  const EARTH = colour(90, 80, 60);
  const meshOn = (grade: number) => buildBuildingMesh({ tile: TILE, buildings: [house], sampleHeight: slope(grade), groundColour: () => EARTH });
  const top = (m: { vertices: Float32Array; vertexCount: number }) => { let y = -Infinity; for (let i = 0; i < m.vertexCount; i++) y = Math.max(y, m.vertices[i * 6 + 1]); return y; };

  it('stands at the highest ground under it: nothing of it is buried', () => {
    const grade = 0.2; // 3 m across a 15 m house
    expect(top(meshOn(grade))).toBeCloseTo(100 + grade * halfW + h.min + h.wall + h.roof, 1);
  });
  it('is never lifted more than PLINTH_MAX_M over the lowest ground', () => {
    const grade = 1; // 15 m across
    expect(top(meshOn(grade))).toBeCloseTo(100 - halfW + PLINTH_MAX_M + h.min + h.wall + h.roof, 1);
  });
  it('closes the gap under it with a plinth of the ground’s colour, down into the ground', () => {
    const m = meshOn(0.2);
    let lo = Infinity, hi = -Infinity, n = 0;
    for (let i = 0; i < m.vertexCount; i++) if (m.ramps[i] === EARTH) { n++; lo = Math.min(lo, m.vertices[i * 6 + 1]); hi = Math.max(hi, m.vertices[i * 6 + 1]); }
    expect(n).toBeGreaterThan(0);
    expect(lo).toBeLessThan(100 - 0.2 * halfW);
    expect(hi).toBeCloseTo(100 + 0.2 * halfW, 1);
  });
  it('has no plinth on flat ground', () => {
    const m = meshOn(0);
    for (let i = 0; i < m.vertexCount; i++) expect(m.ramps[i]).not.toBe(EARTH);
  });
});

describe('greenhouses (building=greenhouse)', () => {
  // ~70 × 45 m: a multi-span greenhouse of Fethiye
  const gh = (extra: Record<string, string> = {}): OsmBuilding => ({ rings: [rect(0.0004, 0.0002)], tags: { building: 'greenhouse', ...extra } });

  it('untagged: a low shed with a shallow gabled roof, whatever the footprint', () => {
    expect(buildingTags(gh())['roof:shape']).toBe('gabled');
    const h = buildingHeights(gh());
    expect(h.min).toBe(0);
    expect(h.wall + h.roof).toBeCloseTo(GREENHOUSE.HEIGHT_M, 5);
    expect(h.roof).toBeCloseTo(GREENHOUSE.ROOF_M, 5);
  });

  it('OSM tags win over the defaults', () => {
    const tagged = buildingTags(gh({ height: '6', 'roof:shape': 'round' }));
    expect(tagged['roof:shape']).toBe('round');
    const h = buildingHeights(gh({ height: '6', 'roof:shape': 'round' }));
    expect(h.wall + h.roof).toBeCloseTo(6, 5);
    expect(buildingTags(gh({ 'building:levels': '2' })).height).toBeUndefined();
    expect(buildingTags(gh({ 'roof:height': '3' }))['roof:height']).toBe('3');
  });

  it('glass-tinted walls and roof unless OSM gives a colour or material', () => {
    const near = (c: number, rgb: readonly number[]) => rgbOf(c).every((v, i) => Math.abs(v - rgb[i]) <= 1);
    for (const s of [0.05, 0.4, 0.9]) {
      expect(near(wallRamp(buildingTags(gh()), s), GREENHOUSE.GLASS)).toBe(true);
      expect(near(roofRamp(buildingTags(gh()), s), GREENHOUSE.GLASS)).toBe(true);
    }
    expect(roofRamp(buildingTags(gh({ 'roof:colour': '#a06858' })))).toBe(colour(0xa0, 0x68, 0x58));
    expect(wallRamp(buildingTags(gh({ 'building:material': 'glass' })))).toBe(colour(150, 190, 210));
  });

  it('walls and roof go to the glass mesh, the opaque mesh keeps only the frame', () => {
    const m = build([gh()]);
    const frame = colour(...GREENHOUSE.FRAME);
    const glassRamp = colour(...GREENHOUSE.GLASS);
    expect(m.glass.vertexCount).toBeGreaterThan(0);
    expect(m.glass.vertices.length).toBe(m.glass.vertexCount * 6);
    for (const r of m.glass.ramps) expect(rgbOf(r)).toEqual(rgbOf(glassRamp));
    expect(m.vertexCount).toBeGreaterThan(0);
    // the frame is a small part (the far LOD draws the glass alone); nothing of it is glass-coloured
    expect(m.coreVertexCount).toBe(0);
    for (const r of m.ramps) expect(rgbOf(r)).toEqual(rgbOf(frame));
    expect(m.windows.length).toBe(m.vertexCount * 5);
  });

  it('the frame stays on the glass: up to the ridge, from the ground', () => {
    const m = build([gh()]);
    const top = Math.max(...ys({ vertices: m.glass.vertices, vertexCount: m.glass.vertexCount }));
    const frameYs = ys(m);
    expect(Math.min(...frameYs)).toBeCloseTo(100, 5);
    expect(Math.max(...frameYs)).toBeGreaterThan(top);
    expect(Math.max(...frameYs)).toBeLessThanOrEqual(top + GREENHOUSE.LIFT_M + 1e-3);
  });

  it('a bar every BAY_M or closer: the frame grows with the greenhouse', () => {
    const small = build([{ rings: [rect(0.0001, 0.00005)], tags: { building: 'greenhouse' } }]).vertexCount;
    const big = build([gh()]).vertexCount;
    // a footprint 4× as long each way: posts grow with the perimeter, rafters and purlins with the area
    expect(big).toBeGreaterThan(small * 2.5);
    // no more than a few bars per bay: posts, beams, rafters and purlins, 6 vertices a bar
    const perimeter = 2 * (70 + 45), area = 70 * 45;
    expect(big).toBeLessThan(6 * 2 * (perimeter / GREENHOUSE.BAY_M + area / (GREENHOUSE.BAY_M * 20) + 40));
  });

  it('other buildings have no glass', () => {
    expect(build([{ rings: [rect()], tags: { building: 'yes' } }]).glass.vertexCount).toBe(0);
  });
});

describe('lineInside', () => {
  it('gives the stretches of a line inside a ring', () => {
    const sq: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    expect(lineInside([-5, 5], [1, 0], sq)).toEqual([[5, 15]]);
    expect(lineInside([5, -5], [0, 1], sq)).toEqual([[5, 15]]);
    expect(lineInside([-5, 20], [1, 0], sq)).toEqual([]);
    // a U: the line through both arms comes out twice
    const u: [number, number][] = [[0, 0], [9, 0], [9, 9], [6, 9], [6, 3], [3, 3], [3, 9], [0, 9]];
    expect(lineInside([-1, 6], [1, 0], u)).toEqual([[1, 4], [7, 10]]);
  });
});

describe('garages', () => {
  // 30 × 6 m, z south; edges: 0 north, 1 east, 2 south, 3 west ((dz, -dx) outward)
  const row: [number, number][] = [[0, 0], [30, 0], [30, 6], [0, 6]];
  const line = (z: number): [number, number][] => [[-20, z], [50, z]];

  it('one storey without height or levels; told levels stand', () => {
    const t = withDefaultTags({ building: 'garages' }, row);
    expect(computeHeights(t).wall).toBeCloseTo(GARAGES.WALL_M);
    expect(computeHeights(withDefaultTags({ building: 'garage' }, row)).wall).toBeCloseTo(GARAGES.WALL_M);
    expect(computeHeights(withDefaultTags({ building: 'garages', 'building:levels': '2' }, row)).wall).toBeCloseTo(6);
  });

  it('a row of doors, one per box, on the long wall facing the road', () => {
    const north = garageDoors(row, [line(-8)], true)!;
    expect(north.edge).toBe(0);
    expect(north.us).toHaveLength(Math.floor(30 / GARAGES.BOX_M));
    expect(north.width).toBe(GARAGES.DOOR_W);
    expect(garageDoors(row, [line(14)], true)!.edge).toBe(2);
    // the nearer of two roads
    expect(garageDoors(row, [line(-30), line(9)], true)!.edge).toBe(2);
  });

  it('a row keeps to its long walls; a single garage may face the road with its end', () => {
    const east: [number, number][] = [[40, -20], [40, 30]];
    expect(garageDoors(row, [east], true)!.edge).toBe(0); // no long wall faces it: the longest
    const single: [number, number][] = [[0, 0], [6, 0], [6, 4], [0, 4]];
    const at = garageDoors(single, [[[20, -20], [20, 30]]], false)!;
    expect(at.edge).toBe(1);
    expect(at.us).toHaveLength(1);
  });

  it('a road behind the building or too far does not count', () => {
    expect(garageDoors(row, [line(-8 - GARAGES.ROAD_REACH_M)], true)!.edge).toBe(0); // the longest, first
    expect(garageDoors(row, [line(3)], true)!.edge).toBe(0); // through the building: not in front of either wall
  });

  it('the mesh puts the doors on the wall facing the road; mapped entrances replace them', () => {
    const b = tileBounds(TILE);
    const cx = (b.west + b.east) / 2, cy = (b.south + b.north) / 2;
    const garages: OsmBuilding = { rings: [rect(0.0002, 0.00004)], tags: { building: 'garages' } };
    const road = (lat: number): [number, number][] => [[cx - 0.001, lat], [cx + 0.001, lat]];
    /** vertices of the small parts facing north (-z) and south (+z) */
    const facing = (roads: [number, number][][], points = []) => {
      const m = buildBuildingMesh({ tile: TILE, buildings: [garages], sampleHeight: () => 100, roads, points });
      let n = 0, s = 0;
      for (let i = m.coreVertexCount; i < m.vertexCount; i++) {
        const nz = m.vertices[i * 6 + 5];
        if (nz < -0.9) n++;
        else if (nz > 0.9) s++;
      }
      return { n, s };
    };
    const north = facing([road(cy + 0.0002)]);
    const south = facing([road(cy - 0.0002)]);
    expect(north.n - south.n).toBeGreaterThan(0);
    expect(south.s - north.s).toBe(north.n - south.n);
    const mapped = facing([road(cy + 0.0002)], [{ at: [cx, cy + 0.00004], tags: { entrance: 'garage' } }] as never);
    expect(mapped.n).toBeLessThan(north.n);
  });
});

describe('houses, sheds and carports', () => {
  const tagsOf = (building: string, extra: Record<string, string> = {}, w = 0.00008, h = 0.00006) =>
    buildingTags({ rings: [rect(w, h)], tags: { building, ...extra } });

  it('a house of any size gets a pitched roof when low-rise (a terrace gabled), not the outbuilding rule', () => {
    for (const b of ['house', 'detached', 'semidetached_house', 'bungalow']) expect(tagsOf(b)['roof:shape']).toBe('hipped');
    expect(tagsOf('terrace')['roof:shape']).toBe('gabled');
    // a small house is still two storeys (not a one-storey outbuilding)
    const small = tagsOf('house', {}, 0.00003, 0.00003);
    expect(small['sim:footprint_wall']).toBeUndefined();
    expect(small['roof:shape']).toBe('hipped');
    // told shapes and tall ones stand
    expect(tagsOf('house', { 'roof:shape': 'flat' })['roof:shape']).toBe('flat');
    expect(tagsOf('house', { 'building:levels': '5' })['roof:shape']).toBeUndefined();
  });

  it('a bungalow is one storey over its plinth; a shed and a hut are low', () => {
    expect(buildingHeights({ rings: [rect(0.00008, 0.00006)], tags: { building: 'bungalow' } }).wall).toBeCloseTo(FACADE_ZONES.PLINTH_M + 3 + FACADE_ZONES.PITCHED_TECH_FLOOR_M);
    for (const b of ['shed', 'hut']) {
      const h = buildingHeights({ rings: [rect()], tags: { building: b } });
      expect(h.wall).toBeCloseTo(SHED.WALL_M);
      expect(h.roof).toBe(0);
    }
    expect(buildingHeights({ rings: [rect()], tags: { building: 'shed', 'building:levels': '2' } }).wall).toBe(6);
  });

  it('a carport is a canopy CARPORT_M high: a roof and no walls', () => {
    expect(buildingHeights({ rings: [rect()], tags: { building: 'carport' } }).wall).toBeCloseTo(CARPORT_M);
    const m = build([{ rings: [rect()], tags: { building: 'carport' } }]);
    // no wall faces: every normal is up or down
    for (let i = 0; i < m.vertexCount; i++) expect(Math.abs(m.vertices[i * 6 + 4])).toBeGreaterThan(0.9);
    expect(m.vertexCount).toBeGreaterThan(0);
  });
});

describe('wood', () => {
  const wood = (ramp: number) => (ramp & WOOD_FLAG) !== 0;

  it('wooden walls and roofs are boards (WOOD_FLAG) in shades that vary by building', () => {
    const shades = new Set<number>();
    for (let i = 0; i < 40; i++) {
      const w = wallRamp({ building: 'house', 'building:material': 'wood' }, i / 40);
      expect(wood(w)).toBe(true);
      shades.add(w & 0xffffff);
    }
    expect(shades.size).toBeGreaterThanOrEqual(4);
    for (const m of ['timber', 'log', 'Wood;stone']) expect(wood(wallRamp({ building: 'house', 'building:material': m }))).toBe(true);
    expect(wood(roofRamp({ building: 'house', 'roof:material': 'wood' }, 0.3))).toBe(true);
    // a wooden wall says nothing of the roof, and other materials are no boards
    expect(wood(roofRamp({ building: 'house', 'building:material': 'wood' }, 0.3))).toBe(false);
    for (const m of ['brick', 'timber_framing', 'stone']) expect(wood(wallRamp({ building: 'house', 'building:material': m }))).toBe(false);
    expect(wood(wallRamp({ building: 'house' }))).toBe(false);
  });

  it('a painted wooden house keeps its colour and its boards', () => {
    const w = wallRamp({ building: 'house', 'building:material': 'wood', 'building:colour': '#336699' });
    expect(wood(w)).toBe(true);
    expect(w & 0xffffff).toBe(wallRamp({ building: 'house', 'building:colour': '#336699' }));
  });

  it('the flag reaches the mesh: wall faces of a wooden building carry it', () => {
    const m = build([{ rings: [rect(0.0001, 0.00008)], tags: { building: 'house', 'building:material': 'wood', 'building:levels': '1' } }]);
    let flagged = 0;
    for (let i = 0; i < m.vertexCount; i++) if (wood(m.ramps[i]) && Math.abs(m.vertices[i * 6 + 4]) < 0.1) flagged++;
    expect(flagged).toBeGreaterThan(0);
  });
});

describe('hangars', () => {
  // ~ 36 × 22 m: the arch spans the short side
  const ring = () => rect(0.00024, 0.0001);
  const b = tileBounds(TILE);
  const lat = (b.south + b.north) / 2;
  const span = 0.0002 * 111320;
  const hangar = (tags: Record<string, string>): OsmBuilding => ({ rings: [ring()], tags: { building: 'hangar', ...tags } });

  it('without its shape or heights: an arch from the ground, half its span high, whatever its levels', () => {
    for (const tags of [{}, { 'building:levels': '2' }] as Record<string, string>[]) {
      const t = buildingTags(hangar(tags));
      expect(t['roof:shape']).toBe('round');
      expect(t[ARCHED_TAG]).toBe('yes');
      const h = buildingHeights(hangar(tags));
      expect(h.wall).toBeCloseTo(0, 6);
      expect(h.roof).toBeCloseTo(span / 2, 0);
    }
    expect(Math.cos((lat * Math.PI) / 180) * 0.00048 * 111320).toBeGreaterThan(span); // the long side is the other
  });

  it('with only its height or only its roof:height: an arch that high', () => {
    expect(buildingHeights(hangar({ height: '14' }))).toMatchObject({ wall: 0, roof: 14 });
    expect(buildingHeights(hangar({ 'roof:height': '9', 'building:levels': '1' }))).toMatchObject({ wall: 0, roof: 9 });
  });

  it('its roof:shape, or both heights, told: Simple 3D Buildings as tagged; a part is never an arch', () => {
    const flat = buildingTags(hangar({ 'roof:shape': 'flat', 'building:levels': '1' }));
    expect(flat[ARCHED_TAG]).toBeUndefined();
    expect(flat['roof:shape']).toBe('flat');
    // S3DB: no shape is flat, and a flat roof has no roof:height
    expect(buildingHeights(hangar({ height: '15', 'roof:height': '5' }))).toMatchObject({ wall: 15, roof: 0 });
    expect(buildingHeights(hangar({ height: '15', 'roof:height': '5', 'roof:shape': 'gabled' }))).toMatchObject({ wall: 10, roof: 5 });
    expect(buildingTags({ rings: [ring()], tags: { building: 'yes', 'building:part': 'hangar' } })[ARCHED_TAG]).toBeUndefined();
  });

  it("an arch's vault is the colour of its body", () => {
    const t = buildingTags(hangar({}));
    expect(roofRamp(t, 0.37, lat)).toBe(wallRamp(t, 0.37));
    expect(roofRamp(buildingTags(hangar({ 'roof:colour': '#aa0000' })), 0.37, lat)).not.toBe(wallRamp(t, 0.37));
  });

  // 40 × 20 m, ridge along x; edges: 0 north (z = 0), 1 east, 2 south, 3 west
  const box: [number, number][] = [[0, 0], [40, 0], [40, 20], [0, 20]];
  const ridge: [number, number] = [1, 0];
  const area = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

  it('the door wall faces the apron (the longest that does), else a taxiway, a road; else an end of the arch or the longest wall', () => {
    // apron east of it: the east end, arched or not
    expect(hangarDoorEdge(box, ridge, true, [area(40, -30, 120, 50)], [], [])).toBe(1);
    expect(hangarDoorEdge(box, ridge, false, [area(40, -30, 120, 50)], [], [])).toBe(1);
    // an apron round the south-east corner: both walls face it, the long south one wins
    expect(hangarDoorEdge(box, ridge, true, [area(10, 5, 120, 80)], [], [])).toBe(2);
    // no apron: a taxiway west, then a road north
    expect(hangarDoorEdge(box, ridge, true, [], [[[-30, -50], [-30, 80]]], [[[-50, -10], [90, -10]]])).toBe(3);
    expect(hangarDoorEdge(box, ridge, true, [], [], [[[-50, -10], [90, -10]]])).toBe(0);
    // nothing near: the arch's first end, the box's longest wall
    expect(hangarDoorEdge(box, ridge, true, [], [], [])).toBe(1);
    expect([0, 2]).toContain(hangarDoorEdge(box, ridge, false, [], [], []));
  });

  it('an arch turns its ridge square to the door wall', () => {
    // roof-shapes roofDirection: [sin r, -cos r]; the ridge is square to it, along the wall's normal
    for (const i of [0, 1, 2, 3]) {
      const r = (Number(archDirection(box, i)) * Math.PI) / 180;
      const d = [Math.sin(r), -Math.cos(r)];
      const p = box[i], q = box[(i + 1) % 4];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      expect(d[0] * (q[0] - p[0]) / len + d[1] * (q[1] - p[1]) / len).toBeCloseTo(1, 6);
    }
  });

  it("the arch's chords: the half ellipse at their ends, under it between them", () => {
    expect(roundProfile(0)).toBeCloseTo(1, 9);
    expect(roundProfile(1)).toBeCloseTo(0, 9);
    expect(roundProfile(0.5)).toBeCloseTo(Math.sqrt(0.75), 9);
    expect(roundProfile(0.6)).toBeLessThan(Math.sqrt(1 - 0.36));
  });

  it('a door and its frame fit under the chords, ARCH_GAP_M below them, for any span and height', () => {
    for (const span of [12, 22, 40, 52, 73]) {
      for (const arch of [6, 11, 16, 30]) {
        const width = span * HANGAR.ARCH_DOOR_W;
        const h = archDoorHeight(span, arch, width);
        expect(h).toBeLessThanOrEqual(arch * HANGAR.ARCH_DOOR_H + 1e-9);
        // the frame's outer top corner, and its middle
        const corner = (width / 2 + HANGAR.DOOR_FRAME_M) / (span / 2);
        expect(h + HANGAR.DOOR_FRAME_M + HANGAR.ARCH_GAP_M).toBeLessThanOrEqual(arch * roundProfile(corner) + 1e-9);
      }
    }
    // a low arch: the chords and the frame, not the share, set it
    expect(archDoorHeight(12, 3, 12 * HANGAR.ARCH_DOOR_W)).toBeLessThan(3 * HANGAR.ARCH_DOOR_H);
  });

  it('a wide hangar is no taller than ARCH_MAX_M (a flattened arch); a told height stands', () => {
    const wide: OsmBuilding = { rings: [rect(0.0006, 0.0003)], tags: { building: 'hangar' } }; // ~ 90 × 67 m
    expect(buildingHeights(wide)).toMatchObject({ wall: 0, roof: HANGAR.ARCH_MAX_M });
    expect(buildingHeights({ ...wide, tags: { building: 'hangar', height: '30' } }).roof).toBe(30);
  });

  it('the mesh: an arch as high as half its narrow side, its door end facing the apron, turned for it', () => {
    const c = [(b.west + b.east) / 2, lat];
    const apronEast: [number, number][] = [[c[0] + 0.00024, lat - 0.0006], [c[0] + 0.003, lat - 0.0006], [c[0] + 0.003, lat + 0.0006], [c[0] + 0.00024, lat + 0.0006]];
    const m = buildBuildingMesh({ tile: TILE, buildings: [hangar({})], sampleHeight: () => 100, aprons: [apronEast] });
    expect(Math.max(...ys(m))).toBeCloseTo(100 + span / 2, 0);
    // the door's faces (the small parts) look east (+x)
    let east = 0, other = 0;
    for (let i = m.coreVertexCount; i < m.vertexCount; i++) {
      if (m.vertices[i * 6 + 3] > 0.9) east++;
      else if (Math.abs(m.vertices[i * 6 + 4]) < 0.1) other++;
    }
    expect(east).toBeGreaterThan(0);
    expect(other).toBe(0);
    // an apron along its long north side: the arch turns, its door there, still half the narrow side high
    const apronNorth: [number, number][] = [[c[0] - 0.001, lat + 0.0001], [c[0] + 0.001, lat + 0.0001], [c[0] + 0.001, lat + 0.001], [c[0] - 0.001, lat + 0.001]];
    const t = buildBuildingMesh({ tile: TILE, buildings: [hangar({})], sampleHeight: () => 100, aprons: [apronNorth] });
    expect(Math.max(...ys(t))).toBeCloseTo(100 + span / 2, 0);
    let north = 0, rest = 0;
    for (let i = t.coreVertexCount; i < t.vertexCount; i++) {
      if (t.vertices[i * 6 + 5] < -0.9) north++;
      else if (Math.abs(t.vertices[i * 6 + 4]) < 0.1) rest++;
    }
    expect(north).toBeGreaterThan(0);
    expect(rest).toBe(0);
    // turned, the vault runs north-south: the top of the arch is over the whole north wall's middle line
    let ridgeLen = 0;
    const top = Math.max(...ys(t));
    const xs: number[] = [], zs: number[] = [];
    for (let i = 0; i < t.coreVertexCount; i++) if (t.vertices[i * 6 + 1] > top - 0.3) { xs.push(t.vertices[i * 6]); zs.push(t.vertices[i * 6 + 2]); }
    ridgeLen = Math.max(...zs) - Math.min(...zs);
    expect(ridgeLen).toBeGreaterThan(Math.max(...xs) - Math.min(...xs));
  });
});

describe('farm buildings', () => {
  const big = () => rect(); // ~ 63 × 67 m: over HIPPED_DEFAULT_MAX_AREA_M2
  const small = () => rect(0.0001, 0.00006);

  it('one storey under a gabled roof at any size: a barn of blank wall, the others a plinth and a floor', () => {
    for (const ring of [small(), big()]) {
      for (const building of ['barn', 'farm_auxiliary', 'cowshed', 'stable', 'sty']) {
        const b: OsmBuilding = { rings: [ring], tags: { building } };
        expect(buildingTags(b)['roof:shape']).toBe('gabled');
        const storey = building === 'barn' ? FARM.BARN_WALL_M : FACADE_ZONES.PLINTH_M + 3;
        expect(buildingHeights(b).wall).toBeCloseTo(storey + FACADE_ZONES.PITCHED_TECH_FLOOR_M);
        expect(buildingHeights(b).roof).toBeGreaterThan(0);
      }
    }
    // told shapes and levels stand
    expect(buildingTags({ rings: [small()], tags: { building: 'barn', 'roof:shape': 'flat' } })['roof:shape']).toBe('flat');
    expect(buildingHeights({ rings: [small()], tags: { building: 'cowshed', 'building:levels': '2', 'roof:shape': 'flat' } }).wall).toBeGreaterThan(6);
  });

  it('half of them are wooden when no material is told; a told material, other types and no seed: never', () => {
    let wooden = 0;
    const n = 400;
    for (let i = 0; i < n; i++) {
      const t = withDefaultTags({ building: 'barn' }, undefined, i / n + 0.0007);
      if (t['building:material'] === 'wood') wooden++;
      // the same seed, the same answer
      expect(withDefaultTags({ building: 'barn' }, undefined, i / n + 0.0007)['building:material']).toBe(t['building:material']);
    }
    expect(wooden / n).toBeGreaterThan(0.4);
    expect(wooden / n).toBeLessThan(0.6);
    for (let i = 0; i < 50; i++) {
      expect(withDefaultTags({ building: 'cowshed', 'building:material': 'brick' }, undefined, i / 50)['building:material']).toBe('brick');
      expect(withDefaultTags({ building: 'house' }, undefined, i / 50)['building:material']).toBeUndefined();
    }
    expect(withDefaultTags({ building: 'barn' }, undefined)['building:material']).toBeUndefined();
    // a wooden one is drawn as boards
    const seeds = Array.from({ length: 40 }, (_, i) => i / 40);
    expect(seeds.some((sd) => (wallRamp(withDefaultTags({ building: 'stable' }, undefined, sd), sd) & WOOD_FLAG) !== 0)).toBe(true);
  });

  it('a farmhouse is a house; a cabin one storey under a gabled roof; a static caravan low and flat', () => {
    expect(buildingTags({ rings: [small()], tags: { building: 'farm' } })['roof:shape']).toBe('hipped');
    const cabin: OsmBuilding = { rings: [small()], tags: { building: 'cabin' } };
    expect(buildingTags(cabin)['roof:shape']).toBe('gabled');
    expect(buildingHeights(cabin).wall).toBeCloseTo(3 + FACADE_ZONES.PITCHED_TECH_FLOOR_M);
    const caravan: OsmBuilding = { rings: [small()], tags: { building: 'static_caravan' } };
    expect(buildingTags(caravan)['roof:shape']).toBeUndefined();
    expect(buildingHeights(caravan)).toMatchObject({ wall: FARM.CARAVAN_WALL_M, roof: 0 });
  });
});

describe('standingOf', () => {
  // a slope rising 1 m a degree of longitude eastward (within a plinth's height)
  const slope = (lon: number) => 100 + lon;
  const west = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]] as [number, number][];
  const east = [[2, 0], [3, 0], [3, 1], [2, 1], [2, 0]] as [number, number][];

  it('a building on the ground under itself', () => {
    expect(standingOf({}, west, slope).base).toBeCloseTo(101, 6);
    expect(standingOf({}, east, slope).base).toBeCloseTo(103, 6);
  });

  it("the parts of one building on the ground they share, the plinth down to the lowest under either", () => {
    const tags = { [FOOTING_TAG]: '1.5,0.5' };
    const w = standingOf(tags, west, slope), e = standingOf(tags, east, slope);
    expect(w.base).toBeCloseTo(101.5, 6);
    expect(e.base).toBeCloseTo(101.5, 6);
    expect(w.low).toBeCloseTo(100, 6);
    expect(e.low).toBeCloseTo(101.5, 6);
  });
});
