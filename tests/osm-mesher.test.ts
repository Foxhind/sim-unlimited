import { describe, expect, it } from 'vitest';
import { flowRamp } from '../src/world/water-flow';
import { VEGETATION } from '../src/engine/grass';
import { APRON_ROAD_PAINT, CROSSWALK, ROAD_PAINT, ROAD_U_BASE, colour, rampGlowLevel, RAMP, snowy, TRACK_EDGE, withGlow, ZEBRA_WHITE, ZEBRA_YELLOW } from '../src/engine/palette';
import { enuToLatLon, gridLatLon, latLonToEnu, tileBounds, tileCenter, tileSizeMeters, type Tile } from '../src/world/geodesy';
import { buildOsmMesh, classifyLine, isTunnel, osmWidthM, SHOULDER_RAMP } from '../src/world/osm-mesher';
import { parseFilter } from '../src/world/osm-api';
import { osmFilter } from '../src/world/overpass';
import type { OsmTileData } from '../src/world/osm-types';
import { buildTerrainTin, tinLocator, tinSampler } from '../src/world/terrain-tin';
import { buildGroundCover, coverRamp, type GroundCover } from '../src/world/ground-cover';
import { buildSurfaceTin, type SurfaceTin } from '../src/world/surface-tin';
import { buildTerrainMesh, tinToWorld } from '../src/world/terrain-mesher';
import { AREA_KINDS, DEFAULT_AREA_STYLES, isLiveAreaRamp, LIVE_AREA_KIND_MASK, LIVE_AREA_KIND_SHIFT } from '../src/world/area-styles';
import { LANE_ARROW, TURN } from '../src/world/road-signs';
import { WINDOW_ATTR_FLOATS } from '../src/world/building-mesher';
import { TREE_STRIDE } from '../src/world/props-mesher';
import { classifyArea, LIT_ROAD_GLOW, UNLIT_ROAD_GLOW } from '../src/world/way-styles';
import { TUNNEL_OPENING_M } from '../src/world/road-tunnels';
import {
  areaOf, bordersOf, fnv, GRID as COVER_GRID, lattice, M as COVER_M, osmMeshOf, polygon, road as coverRoad, TILE as COVER_TILE, townFixture, vertexOfFace,
} from './roads-helpers';

const TILE: Tile = { z: 14, x: 8800, y: 5500 };

function squareRing(): [number, number][] {
  const b = tileBounds(TILE);
  const dx = (b.east - b.west) * 0.2;
  const dy = (b.north - b.south) * 0.2;
  const w = b.west + dx, e = b.east - dx, s = b.south + dy, n = b.north - dy;
  return [[w, s], [e, s], [e, n], [w, n], [w, s]];
}

function mesh(data: OsmTileData, sample: (lon: number, lat: number) => number, maxEdgeMeters?: number) {
  return buildOsmMesh({ tile: TILE, detail: 'full', data, sampleHeight: sample, maxEdgeMeters });
}

const flat = () => 100;

describe('buildOsmMesh', () => {
  it('emits interleaved pos+normal with one ramp per vertex', () => {
    const data: OsmTileData = { areas: [{ rings: [squareRing()], tags: { natural: 'scrub' } }], lines: [], points: [], buildings: [] };
    const m = mesh(data, flat);
    expect(m.vertexCount).toBeGreaterThan(0);
    expect(m.vertices.length).toBe(m.vertexCount * 6);
    expect(m.ramps.length).toBe(m.vertexCount);
    for (let i = 0; i < m.vertexCount; i++) expect(m.ramps[i]).toBe(snowy(RAMP.FOREST));
    // every face normal points up
    for (let i = 0; i < m.vertexCount; i++) expect(m.vertices[i * 6 + 4]).toBeGreaterThanOrEqual(0);
  });

  it('drapes non-water areas onto the DEM with a bias', () => {
    const data: OsmTileData = { areas: [{ rings: [squareRing()], tags: { landuse: 'farmland' } }], lines: [], points: [], buildings: [] };
    const m = mesh(data, () => 250, 50);
    for (let i = 0; i < m.vertexCount; i++) {
      expect(m.vertices[i * 6 + 1]).toBeCloseTo(250.6, 3);
      expect(m.ramps[i]).toBe(snowy(RAMP.FIELD));
    }
  });

  it('subdivides large triangles to follow varying terrain', () => {
    const data: OsmTileData = { areas: [{ rings: [squareRing()], tags: { natural: 'scrub' } }], lines: [], points: [], buildings: [] };
    const sample = (_lon: number, lat: number) => lat * 1000;
    const coarse = mesh(data, sample, 100000);
    const fine = mesh(data, sample, 40);
    expect(fine.vertexCount).toBeGreaterThan(coarse.vertexCount);
    const ys = new Set<number>();
    for (let i = 0; i < fine.vertexCount; i++) ys.add(Math.round(fine.vertices[i * 6 + 1]));
    expect(ys.size).toBeGreaterThan(1);
  });

  it('renders water as a flat plane at the boundary height', () => {
    const data: OsmTileData = { areas: [{ rings: [squareRing()], tags: { natural: 'water' } }], lines: [], points: [], buildings: [] };
    const all = mesh(data, () => 42, 40);
    expect(all.vertexCount).toBe(0); // water is a mesh of its own (drawn after the drape, no depth writes)
    const m = all.water;
    expect(m.vertexCount).toBeGreaterThan(0);
    for (let i = 0; i < m.vertexCount; i++) {
      expect(m.ramps[i]).toBe(RAMP.WATER);
      expect(m.vertices[i * 6 + 1]).toBeCloseTo(42.3, 3);
    }
  });

  it('keeps river direction in the water mesh, with roads over it in the road mesh', () => {
    const c = tileCenter(TILE);
    const b = tileBounds(TILE);
    const across = (tags: Record<string, string>) => ({
      points: [[b.west + (b.east - b.west) * 0.2, c.lat], [b.west + (b.east - b.west) * 0.8, c.lat]] as [number, number][], tags,
    });
    const data: OsmTileData = { areas: [], lines: [across({ waterway: 'river' }), across({ highway: 'primary' })], points: [], buildings: [] };
    const m = mesh(data, flat, 40);
    expect(m.vertexCount).toBe(0);
    expect(m.water.vertexCount).toBeGreaterThan(0);
    expect(new Set(m.water.ramps)).toEqual(new Set([flowRamp(1, 0)]));
    data.lines[0].points.reverse();
    expect(new Set(mesh(data, flat, 40).water.ramps)).toEqual(new Set([flowRamp(-1, 0)]));
    expect(m.roads.vertexCount).toBeGreaterThan(0);
    for (let i = 0; i < m.roads.vertexCount; i++) expect(m.roads.ramps[i]).not.toBe(RAMP.WATER);
  });

  it('builds a draped road ribbon wider than its centerline', () => {
    const c = tileCenter(TILE);
    const b = tileBounds(TILE);
    const data: OsmTileData = {
      areas: [],
      lines: [{ points: [[b.west + (b.east - b.west) * 0.2, c.lat], [b.west + (b.east - b.west) * 0.8, c.lat]], tags: { highway: 'primary' } }],
      points: [], buildings: [],
    };
    const all = mesh(data, flat, 40);
    expect(all.vertexCount).toBe(0); // roads are a mesh of their own (drawn near only)
    const m = all.roads;
    expect(m.vertexCount).toBeGreaterThan(0);
    expect(all.roadLines.length).toBeGreaterThan(0);
    // the ribbon (a primary road is street-lit: its ramps carry a glow level, its lamp poles share the mesh)
    const ribbon = [...Array(m.vertexCount).keys()].filter((i) => withGlow(m.ramps[i], 0) === RAMP.ASPHALT);
    expect(ribbon.length).toBeGreaterThan(0);
    for (const i of ribbon) expect(m.vertices[i * 6 + 1]).toBeCloseTo(101.4, 3);
    let minZ = Infinity, maxZ = -Infinity;
    for (const i of ribbon) {
      const z = m.vertices[i * 6 + 2];
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    expect(maxZ - minZ).toBeGreaterThanOrEqual(13); // primary road ~14 m wide
  });

  it('triangulates areas with holes', () => {
    const outer = squareRing();
    const b = tileBounds(TILE);
    const cx = (b.west + b.east) / 2, cy = (b.south + b.north) / 2;
    const d = (b.east - b.west) * 0.05;
    const hole: [number, number][] = [[cx - d, cy - d], [cx + d, cy - d], [cx + d, cy + d], [cx - d, cy + d], [cx - d, cy - d]];
    const data: OsmTileData = { areas: [{ rings: [outer, hole], tags: { natural: 'scrub' } }], lines: [], points: [], buildings: [] };
    const m = mesh(data, flat, 60);
    expect(m.vertexCount).toBeGreaterThan(0);
    for (let i = 0; i < m.vertexCount; i++) expect(m.ramps[i]).toBe(snowy(RAMP.FOREST));
  });

  it('skips landuse with no zone; draws the land zones and the floor of a wood', () => {
    const count = (tags: Record<string, string>) => {
      const data: OsmTileData = { areas: [{ rings: [squareRing()], tags }], lines: [], points: [], buildings: [] };
      return buildOsmMesh({ tile: TILE, detail: 'full', data, sampleHeight: flat }).vertexCount;
    };
    for (const tags of [{ landuse: 'military' }, { landuse: 'farmyard' }] as Record<string, string>[]) {
      expect(count(tags), JSON.stringify(tags)).toBe(0);
    }
    for (const tags of [{ natural: 'wood' }, { landuse: 'forest' }, { landuse: 'residential' }, { landuse: 'commercial' }, { landuse: 'meadow' }, { landuse: 'grass' }] as Record<string, string>[]) {
      expect(count(tags), JSON.stringify(tags)).toBeGreaterThan(0);
    }
  });

  it('returns an empty mesh for unclassifiable data', () => {
    const data: OsmTileData = { areas: [{ rings: [squareRing()], tags: { boundary: 'administrative' } }], lines: [], points: [], buildings: [] };
    const m = mesh(data, flat);
    expect(m.vertexCount).toBe(0);
  });
});

describe('areas on the terrain faces', () => {
  // creased relief: belts of 250 m cross the area, so the terrain bends inside every draped triangle
  const GRID = 32;
  const side = GRID + 1;
  const heights = Float32Array.from({ length: side * side }, (_, k) => {
    const i = k % side, j = Math.floor(k / side);
    return 600 + 500 * Math.sin(i / 5) * Math.cos(j / 4);
  });
  const tin = buildTerrainTin(TILE, GRID, heights);
  const surface = tinSampler(tin, TILE);
  const data: OsmTileData = { areas: [{ rings: [squareRing()], tags: { landuse: 'farmland' } }], lines: [], points: [], buildings: [] };
  const center = tileCenter(TILE);
  /** largest distance from a mesh to the terrain surface plus the bias, over vertices and face centres */
  const offSurface = (m: { vertices: Float32Array; vertexCount: number }, bias = 0.6): number => {
    let worst = 0;
    for (let v = 0; v < m.vertexCount; v += 3) {
      const p = [0, 1, 2].map((k) => [m.vertices[(v + k) * 6], m.vertices[(v + k) * 6 + 1], m.vertices[(v + k) * 6 + 2]]);
      const probes = [...p, [0, 1, 2].map((c) => (p[0][c] + p[1][c] + p[2][c]) / 3)];
      for (const [x, y, z] of probes) {
        const ll = enuToLatLon(center, x, -z, 0);
        worst = Math.max(worst, Math.abs(y - bias - surface(ll.lon, ll.lat)));
      }
    }
    return worst;
  };

  it('cut by the faces, every piece lies on the terrain; draped, the terrain crosses it', () => {
    const cut = buildOsmMesh({ tile: TILE, detail: 'full', data, sampleHeight: surface, tin });
    expect(cut.vertexCount).toBeGreaterThan(0);
    // the probe goes back through lat/lon, which costs decimetres on these slopes
    expect(offSurface(cut)).toBeLessThan(0.5);
    const draped = buildOsmMesh({ tile: TILE, detail: 'full', data, sampleHeight: surface });
    expect(offSurface(draped)).toBeGreaterThan(5);
  });

  it('a water area lies on the terrain faces, not on a plane at its highest shore point', () => {
    const lake: OsmTileData = { areas: [{ rings: [squareRing()], tags: { natural: 'water', water: 'canal' } }], lines: [], points: [], buildings: [] };
    const cut = buildOsmMesh({ tile: TILE, detail: 'full', data: lake, sampleHeight: surface, tin });
    expect(cut.vertexCount).toBe(0);
    expect(cut.water.vertexCount).toBeGreaterThan(0);
    for (let i = 0; i < cut.water.vertexCount; i++) expect(cut.water.ramps[i]).toBe(RAMP.WATER);
    expect(offSurface(cut.water, 0.3)).toBeLessThan(0.5);
  });

  it('covers the same ground as the area', () => {
    const cut = buildOsmMesh({ tile: TILE, detail: 'full', data, sampleHeight: surface, tin });
    let area = 0;
    for (let v = 0; v < cut.vertexCount; v += 3) {
      const [ax, az, bx, bz, cx, cz] = [0, 1, 2].flatMap((k) => [cut.vertices[(v + k) * 6], cut.vertices[(v + k) * 6 + 2]]);
      area += Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2;
    }
    const flatMesh = mesh(data, flat);
    let want = 0;
    for (let v = 0; v < flatMesh.vertexCount; v += 3) {
      const [ax, az, bx, bz, cx, cz] = [0, 1, 2].flatMap((k) => [flatMesh.vertices[(v + k) * 6], flatMesh.vertices[(v + k) * 6 + 2]]);
      want += Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2;
    }
    expect(area / want).toBeGreaterThan(0.999);
    expect(area / want).toBeLessThan(1.001);
  });

  const b = tileBounds(TILE);
  const road: OsmTileData = {
    areas: [],
    lines: [{
      points: [[b.west + (b.east - b.west) * 0.1, b.south + (b.north - b.south) * 0.3], [b.west + (b.east - b.west) * 0.9, b.south + (b.north - b.south) * 0.7]],
      tags: { highway: 'tertiary' }, // unlit: no lamp poles in the mesh
    }],
    points: [], buildings: [],
  };

  it('road ribbon cut by the faces lies on the terrain; draped, the terrain crosses it', () => {
    const cut = buildOsmMesh({ tile: TILE, detail: 'full', data: road, sampleHeight: surface, tin });
    expect(cut.roads.vertexCount).toBeGreaterThan(0);
    expect(offSurface(cut.roads, 1.4)).toBeLessThan(0.5);
    const draped = buildOsmMesh({ tile: TILE, detail: 'full', data: road, sampleHeight: surface });
    expect(offSurface(draped.roads, 1.4)).toBeGreaterThan(5);
  });

  it('far road lines lie on the terrain and follow the whole road', () => {
    const cut = buildOsmMesh({ tile: TILE, detail: 'full', data: road, sampleHeight: surface, tin });
    const l = cut.roadLines;
    expect(l.length % 8).toBe(0);
    expect(l.length / 8).toBeGreaterThan(10); // split at every face edge it crosses
    let worst = 0, length = 0;
    for (let k = 0; k < l.length; k += 8) {
      length += Math.hypot(l[k + 4] - l[k], l[k + 6] - l[k + 2]);
      for (const o of [0, 4]) {
        const p = [l[k + o], l[k + o + 1], l[k + o + 2]];
        const mid = [0, 1, 2].map((c) => (l[k + c] + l[k + 4 + c]) / 2);
        for (const [x, y, z] of [p, mid]) {
          const ll = enuToLatLon(center, x, -z, 0);
          worst = Math.max(worst, Math.abs(y - 1.4 - surface(ll.lon, ll.lat)));
        }
      }
    }
    expect(worst).toBeLessThan(0.5);
    const flatLines = buildOsmMesh({ tile: TILE, detail: 'full', data: road, sampleHeight: flat }).roadLines;
    let want = 0;
    for (let k = 0; k < flatLines.length; k += 8) want += Math.hypot(flatLines[k + 4] - flatLines[k], flatLines[k + 6] - flatLines[k + 2]);
    expect(length / want).toBeGreaterThan(0.999);
    expect(length / want).toBeLessThan(1.001);
  });
});

describe('road ribbons where ways meet and across tile borders', () => {
  const GRID = 16;
  const flatLattice = new Float32Array((GRID + 1) * (GRID + 1)).fill(100);
  const EAST: Tile = { z: TILE.z, x: TILE.x + 1, y: TILE.y };
  const tiles = [TILE, EAST].map((t) => {
    const tin = buildTerrainTin(t, GRID, flatLattice);
    return { tile: t, tin, surface: tinSampler(tin, t), center: tileCenter(t) };
  });
  /** the road meshes' triangles in lon/lat (both tiles), for point-in-triangle probes */
  const coverage = (data: OsmTileData, which = tiles) => {
    const tris: Array<[number, number][]> = [];
    for (const t of which) {
      const m = buildOsmMesh({ tile: t.tile, detail: 'full', data, sampleHeight: t.surface, tin: t.tin }).roads;
      for (let v = 0; v + 2 < m.vertexCount; v += 3) {
        tris.push([0, 1, 2].map((k) => {
          const ll = enuToLatLon(t.center, m.vertices[(v + k) * 6], -m.vertices[(v + k) * 6 + 2], 0);
          return [ll.lon, ll.lat] as [number, number];
        }));
      }
    }
    return (lon: number, lat: number) => tris.some(([a, b, c]) => {
      const s = (p: [number, number], q: [number, number]) => (q[0] - p[0]) * (lat - p[1]) - (q[1] - p[1]) * (lon - p[0]);
      const d1 = s(a, b), d2 = s(b, c), d3 = s(c, a);
      return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
    });
  };
  const b = tileBounds(TILE);
  const lonPerM = (b.east - b.west) / tileSizeMeters(TILE);
  const latPerM = lonPerM * Math.cos((tileCenter(TILE).lat * Math.PI) / 180);
  const HALF = 4.5; // tertiary: 9 m wide

  it('a road across a tile border is covered right up to the border from both sides', () => {
    // slanting across the east border, so square ends cut at the border would leave notches
    const mid = tileCenter(TILE).lat;
    const a: [number, number] = [b.east - 300 * lonPerM, mid - 150 * latPerM];
    const z: [number, number] = [b.east + 300 * lonPerM, mid + 150 * latPerM];
    const data: OsmTileData = { areas: [], lines: [{ points: [a, z], tags: { highway: 'tertiary' } }], points: [], buildings: [] };
    const covered = coverage(data);
    const len = Math.hypot(600, 300);
    const ux = 600 / len, uy = 300 / len;
    let missed = 0, n = 0;
    for (let along = -20; along <= 20; along += 1) {
      for (let across = -0.9 * HALF; across <= 0.9 * HALF; across += 0.9) {
        // metres from where the road crosses the border
        const x = ux * along - uy * across, y = uy * along + ux * across;
        n++;
        if (!covered(b.east + x * lonPerM, mid + y * latPerM)) missed++;
      }
    }
    expect(missed).toBe(0);
    expect(n).toBeGreaterThan(300);
  });

  it('two ways meeting at a right angle leave no wedge open outside the bend', () => {
    const c = tileCenter(TILE);
    const node: [number, number] = [c.lon, c.lat];
    const data: OsmTileData = {
      areas: [],
      lines: [
        { points: [[c.lon - 200 * lonPerM, c.lat], node], tags: { highway: 'tertiary' } },
        { points: [node, [c.lon, c.lat + 200 * latPerM]], tags: { highway: 'tertiary' } },
      ],
      points: [], buildings: [],
    };
    const covered = coverage(data, [tiles[0]]);
    // the outer corner of the bend is south-east of the node (probes off the mitre's seam at -45°,
    // which lies on the edge shared by the two ways' triangles)
    for (let deg = -87.5; deg <= -2.5; deg += 5) {
      const r = 0.9 * HALF;
      const x = Math.cos((deg * Math.PI) / 180) * r, y = Math.sin((deg * Math.PI) / 180) * r;
      expect(covered(c.lon + x * lonPerM, c.lat + y * latPerM)).toBe(true);
    }
  });
});

describe('line widths from OSM', () => {
  it('reads width in metres, feet and with units; ignores junk', () => {
    expect(osmWidthM('5')).toBe(5);
    expect(osmWidthM('5.5 m')).toBe(5.5);
    expect(osmWidthM('3,5')).toBe(3.5);
    expect(osmWidthM("12'")).toBeCloseTo(3.658, 3);
    expect(osmWidthM('12 ft')).toBeCloseTo(3.658, 3);
    expect(osmWidthM('4\'6"')).toBeCloseTo(1.372, 3);
    for (const junk of [undefined, '', 'wide', '0', '1000', '-3']) expect(osmWidthM(junk)).toBeUndefined();
  });

  /** ribbon width of a single west→east line on flat ground: the spread of its vertices north–south */
  const ribbonWidth = (tags: Record<string, string>) => {
    const c = tileCenter(TILE);
    const b = tileBounds(TILE);
    const data: OsmTileData = {
      areas: [], points: [], buildings: [],
      lines: [{ points: [[b.west + (b.east - b.west) * 0.2, c.lat], [b.west + (b.east - b.west) * 0.8, c.lat]], tags }],
    };
    const m = mesh(data, flat, 40);
    const out = tags.highway ? m.roads : m.water;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < out.vertexCount; i++) {
      lo = Math.min(lo, out.vertices[i * 6 + 2]);
      hi = Math.max(hi, out.vertices[i * 6 + 2]);
    }
    return out.vertexCount ? hi - lo : 0;
  };

  it('streams, brooks, ditches and drains are drawn as water, narrower than rivers', () => {
    const river = ribbonWidth({ waterway: 'river' });
    for (const ww of ['stream', 'brook', 'ditch', 'drain']) {
      const w = ribbonWidth({ waterway: ww });
      expect(w).toBeGreaterThan(1);
      expect(w).toBeLessThan(river / 4);
    }
    expect(ribbonWidth({ waterway: 'stream', tunnel: 'culvert' })).toBe(0);
  });

  it('a width tag sets the ribbon width of waterways and roads; lanes when a road has none', () => {
    expect(ribbonWidth({ waterway: 'stream', width: '6' })).toBeCloseTo(6, 1);
    expect(ribbonWidth({ waterway: 'river', width: '40 m' })).toBeCloseTo(40, 1);
    // unlit classes: a lit road's lamp poles stand beyond its edges in the same mesh
    expect(ribbonWidth({ highway: 'tertiary', width: '4' })).toBeCloseTo(4, 1);
    expect(ribbonWidth({ highway: 'tertiary', lanes: '4' })).toBeCloseTo(14, 1);
    expect(ribbonWidth({ highway: 'tertiary' })).toBeCloseTo(9, 1);
    expect(ribbonWidth({ highway: 'unclassified' })).toBeCloseTo(7, 1);
  });

  it('the full-detail query fetches the small waterways', () => {
    const sel = parseFilter(osmFilter('full'));
    const fetched = (v: string) => sel.some((s) => s.type === 'way' && s.clauses.some((c) => c.key === 'waterway' && c.re?.test(v)));
    for (const ww of ['river', 'riverbank', 'canal', 'stream', 'brook', 'ditch', 'drain']) expect(fetched(ww)).toBe(true);
    // dams and weirs too, for their bodies (dam-mesher), not as water
    expect(fetched('dam')).toBe(true);
    expect(fetched('lock_gate')).toBe(false);
  });
});

describe('tunnels', () => {
  const b = tileBounds(TILE);
  const center = tileCenter(TILE);
  const lat = (b.north + b.south) / 2;
  const lonA = b.west + (b.east - b.west) * 0.3, lonB = b.west + (b.east - b.west) * 0.7;
  const tags = { highway: 'trunk', tunnel: 'yes', layer: '-1', lit: 'yes', lanes: '2' };
  /** a ridge between the portals: 100 m outside, up to 400 m over the middle */
  const ridge = (lon: number) => 100 + (lon > lonA && lon < lonB ? 300 * Math.sin((Math.PI * (lon - lonA)) / (lonB - lonA)) : 0);
  const DARK = colour(16, 16, 18);
  const data = (lines: OsmTileData['lines']): OsmTileData => ({ areas: [], lines, points: [], buildings: [] });
  const xOf = (lon: number) => {
    const ll = enuToLatLon(center, 0, 0, 0);
    return ((lon - ll.lon) / (b.east - b.west)) * tileSizeMeters(TILE);
  };

  it('tunnel=yes is a tunnel; building_passage and tunnel=no are not', () => {
    expect(isTunnel({ highway: 'primary', tunnel: 'yes' })).toBe(true);
    expect(isTunnel({ railway: 'rail', tunnel: 'yes' })).toBe(true);
    expect(isTunnel({ highway: 'service', tunnel: 'building_passage' })).toBe(false);
    expect(isTunnel({ highway: 'primary', tunnel: 'no' })).toBe(false);
    expect(isTunnel({ waterway: 'stream', tunnel: 'culvert' })).toBe(false);
  });

  it('no ribbon, line or lamps over the hill: only a portal at each end, buried before the crest', () => {
    const m = mesh(data([{ points: [[lonA, lat], [lonB, lat]], tags }]), (lon) => ridge(lon));
    expect(m.roadLines.length).toBe(0);
    expect(m.lamps.length).toBe(0);
    expect(m.roads.vertexCount).toBeGreaterThan(0);
    const xa = xOf(lonA), xb = xOf(lonB);
    let dark = 0;
    for (let i = 0; i < m.roads.vertexCount; i++) {
      const x = m.roads.vertices[i * 6], y = m.roads.vertices[i * 6 + 1];
      // within a short tube of one of the mouths, never up on the ridge
      expect(Math.min(Math.abs(x - xa), Math.abs(x - xb))).toBeLessThan(60);
      expect(y).toBeLessThan(120);
      if (m.roads.ramps[i] === DARK) dark++;
    }
    expect(dark).toBeGreaterThan(0);
  });

  it('the dark opening faces out of the tunnel, back along the road', () => {
    const m = mesh(data([{ points: [[lonA, lat], [lonB, lat]], tags }]), (lon) => ridge(lon));
    const xa = xOf(lonA);
    let facing = 0;
    for (let i = 0; i < m.roads.vertexCount; i++) {
      if (m.roads.ramps[i] !== DARK || Math.abs(m.roads.vertices[i * 6] - xa) > 60) continue;
      // the western mouth looks west (-x); its reveal walls look sideways or down
      if (Math.abs(m.roads.vertices[i * 6 + 3]) > 0.5) { expect(m.roads.vertices[i * 6 + 3]).toBeLessThan(0); facing++; }
    }
    expect(facing).toBeGreaterThan(0);
  });

  it('lines an excavated entrance with an arch that recedes into the covered ground', () => {
    const approach = coverRoad({ highway: 'primary' }, [[4, 32], [28, 32]]);
    const tunnel = coverRoad({ ...approach.tags, tunnel: 'yes', layer: '-1' }, [[28, 32], [44, 32]]);
    const { opts, cover } = osmMeshOf(data([approach, tunnel]), flat);
    const mouth = opts.roads!.tunnels!.mouths.get(approach.points[1].join(','))!;
    const [lon, lat] = approach.points[1];
    const [x] = latLonToEnu(tileCenter(COVER_TILE), lat, lon, 0);
    const { roads } = buildOsmMesh({ ...opts, cover });
    const pointsWith = (ramp: number) => Array.from(roads.ramps).flatMap((r, i) =>
      r === ramp ? [[roads.vertices[i * 6], roads.vertices[i * 6 + 1]]] : []);
    const shell = pointsWith(snowy(colour(155, 151, 141)));
    const lining = pointsWith(colour(77, 75, 71));
    const dark = pointsWith(DARK).filter(([px]) => Math.abs(px - x) < 20);
    expect(mouth.cut).toBe(true);
    expect(Math.max(...shell.map(([px]) => px))).toBeGreaterThan(x + 4);
    expect(Math.max(...lining.map(([, h]) => h))).toBeCloseTo(mouth.floor + TUNNEL_OPENING_M, 3);
    expect(Math.min(...dark.map(([px]) => px))).toBeGreaterThan(Math.min(...lining.map(([px]) => px)) + 0.5);
    expect(Math.max(...dark.map(([px]) => px))).toBeLessThan(x + 2);
    expect(opts.sampleHeight(...tunnel.points[1])).toBeCloseTo(100, 3);
  });

  it('a tunnel split into two ways keeps two portals, none at the joint', () => {
    const mid = (lonA + lonB) / 2;
    const whole = mesh(data([{ points: [[lonA, lat], [mid, lat], [lonB, lat]], tags }]), (lon) => ridge(lon));
    const split = mesh(data([
      { points: [[lonA, lat], [mid, lat]], tags },
      { points: [[mid, lat], [lonB, lat]], tags },
    ]), (lon) => ridge(lon));
    expect(split.roads.vertexCount).toBe(whole.roads.vertexCount);
  });

  it('opens a garage tunnel only at an end served by a surface driveway', () => {
    const mid = (lonA + lonB) / 2;
    const drive = { highway: 'service', service: 'driveway' };
    const m = mesh(data([
      { points: [[lonA, lat], [mid, lat]], tags: drive },
      { points: [[mid, lat], [lonB, lat]], tags: { ...drive, tunnel: 'yes' } },
    ]), () => 100);
    const darkX = Array.from(m.roads.ramps).flatMap((ramp, i) => ramp === DARK ? [m.roads.vertices[i * 6]] : []);
    expect(darkX.length).toBeGreaterThan(0);
    expect(darkX.every((x) => Math.abs(x - xOf(mid)) < 4)).toBe(true);
  });

  it('uses a single opening for overlapping parallel subway portals', () => {
    const tags = { railway: 'subway' };
    const tracks = [32, 32 + 5 * COVER_M].map((y) => [
      coverRoad(tags, [[4, y], [28, y]]),
      coverRoad({ ...tags, tunnel: 'yes', layer: '-1' }, [[28, y], [44, y]]),
    ]);
    const openings = (lines: OsmTileData['lines']) => {
      const { opts, cover } = osmMeshOf(data(lines), flat);
      const { roads } = buildOsmMesh({ ...opts, cover });
      return Array.from(roads.ramps).flatMap((r, i) => r === DARK ? [roads.vertices[i * 6 + 2]] : []);
    };
    const one = openings(tracks[0]), both = openings(tracks.flat());
    expect(both.length).toBe(one.length);
    expect(Math.max(...both) - Math.min(...both)).toBeGreaterThan(11);
  });

  it("a portal outside the tile is the neighbour's", () => {
    const outside = b.east + (b.east - b.west) * 0.1;
    const m = mesh(data([{ points: [[lonB, lat], [outside, lat]], tags }]), () => 100);
    const xb = xOf(lonB);
    for (let i = 0; i < m.roads.vertexCount; i++) expect(Math.abs(m.roads.vertices[i * 6] - xb)).toBeLessThan(130);
  });

  it('under a road the tube stops short of it instead of rising over it', () => {
    const mid = (lonA + lonB) / 2;
    const dLat = (b.north - b.south) * 0.2;
    const short: OsmTileData['lines'] = [{ points: [[mid - 0.0002, lat], [mid + 0.0002, lat]], tags: { highway: 'tertiary', tunnel: 'yes', layer: '-1' } }];
    const road = { points: [[mid, lat - dLat], [mid, lat + dLat]] as [number, number][], tags: { highway: 'trunk', lanes: '2' } };
    const m = mesh(data([...short, road]), flat);
    // the trunk road's own ribbon (1.4 m over the ground) gives its line in the mesh's metres
    let sum = 0, n = 0;
    for (let i = 0; i < m.roads.vertexCount; i++) if (Math.abs(m.roads.vertices[i * 6 + 1] - 101.4) < 0.01 && m.roads.ramps[i] !== DARK) { sum += m.roads.vertices[i * 6]; n++; }
    const xm = sum / n;
    // its 3.5 m half plus the wall stay clear of the portals' geometry
    for (let i = 0; i < m.roads.vertexCount; i++) {
      // (its street lamps are HULL_DARK boxes beside it)
      if (m.roads.vertices[i * 6 + 1] > 101.5 && m.roads.ramps[i] !== RAMP.HULL_DARK) expect(Math.abs(m.roads.vertices[i * 6] - xm)).toBeGreaterThan(3.5 + 1.2 - 0.01);
    }
  });

  it('no portal where the road over the tunnel covers the mouth itself', () => {
    const dLon = (b.east - b.west) * 0.2;
    const tunnel = { points: [[lonA, lat - 0.0002], [lonA, lat + 0.0002]] as [number, number][], tags: { highway: 'tertiary', tunnel: 'yes' } };
    // a 20 m road 3 m off the northern mouth, crossing the tunnel
    const off = 0.0002 - 3 / 111_320;
    const road = { points: [[lonA - dLon, lat + off], [lonA + dLon, lat + off]] as [number, number][], tags: { highway: 'trunk', lit: 'no' } };
    const both = mesh(data([tunnel, road]), flat);
    const alone = mesh(data([tunnel]), flat);
    const darkOf = (m: typeof both) => Array.from(m.roads.ramps).filter((r) => r === DARK).length;
    // one mouth's worth of dark: the southern one; the northern is under the road
    expect(darkOf(alone)).toBeGreaterThan(0);
    expect(darkOf(both)).toBe(darkOf(alone) / 2);
  });

  it('no tube on the flat before a way the tunnel goes under (a railway on an embankment the DEM lacks)', () => {
    const dLon = (b.east - b.west) * 0.2;
    // a 44 m tunnel, a railway over it 12 m in from the northern mouth: within the tube's reach (22 m)
    const tunnel = { points: [[lonA, lat - 0.0002], [lonA, lat + 0.0002]] as [number, number][], tags: { railway: 'rail', tunnel: 'yes', layer: '-1' } };
    const off = 0.0002 - 12 / 111_320;
    const rail = { points: [[lonA - dLon, lat + off], [lonA + dLon, lat + off]] as [number, number][], tags: { railway: 'rail', layer: '1' } };
    const both = mesh(data([tunnel, rail]), flat);
    const alone = mesh(data([tunnel]), flat);
    const darkOf = (m: typeof both) => Array.from(m.roads.ramps).filter((r) => r === DARK).length;
    expect(darkOf(alone)).toBeGreaterThan(0);
    // the southern mouth keeps its portal (the railway is beyond its reach), the northern has none
    expect(darkOf(both)).toBe(darkOf(alone) / 2);
  });

  describe('a footway underpass is entered by a canopy over its stairs', () => {
    const CANOPY_ROOF = colour(84, 104, 122);
    const underpass = (hw: string): OsmTileData['lines'] => [{ points: [[lonA, lat], [lonA + 0.0004, lat]], tags: { highway: hw, tunnel: 'yes', layer: '-1' } }];

    it('a low box at each mouth, no arch tube, its opening dark and facing out', () => {
      for (const hw of ['steps', 'footway']) {
        const m = mesh(data(underpass(hw)), flat);
        const xa = xOf(lonA);
        let roof = 0, facing = 0;
        for (let i = 0; i < m.roads.vertexCount; i++) {
          const x = m.roads.vertices[i * 6], y = m.roads.vertices[i * 6 + 1];
          // no higher than a canopy on the roads' 1.4 m line (an arch would crown at 101.4 + 2.5 + 3.4 + 1.2)
          expect(y).toBeLessThan(101.4 + 2.6 + 0.3 + 0.01);
          if (m.roads.ramps[i] === CANOPY_ROOF) roof++;
          if (m.roads.ramps[i] === DARK && Math.abs(x - xa) < 10 && Math.abs(m.roads.vertices[i * 6 + 3]) > 0.5) { expect(m.roads.vertices[i * 6 + 3]).toBeLessThan(0); facing++; }
        }
        expect(roof).toBeGreaterThan(0);
        expect(facing).toBeGreaterThan(0);
      }
    });

    it('none on the carriageway: a mouth on a road just goes under it', () => {
      const dLat = (b.north - b.south) * 0.1;
      // a 4-lane road along the western mouth
      const road = { points: [[lonA, lat - dLat], [lonA, lat + dLat]] as [number, number][], tags: { highway: 'secondary', lanes: '4', lit: 'no' } };
      const m = mesh(data([...underpass('footway'), road]), flat);
      const xa = xOf(lonA);
      let near = 0, far = 0;
      for (let i = 0; i < m.roads.vertexCount; i++) {
        if (m.roads.ramps[i] !== CANOPY_ROOF) continue;
        if (Math.abs(m.roads.vertices[i * 6] - xa) < 12) near++; else far++;
      }
      expect(near).toBe(0);
      expect(far).toBeGreaterThan(0);
      expect(Array.from(m.roads.ramps).filter((r) => r === DARK).length).toBeGreaterThan(0);
    });

    it('none at a mapped pavilion: the building is the way in', () => {
      const d = 4 / 111_320;
      const pavilion: OsmTileData['buildings'] = [{ rings: [[[lonA - 2 * d, lat - d], [lonA, lat - d], [lonA, lat + d], [lonA - 2 * d, lat + d], [lonA - 2 * d, lat - d]]], tags: { building: 'yes' } }];
      const m = mesh({ ...data(underpass('steps')), buildings: pavilion }, flat);
      const xa = xOf(lonA);
      for (let i = 0; i < m.roads.vertexCount; i++) {
        if (m.roads.ramps[i] === CANOPY_ROOF || m.roads.ramps[i] === DARK) expect(Math.abs(m.roads.vertices[i * 6] - xa)).toBeGreaterThan(12);
      }
      expect(Array.from(m.roads.ramps).some((r) => r === CANOPY_ROOF)).toBe(true);
    });

    it('a footway into a hill keeps its portal', () => {
      // a 30 m hill over the middle of the way, rising steeply a metre past the western mouth
      const hill = (lon: number) => (lon > lonA + 0.00002 && lon < lonA + 0.00038 ? 130 : 100);
      const m = mesh(data(underpass('footway')), hill);
      expect(Array.from(m.roads.ramps).some((r) => r === CANOPY_ROOF)).toBe(false);
      expect(Array.from(m.roads.ramps).some((r) => r === DARK)).toBe(true);
    });
  });

  it('a building passage is still drawn as a road', () => {
    const m = mesh(data([{ points: [[lonA, lat], [lonB, lat]], tags: { highway: 'service', tunnel: 'building_passage' } }]), flat);
    expect(m.roadLines.length).toBeGreaterThan(0);
    for (let i = 0; i < m.roads.vertexCount; i++) expect(m.roads.ramps[i]).not.toBe(DARK);
  });
});

/** a sloping, rolling relief over metres east and south of the tile's north-west corner */
const rolling = (x: number, y: number) => 200 + 30 * Math.sin(x / 60) * Math.cos(y / 80) - y / 30;

/** the town of roads-helpers with a tertiary bridged over its river and a helipad */
function bridgedTown(residential?: Record<string, string>) {
  const d = townFixture(residential);
  d.lines.push(
    coverRoad({ highway: 'tertiary', name: 'west' }, [[4.2, 50.1], [15.9, 50.1]]),
    coverRoad({ highway: 'tertiary', bridge: 'yes', layer: '1', name: 'bridge' }, [[15.9, 50.1], [19.7, 50.1]]),
    coverRoad({ highway: 'tertiary', name: 'east' }, [[19.7, 50.1], [30.3, 50.1]]),
  );
  const ll = gridLatLon(COVER_TILE, 40.3, 9.7, COVER_GRID);
  d.points.push({ at: [ll.lon, ll.lat], tags: { aeroway: 'helipad' } });
  return d;
}

/** digests of every array of an OSM mesh */
function digest(m: ReturnType<typeof buildOsmMesh>): number[] {
  return [
    m.vertexCount, fnv(m.vertices), fnv(m.ramps), m.roads.vertexCount, fnv(m.roads.vertices), fnv(m.roads.ramps), fnv(m.roadAttrs),
    m.water.vertexCount, fnv(m.water.vertices), fnv(m.water.ramps), m.bridges.vertexCount, fnv(m.bridges.vertices), fnv(m.bridges.ramps),
    fnv(m.roadLines), fnv(m.pitchLines), fnv(m.lamps), fnv(m.lampPosts),
  ];
}

/**
 * The largest distance of a mesh's vertices from the TIN vertex each stands on (Infinity when one
 * stands on none): a vertex is the TIN's own, at its height (water and below at 0 m), lifted by nothing
 */
function maxLiftOverTin(m: { vertices: Float32Array; vertexCount: number }, tin: SurfaceTin): number {
  const c = tileCenter(COVER_TILE);
  const at = new Map<string, number[]>();
  const key = (x: number, z: number) => `${Math.round(x * 100)},${Math.round(z * 100)}`;
  tin.vx.forEach((vx, k) => {
    const ll = gridLatLon(COVER_TILE, vx, tin.vy[k], tin.grid);
    const [e, n] = latLonToEnu(c, ll.lat, ll.lon, 0);
    const kk = key(e, -n);
    at.set(kk, [...(at.get(kk) ?? []), Math.max(0, tin.vh[k])]);
  });
  let worst = 0;
  for (let i = 0; i < m.vertexCount; i++) {
    const x = m.vertices[i * 6], y = m.vertices[i * 6 + 1], z = m.vertices[i * 6 + 2];
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const h of at.get(`${Math.round(x * 100) + dx},${Math.round(z * 100) + dz}`) ?? []) best = Math.min(best, Math.abs(y - h));
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

/** the largest distance of a mesh's vertices from the ground under them (`sampleHeight`: the TIN's faces) */
function maxOffTin(m: { vertices: Float32Array; vertexCount: number }, sampleHeight: (lon: number, lat: number) => number): number {
  const c = tileCenter(COVER_TILE);
  let worst = 0;
  for (let i = 0; i < m.vertexCount; i++) {
    const ll = enuToLatLon(c, m.vertices[i * 6], -m.vertices[i * 6 + 2], 0);
    worst = Math.max(worst, Math.abs(m.vertices[i * 6 + 1] - sampleHeight(ll.lon, ll.lat)));
  }
  return worst;
}

/** the area of a mesh's triangles in plan, m² */
function planArea(m: { vertices: Float32Array; vertexCount: number }): number {
  let sum = 0;
  for (let i = 0; i + 2 < m.vertexCount; i += 3) {
    const [ax, az, bx, bz, cx, cz] = [m.vertices[i * 6], m.vertices[i * 6 + 2], m.vertices[i * 6 + 6], m.vertices[i * 6 + 8], m.vertices[i * 6 + 12], m.vertices[i * 6 + 14]];
    sum += Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2;
  }
  return sum;
}

/** a street with its shoulders, a footway across it and a railway across both, and a park */
function looseTown() {
  return {
    lines: [
      coverRoad({ highway: 'residential', name: 'street' }, [[4.3, 20.2], [60.1, 22.7]]),
      coverRoad({ highway: 'footway', name: 'footway' }, [[30.2, 12.1], [31.4, 30.3]]),
      coverRoad({ railway: 'rail', name: 'railway' }, [[45.3, 10.2], [46.1, 33.8]]),
    ],
    areas: [areaOf({ leisure: 'park' }, polygon(30.2, 21.4, 8.1, 9, 0.2))],
    points: [],
  };
}

/** how many TIN faces have a cover of one of `kinds` */
const facesOf = (tin: SurfaceTin, cover: GroundCover, kinds: string[]) =>
  Array.from(tin.cover!).filter((s) => s >= 0 && kinds.includes(cover.shapes[s].kind)).length;

describe('roads and water as the terrain’s own faces', () => {
  it('draws the road faces on the terrain’s own vertices, lifted by nothing', () => {
    const { opts, tin, cover } = osmMeshOf(townFixture(), rolling);
    expect(tin.loose).toBeUndefined();
    const m = buildOsmMesh({ ...opts, cover });
    // The crossings, junction shoulders and independent track ribbons are overlays.
    const overlay = new Set(cover.shapes.filter((s) => s.overlay).map((s) => coverRamp(s, DEFAULT_AREA_STYLES, undefined)));
    const rails = (v: number) => m.roadAttrs[v * WINDOW_ATTR_FLOATS + 2] === TRACK_EDGE && m.roadAttrs[v * WINDOW_ATTR_FLOATS + 3] === 1;
    const over = (v: number) => overlay.has(m.roads.ramps[v]) || m.roadAttrs[v * WINDOW_ATTR_FLOATS + 2] === TRACK_EDGE;
    let n = 0, band = 0;
    for (let v = 0; v < m.roads.vertexCount; v++) {
      if (over(v)) n++;
      if (rails(v)) band++;
    }
    expect(band).toBeGreaterThan(0);
    expect(m.roads.vertexCount - n).toBe(3 * facesOf(tin, cover, ['carriageway', 'runway']));
    expect(m.roads.vertexCount).toBeGreaterThan(0);
    // the faces on the TIN's own vertices (the overlay cut by the faces under it: on them, not on their corners)
    const own = m.roads.vertices.filter((_, k) => !over(Math.floor(k / 6)));
    expect(maxLiftOverTin({ vertices: own, vertexCount: own.length / 6 }, tin)).toBeLessThan(1e-4);
    expect(m.roadAttrs.length).toBe(m.roads.vertexCount * WINDOW_ATTR_FLOATS);
  });

  it('colours a road face as coverRamp does: the street-lit glow and the unlit one', () => {
    const { opts, tin, cover } = osmMeshOf(townFixture(), rolling);
    const m = buildOsmMesh({ ...opts, cover });
    const glows = new Set<number>();
    tin.tris.forEach((_, f) => {
      const s = tin.cover![f];
      if (s < 0 || cover.shapes[s].kind !== 'carriageway') return;
      const v = vertexOfFace(m.roads, tin, f);
      expect(v).toBeGreaterThanOrEqual(0);
      for (let k = 0; k < 3; k++) expect(m.roads.ramps[v + k]).toBe(coverRamp(cover.shapes[s], DEFAULT_AREA_STYLES, undefined));
      glows.add(rampGlowLevel(m.roads.ramps[v]));
    });
    expect([...glows].sort()).toEqual([LIT_ROAD_GLOW, UNLIT_ROAD_GLOW].sort());
  });

  it('draws a bridge the levels leave on the ground as faces, no ribbon over them', () => {
    // a taxiway bridge and an aqueduct: road-levels lifts neither (a road bridge it always does)
    const d = { lines: [coverRoad({ aeroway: 'taxiway', bridge: 'yes', marking: 'no' }, [[10.3, 20.2], [54.1, 21.7]]), coverRoad({ waterway: 'canal', bridge: 'aqueduct' }, [[10.2, 44.3], [54.4, 43.1]])], areas: [], points: [] };
    const withRoads = osmMeshOf(d, rolling);
    const plainCover = buildGroundCover(COVER_TILE, COVER_GRID, d);
    const plainTin = buildSurfaceTin(COVER_TILE, COVER_GRID, lattice(rolling), { borders: bordersOf(rolling), cover: plainCover });
    const plain = { opts: { ...withRoads.opts, roads: undefined, tin: plainTin, sampleHeight: tinSampler(plainTin, COVER_TILE) }, tin: plainTin, cover: plainCover };
    for (const { opts, tin, cover } of [withRoads, plain]) {
      const m = buildOsmMesh({ ...opts, cover });
      expect(m.vertexCount).toBe(0);
      expect(m.roads.vertexCount).toBe(0);
      expect(facesOf(tin, cover, ['runway'])).toBeGreaterThan(0);
      expect(m.water.vertexCount).toBe(3 * facesOf(tin, cover, ['water']));
      expect(m.water.vertexCount).toBeGreaterThan(0);
      expect(maxLiftOverTin(m.water, tin)).toBeLessThan(1e-4);
      expect(m.bridges.vertexCount).toBe(0);
    }
  });

  it('draws service route paint on the shared apron and taxiway pavement', () => {
    const service = coverRoad({ highway: 'service' }, [[14, 30], [55, 30]]);
    const taxiway = coverRoad({ aeroway: 'taxiway', marking: 'no' }, [[30, 18], [30, 43]]);
    const apron = areaOf({ aeroway: 'apron' }, [[20, 20], [45, 20], [45, 40], [20, 40]]);
    const { opts, tin, cover } = osmMeshOf({ lines: [service, taxiway], areas: [apron], points: [] }, flat);
    const { roads, roadDepthLevels } = buildOsmMesh({ ...opts, cover });
    const terrain = buildTerrainMesh({ tile: COVER_TILE, grid: COVER_GRID, heights: lattice(flat), surface: tin, cover });
    expect(cover.shapes[cover.locate(25, 30)].kind).toBe('aeroArea');
    expect(cover.shapes[cover.locate(30, 30)].kind).toBe('runway');
    expect(cover.shapes[cover.locate(16, 30)].kind).toBe('carriageway');
    expect(terrain.nearCount! / 3).toBeGreaterThan(facesOf(tin, cover, ['runway', 'aeroArea']));
    const paint = roadDepthLevels.filter((_, i) => roads.ramps[i] === ZEBRA_WHITE);
    expect(paint.length).toBeGreaterThan(0);
    expect(paint.every((level) => level > 0)).toBe(true);
  });

  it('stops all apron service-route markings at a shared junction', () => {
    const service = { highway: 'service' };
    const lines = [
      coverRoad(service, [[24, 32], [32, 32], [40, 32]]),
      coverRoad(service, [[32, 24], [32, 32]]),
      coverRoad(service, [[32, 32], [32, 40]]),
    ];
    const apron = areaOf({ aeroway: 'apron' }, [[20, 20], [44, 20], [44, 44], [20, 44]]);
    const { opts, cover } = osmMeshOf({ lines, areas: [apron], points: [] }, flat);
    const { roads, roadAttrs } = buildOsmMesh({ ...opts, cover });
    const node = gridLatLon(COVER_TILE, 32, 32, COVER_GRID);
    const [east, north] = latLonToEnu(tileCenter(COVER_TILE), node.lat, node.lon, 0);
    const approaches = new Set<string>();
    for (let i = 0; i < roads.vertexCount; i += 3) {
      if (roadAttrs[i * WINDOW_ATTR_FLOATS + 2] !== APRON_ROAD_PAINT.EDGE) continue;
      const x = [0, 1, 2].map((k) => roads.vertices[(i + k) * 6] - east);
      const z = [0, 1, 2].map((k) => roads.vertices[(i + k) * 6 + 2] + north);
      if (x.every((v) => v > 3.4)) approaches.add('east');
      else if (x.every((v) => v < -3.4)) approaches.add('west');
      else if (z.every((v) => v > 3.4)) approaches.add('south');
      else if (z.every((v) => v < -3.4)) approaches.add('north');
      else throw new Error('Paint triangle enters the junction');
    }
    expect(approaches).toEqual(new Set(['east', 'west', 'north', 'south']));
  });

  it.each(['secondary', 'service'])('keeps road and stripe coordinates across clipped %s crossings', highway => {
    const street = coverRoad({ highway, width: '11' }, [[32, 54], [32, 32], [32, 10]]);
    const walk = coverRoad({ highway: 'footway', footway: 'crossing', crossing: 'marked' }, [[28, 32], [32, 32], [38, 32]]);
    const { opts, cover } = osmMeshOf({ lines: [street, walk], areas: [], points: [] }, flat);
    const { roads, roadAttrs } = buildOsmMesh({ ...opts, cover });
    for (const paint of [ZEBRA_WHITE, ZEBRA_YELLOW]) {
      const along: number[] = [], across: number[] = [];
      roads.ramps.forEach((ramp, i) => {
        if (ramp !== paint) return;
        const k = i * WINDOW_ATTR_FLOATS;
        const marked = highway === 'secondary';
        expect(Math.abs(roadAttrs[k]) >= ROAD_U_BASE).toBe(marked);
        expect(roadAttrs[k + 2]).toBe(ROAD_PAINT.EDGE + (marked ? 2 : 0) * ROAD_PAINT.LANE_STEP + 44);
        along.push(roadAttrs[k + 3]);
        across.push(roadAttrs[k + 4]);
      });
      expect(Math.min(...along)).toBeCloseTo(-CROSSWALK.LENGTH_M / 2);
      expect(Math.max(...along)).toBeCloseTo(CROSSWALK.LENGTH_M / 2);
      expect(Math.min(...across)).toBeCloseTo(-CROSSWALK.WIDTH_M / 2);
      expect(Math.max(...across)).toBeCloseTo(CROSSWALK.WIDTH_M / 2);
    }
  });

  it('preserves the turn mask and a continuous paint frame across arrow heads and shafts', () => {
    const lines = [
      coverRoad({ highway: 'secondary', width: '11', lanes: '3', oneway: 'yes', 'turn:lanes': 'left|through|through;right' }, [[32, 54], [32, 32]]),
      coverRoad({ highway: 'secondary' }, [[8, 32], [32, 32], [56, 32]]),
    ];
    const { opts, cover } = osmMeshOf({ lines, areas: [], points: [] }, rolling);
    const { roads, roadAttrs } = buildOsmMesh({ ...opts, cover });
    const turns = new Set<number>();
    roads.ramps.forEach((ramp, i) => {
      if (ramp !== ZEBRA_WHITE) return;
      const k = i * WINDOW_ATTR_FLOATS;
      expect(roadAttrs[k + 2]).toBe(ROAD_PAINT.EDGE + 3 * ROAD_PAINT.LANE_STEP + 44);
      const turn = Math.round(roadAttrs[k + 4] / ROAD_PAINT.TURN_STEP);
      turns.add(turn);
      const x = roadAttrs[k + 4] - turn * ROAD_PAINT.TURN_STEP;
      const centre = turn === TURN.LEFT ? -11 / 3 : turn === TURN.THROUGH ? 0 : 11 / 3;
      expect(x + centre).toBeCloseTo(roads.vertices[i * 6]);
      expect(roadAttrs[k + 3]).toBeGreaterThanOrEqual(-0.005);
      expect(roadAttrs[k + 3]).toBeLessThanOrEqual(LANE_ARROW.LENGTH + 0.005);
    });
    expect(turns).toEqual(new Set([TURN.LEFT, TURN.THROUGH, TURN.THROUGH | TURN.RIGHT]));
  });

  it('drapes runway and taxiway paint at a depth level above the pavement', () => {
    const lines = [
      coverRoad({ aeroway: 'runway', surface: 'asphalt', width: '45' }, [[5, 30], [60, 30]]),
      coverRoad({ aeroway: 'taxiway', surface: 'concrete', width: '23' }, [[15, 30], [15, 45], [25, 50]]),
    ];
    const { opts, cover } = osmMeshOf({ lines, areas: [], points: [] }, rolling);
    const { roads, roadDepthLevels, roadAttrs } = buildOsmMesh({ ...opts, cover });
    expect(roadAttrs.some((v, i) => i % WINDOW_ATTR_FLOATS === 2 && v >= ROAD_PAINT.EDGE)).toBe(false);
    for (const paint of [ZEBRA_WHITE, ZEBRA_YELLOW]) {
      const levels = roadDepthLevels.filter((_, i) => roads.ramps[i] === paint);
      expect(levels.length).toBeGreaterThan(0);
      expect(levels.every((level) => level > 0)).toBe(true);
    }
    expect(maxOffTin(roads, opts.sampleHeight)).toBeLessThan(2e-4);
  });

  it('far (detail large) the cover is not used: the mesh of today', () => {
    const { opts, cover } = osmMeshOf(bridgedTown(), rolling);
    const far = { ...opts, detail: 'large' as const };
    expect(digest(buildOsmMesh({ ...far, cover }))).toEqual(digest(buildOsmMesh(far)));
  });

  it('draws the water faces on the terrain’s own vertices into the water mesh', () => {
    const { opts, tin, cover } = osmMeshOf(townFixture(), rolling);
    const m = buildOsmMesh({ ...opts, cover });
    expect(m.water.vertexCount).toBe(3 * facesOf(tin, cover, ['water']));
    expect(m.water.vertexCount).toBeGreaterThan(0);
    expect(maxLiftOverTin(m.water, tin)).toBeLessThan(1e-4);
    // The pond is still and the river turns from northeast to northwest.
    expect(new Set(m.water.ramps)).toEqual(new Set([RAMP.WATER, flowRamp(7.8, -16.2), flowRamp(-11.9, -10.2)]));
  });

  it('draws no area, helipad or pitch line over the cover: the terrain does', () => {
    const { opts, cover } = osmMeshOf(bridgedTown(), rolling);
    const m = buildOsmMesh({ ...opts, cover });
    expect(m.vertexCount).toBe(0);
    expect(m.pitchLines.length).toBe(0);
    const draped = buildOsmMesh(opts);
    // Keep the four pitch floodlights and omit the single street lamp on the junction.
    expect(m.lampPosts.subarray(0, 4 * TREE_STRIDE)).toEqual(draped.lampPosts.subarray(0, 4 * TREE_STRIDE));
    expect(m.lampPosts.length).toBe(draped.lampPosts.length - TREE_STRIDE);
    expect(m.lamps.length).toBe(draped.lamps.length - 4);
  });

  it('still draws a road the budget dropped as a ribbon, lying on the ground’s faces, lifted by nothing', () => {
    const { opts, tin, cover } = osmMeshOf(looseTown(), rolling, 0, false);
    for (const l of looseTown().lines) expect([...tin.loose!].some((d) => d.tags.name === l.tags.name)).toBe(true);
    const m = buildOsmMesh({ ...opts, cover }), ribbon = buildOsmMesh(opts);
    expect(m.roads.vertexCount).toBeGreaterThan(0);
    expect(m.roads.vertexCount).toBe(ribbon.roads.vertexCount);
    for (let i = 0; i < m.roads.vertexCount; i++) {
      expect(m.roads.vertices[i * 6]).toBe(ribbon.roads.vertices[i * 6]);
      expect(m.roads.vertices[i * 6 + 2]).toBe(ribbon.roads.vertices[i * 6 + 2]);
    }
    expect(maxOffTin(ribbon.roads, opts.sampleHeight)).toBeGreaterThan(0.9);
    expect(maxOffTin(m.roads, opts.sampleHeight)).toBeLessThan(2e-4);
    expect(Array.from(m.roadAttrs)).toEqual(Array.from(ribbon.roadAttrs));
    expect(m.railGround.length).toBeGreaterThan(0);
    expect(maxOffTin({ vertices: m.railGround, vertexCount: m.railGround.length / 6 }, opts.sampleHeight)).toBeLessThan(2e-4);
    // and the park the budget dropped with them: the rest of the drape, on the faces, the same area as today's
    const park = m;
    expect(maxOffTin(park, opts.sampleHeight)).toBeLessThan(1e-4);
    // what of it the faces wholly in it do not carry already (the terrain's): with them, today's area
    const { wx, wz } = tinToWorld(COVER_TILE, COVER_GRID, tin.vx, tin.vy), si = cover.shapes.findIndex((sh) => sh.kind === 'area');
    const own = tin.tris.reduce((sum, t, f) => sum + (tin.cover![f] === si ? Math.abs((wx[t.b] - wx[t.a]) * (wz[t.c] - wz[t.a]) - (wx[t.c] - wx[t.a]) * (wz[t.b] - wz[t.a])) / 2 : 0), 0);
    expect(tin.looseShapes?.map((i) => cover.shapes[i].kind)).toEqual(['railZone', 'area']);
    expect(own).toBeGreaterThan(10000);
    expect(planArea(park)).toBeGreaterThan(10000);
    expect(planArea(park) + own).toBeCloseTo(planArea(ribbon), 0);
  });

  it('keeps vegetation on small clipped parks and woods but leaves paving bare', () => {
    const park = areaOf({ leisure: 'park' }, polygon(30, 21, 1.3, 9, 0.2));
    const wood = areaOf({ natural: 'wood' }, polygon(38, 21, 1.1, 7, 0.4));
    const paved = areaOf({ amenity: 'parking', surface: 'asphalt' }, polygon(30, 21, 0.5, 6, 0));
    const { opts, tin, cover } = osmMeshOf({ lines: [], areas: [park, wood, paved], points: [] }, flat, 0, false);
    const mesh = buildOsmMesh({ ...opts, faceColor: undefined, cover });
    expect(mesh.cropRows).toBeUndefined();
    expect(mesh.vegetation).toHaveLength(mesh.vertexCount);
    for (const [area, plants] of [[park, VEGETATION.grass], [wood, VEGETATION.woodland], [paved, VEGETATION.none]] as const) {
      const index = cover.shapes.findIndex((s) => s.source === area);
      expect(tin.looseShapes).toContain(index);
      const ramp = coverRamp(cover.shapes[index], DEFAULT_AREA_STYLES, undefined);
      const vertices = mesh.vegetation!.filter((_, v) => mesh.ramps[v] === ramp);
      expect(vertices.length).toBeGreaterThan(0);
      expect(new Set(vertices)).toEqual(new Set([plants]));
    }
  });

  it('a lawn in a park, both dropped: each shape a depth level of its own on a face, every piece on it lit by the face', () => {
    // a park and a meadow in it, both smaller than the faces under them, of one rank of cover (areas), the TIN's budget dropping both
    const d = {
      lines: [],
      areas: [areaOf({ leisure: 'park' }, polygon(30.2, 21.4, 1.3, 9, 0.2)), areaOf({ landuse: 'meadow' }, polygon(30.4, 21.2, 0.6, 7, 0.4))],
      points: [],
    };
    const { opts, tin, cover } = osmMeshOf(d, rolling, 0);
    // and their transition belts (the junior cover: the faces under the two, as at 14/8186/5448)
    expect(tin.looseShapes!.length).toBeGreaterThanOrEqual(2);
    // each in its style's colour (no imagery to filter: the two told apart)
    const m = buildOsmMesh({ ...opts, faceColor: undefined, cover });
    const park = classifyArea({ leisure: 'park' }, DEFAULT_AREA_STYLES)!.ramp, wood = classifyArea({ landuse: 'meadow' }, DEFAULT_AREA_STYLES)!.ramp;
    expect(park).not.toBe(wood);
    const locate = tinLocator(tin, COVER_TILE), c = tileCenter(COVER_TILE);
    /** per TIN face: the levels of each colour's pieces on it, and the normals of all of them */
    const byFace = new Map<number, { levels: Map<number, Set<number>>; normals: Set<string> }>();
    for (let i = 0; i < m.vertexCount; i += 3) {
      if (!m.depthLevels[i]) continue;
      const at = (k: number) => (m.vertices[i * 6 + k] + m.vertices[i * 6 + 6 + k] + m.vertices[i * 6 + 12 + k]) / 3;
      const ll = enuToLatLon(c, at(0), -at(2), 0), f = locate(ll.lon, ll.lat)!.tri;
      const e = byFace.get(f) ?? { levels: new Map(), normals: new Set() };
      byFace.set(f, e);
      const ramp = m.ramps[i] & 0xffffff;
      const set = e.levels.get(ramp) ?? new Set();
      set.add(m.depthLevels[i]);
      e.levels.set(ramp, set);
      e.normals.add([3, 4, 5].map((k) => m.vertices[i * 6 + k].toFixed(6)).join());
    }
    let both = 0;
    for (const { levels, normals } of byFace.values()) {
      expect(normals.size).toBe(1);
      const p = levels.get(park & 0xffffff), w = levels.get(wood & 0xffffff);
      if (!p || !w) continue;
      both++;
      // never one level for the two: the meadow's pieces apart from the park's
      for (const l of w) expect(p.has(l)).toBe(false);
    }
    expect(both).toBeGreaterThan(0);
  });

  it('keeps the base colour and area kind on loose shapes in the editor mesh', () => {
    const data = {
      lines: [],
      areas: [areaOf({ leisure: 'park' }, polygon(30.2, 21.4, 1.3, 9, 0.2)), areaOf({ landuse: 'meadow' }, polygon(30.4, 21.2, 0.6, 7, 0.4))],
      points: [],
    };
    const { opts, cover } = osmMeshOf(data, rolling, 0);
    const base = colour(90, 120, 60);
    const baked = buildOsmMesh({ ...opts, cover, faceColor: () => base });
    const live = buildOsmMesh({ ...opts, cover, faceColor: () => base, liveAreaColours: true });
    expect(live.vertices).toEqual(baked.vertices);
    expect(live.depthLevels).toEqual(baked.depthLevels);
    const ramps = live.ramps.filter(isLiveAreaRamp);
    expect(ramps.every((r) => (r & 0xffffff) === base)).toBe(true);
    const kinds = new Set(ramps.map((r) => (r >>> LIVE_AREA_KIND_SHIFT) & LIVE_AREA_KIND_MASK));
    expect(kinds).toEqual(new Set(['park', 'meadow'].map((kind) => AREA_KINDS.findIndex((area) => area.kind === kind))));
  });

  it('orders the dropped ways’ ribbons by depth levels, as their heights did: shoulder under carriageway, junior under senior', () => {
    const { opts, cover } = osmMeshOf(looseTown(), rolling, 0, false);
    const m = buildOsmMesh({ ...opts, cover });
    expect(m.roadDepthLevels.length).toBe(m.roads.vertexCount);
    expect(m.depthLevels.length).toBe(m.vertexCount);
    const { tin } = osmMeshOf(looseTown(), rolling, 0, false);
    const locate = tinLocator(tin, COVER_TILE), c = tileCenter(COVER_TILE);
    /** per TIN face, the lowest and the highest level of a mesh's triangles of one colour on it (by their centres) */
    const levelsOf = (mesh: { vertices: Float32Array; ramps: Uint32Array }, levels: Float32Array, ramp: number, trackMode?: number): Map<number, [number, number]> => {
      const found = new Map<number, [number, number]>();
      for (let i = 0; i < mesh.ramps.length; i += 3) {
        if (mesh.ramps[i] !== ramp) continue;
        if (trackMode !== undefined && m.roadAttrs[i * WINDOW_ATTR_FLOATS + 3] !== trackMode) continue;
        const at = (k: number) => (mesh.vertices[i * 6 + k] + mesh.vertices[i * 6 + 6 + k] + mesh.vertices[i * 6 + 12 + k]) / 3;
        const ll = enuToLatLon(c, at(0), -at(2), 0), f = locate(ll.lon, ll.lat)!.tri, r = found.get(f);
        found.set(f, [Math.min(r?.[0] ?? Infinity, levels[i]), Math.max(r?.[1] ?? 0, levels[i])]);
      }
      expect(found.size).toBeGreaterThan(0);
      return found;
    };
    /** on every face with both, all of `a` is under all of `b` (and some face has both) */
    const under = (a: Map<number, [number, number]>, b: Map<number, [number, number]>): void => {
      const both = [...a.keys()].filter((f) => b.has(f));
      expect(both.length).toBeGreaterThan(0);
      for (const f of both) expect(a.get(f)![1]).toBeLessThan(b.get(f)![0]);
    };
    const park = levelsOf(m, m.depthLevels, m.ramps[0]);
    const shoulder = levelsOf(m.roads, m.roadDepthLevels, withGlow(SHOULDER_RAMP, LIT_ROAD_GLOW));
    const street = levelsOf(m.roads, m.roadDepthLevels, withGlow(classifyLine({ highway: 'residential' })!.ramp, LIT_ROAD_GLOW));
    const footway = levelsOf(m.roads, m.roadDepthLevels, withGlow(classifyLine({ highway: 'footway' })!.ramp, UNLIT_ROAD_GLOW));
    const track = classifyLine({ railway: 'rail' })!.ramp;
    const sleepers = levelsOf(m.roads, m.roadDepthLevels, track, 0);
    const rails = levelsOf(m.roads, m.roadDepthLevels, track, 1);
    // every piece is over the ground (level 0)
    expect(Math.min(...m.roadDepthLevels, ...m.depthLevels)).toBeGreaterThanOrEqual(1);
    // The dropped park is the first layer over the ground.
    expect([...park.values()].every(([lo, hi]) => lo === 1 && hi === 1)).toBe(true);
    // At the crossing the street covers the sleepers but leaves the steel exposed.
    under(park, shoulder);
    under(shoulder, footway);
    under(footway, street);
    under(sleepers, shoulder);
    under(street, rails);
    expect(Math.min(...[...sleepers.values()].map((r) => r[0]))).toBe(1);
    // two ways that cross only beyond the tile: their pieces here do not overlap, one level
    const beyond = osmMeshOf({
      lines: [
        coverRoad({ highway: 'footway', name: 'west' }, [[-10.2, 20.1], [20.3, 20.4]]),
        coverRoad({ highway: 'cycleway', name: 'north' }, [[-3.1, 10.2], [-3.2, 30.1], [10.3, 43.2]]),
      ],
      areas: [], points: [],
    }, rolling, 0);
    const b = buildOsmMesh({ ...beyond.opts, cover: beyond.cover });
    expect(b.roads.vertexCount).toBeGreaterThan(0);
    expect(new Set(b.roadDepthLevels)).toEqual(new Set([1]));
    // without the cover nothing has a level: the ribbons are lifted as ever
    const plain = buildOsmMesh(opts);
    expect(plain.roadDepthLevels.length + plain.depthLevels.length + plain.waterDepthLevels.length).toBe(0);
  });

  it('without the cover the mesh is what it was, byte for byte', () => {
    // the surface under the roads alone: the input owes nothing to the covers
    const { opts: withCover } = osmMeshOf(bridgedTown({ highway: 'residential', width: '7' }), rolling);
    const tin = buildSurfaceTin(COVER_TILE, COVER_GRID, lattice(rolling), { borders: bordersOf(rolling), roads: withCover.roads });
    const opts = { ...withCover, tin, sampleHeight: tinSampler(tin, COVER_TILE) };
    // digests of the output of the code before Task 6 (0d4c7b7) on this input, but for its footway:
    // a way of the network since (the urban paths by the roads' rules), its ground pulled to its bed;
    // and for its relief: the z14 isolines every 25 m, to 0.1 cell, not inscribed (Z14_RELIEF)
    // and for its bridge's slab and parapets, level across as its deck is (bridge-mesher DeckRun.level)
    // and for its railway: a way of the network since (railways by the roads' rules), its ground pulled to its bed
    // and for its bridge's parapets, closed at the slab's two cut ends (4 faces: 24 vertices more)
    // and for its roads' shoulders, narrowing with a road that narrows into its continuation (84 vertices more)
    // and for its lamps' lights: under the heads of the raised arms, in the colour of their street
    // and for its railway's rails: a band of their own over its ballast (2796 road vertices more)
    // and for its pieces on the ground's faces: each the face's normal, not one from its own corners
    // and for the width limit in every prop instance, including lamp posts
    // and for the lamp colour of streets whose tags now include their explicit width
    // and for the separate rail ground mask, narrower sleeper ribbons and elevated-light flags on roads and slabs.
    // The lit pitch line index includes the extra palette row for swimming pools.
    // The main mesh's material ramps now mark paved parking for rain reflections.
    // Bridge tops now share the slab sections, including the closed parapets and pier ends.
    // RGB paving ramps now carry the hard-surface flags for ground transitions.
    // The shrub silhouette shifts the lamp post instance type from 6 to 7.
    // The bridge, its asphalt and its markings no longer receive a 0.25 m layer offset.
    // Unmarked asphalt now carries longitudinal UVs and road width in roadAttrs.
    expect(digest(buildOsmMesh(opts))).toEqual(GOLDEN_OSM_NO_COVER);
  });
});

const GOLDEN_OSM_NO_COVER = [
  2856, 4016387443, 4222037106, 20802, 1732495959, 31327710, 4006794655, 2685, 849177254, 3097809945, 888, 4168100036, 2833730053,
  2412065291, 3040969921, 502236304, 1126348780,
];
