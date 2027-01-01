import { describe, expect, it } from 'vitest';
import { colour, ICE_ROAD_LINE_INDEX, ICE_ROAD_RAMP, PAVED_PARKING_FLAG, PAVING_DIRECTION_MASK, PAVING_DIRECTION_SHIFT, PAVING_DIRECTION_STEPS, RAMP, ROAD_EDGE_OFF, ROAD_FORK_MARK, ROAD_FORK_WIDTH, ROAD_FORK_FROM_RIGHT, ROAD_SHARED_CUT, SNOW_FLAG, rampIndex, snowy, withGlow, withoutPavingDirection } from '../src/engine/palette';
import { markHardSurface, surfaceMaterial } from '../src/world/surface-materials';
import { WORLD_FS } from '../src/engine/shaders';
import { wallRamp, WINDOW_ATTR_FLOATS } from '../src/world/building-mesher';
import { gridLatLon, latLonToEnu, tileBounds, tileCenter, type Tile } from '../src/world/geodesy';
import { parseFilter } from '../src/world/osm-api';
import {
  BALLAST_RAMP, buildOsmMesh, CAR_PARK_BIAS, classifyLine, DIRT_ROAD_RAMP, GRAVEL_ROAD_RAMP, RAIL_ZONE_WIDTH_M, ROAD_EDGE, ROAD_MARK, ROAD_MARK_END_M, ROAD_TAPER_M, ROAD_U_BASE, roadLayer, roadMarks, roadRank,
  PAVING_RAMP, SHOULDER_RAMP, TRACK_EDGE, TRAIL_RAMP,
} from '../src/world/osm-mesher';
import type { OsmTileData } from '../src/world/osm-types';
import { osmFilter, parseOverpass } from '../src/world/overpass';
import { lineNetwork, painted, ribbonGeom } from '../src/world/ribbon-shapes';
import { streetLightMap } from '../src/world/street-light';
import { buildTerrainMesh } from '../src/world/terrain-mesher';
import { buildTerrainTin, tinSampler } from '../src/world/terrain-tin';
import { GRID as COVER_GRID, lattice, M as COVER_M, osmMeshOf, pond, rail, road, TILE as COVER_TILE } from './roads-helpers';

const TILE: Tile = { z: 14, x: 8800, y: 5500 };
const GRID = 16;
const GROUND = 100;
const tin = buildTerrainTin(TILE, GRID, new Float32Array((GRID + 1) * (GRID + 1)).fill(GROUND));
const surface = tinSampler(tin, TILE);

/** one west→east way across the middle of the tile on flat ground */
function meshOf(tags: Record<string, string>) {
  const c = tileCenter(TILE), b = tileBounds(TILE);
  const data: OsmTileData = {
    areas: [], points: [], buildings: [],
    lines: [{ points: [[b.west + (b.east - b.west) * 0.2, c.lat], [b.west + (b.east - b.west) * 0.8, c.lat]], tags }],
  };
  return buildOsmMesh({ tile: TILE, detail: 'full', data, sampleHeight: surface, tin });
}

/** north–south spread and height above the ground of a mesh's vertices of one face colour */
function band(m: { vertices: Float32Array; ramps: Uint32Array; vertexCount: number }, ramp: number) {
  let lo = Infinity, hi = -Infinity, y = NaN, n = 0;
  for (let i = 0; i < m.vertexCount; i++) {
    if (withGlow(withoutPavingDirection(m.ramps[i]), 0) !== withGlow(ramp, 0)) continue;
    lo = Math.min(lo, m.vertices[i * 6 + 2]);
    hi = Math.max(hi, m.vertices[i * 6 + 2]);
    y = m.vertices[i * 6 + 1] - GROUND;
    n++;
  }
  return { width: hi - lo, y, n };
}

describe('road kinds', () => {
  it('draws a default residential street narrower than the same street with two lanes', () => {
    const tags = { highway: 'residential' };
    expect(classifyLine(tags)?.width).toBe(6.25);
    expect(classifyLine({ ...tags, lanes: '2' })?.width).toBe(7);
    expect(classifyLine({ ...tags, width: '8' })?.width).toBe(8);
  });

  it('draws service roads, tracks, living streets, pedestrian streets, links, footways and paths', () => {
    for (const hw of ['service', 'track', 'living_street', 'pedestrian', 'road', 'busway', 'motorway_link', 'tertiary_link',
      'footway', 'path', 'cycleway', 'bridleway', 'steps']) {
      expect(classifyLine({ highway: hw }), hw).toBeDefined();
    }
    for (const hw of ['corridor', 'services', 'proposed', 'construction']) {
      expect(classifyLine({ highway: hw }), hw).toBeUndefined();
    }
    expect(classifyLine({ highway: 'pedestrian', area: 'yes' })).toBeUndefined();
  });

  it('tracks and unpaved roads are gravel or earth without shoulders; paved ones asphalt', () => {
    expect(classifyLine({ highway: 'track' })).toMatchObject({ ramp: GRAVEL_ROAD_RAMP, shoulder: 0 });
    expect(classifyLine({ highway: 'track', tracktype: 'grade5' })?.ramp).toBe(DIRT_ROAD_RAMP);
    expect(classifyLine({ highway: 'unclassified', surface: 'dirt' })).toMatchObject({ ramp: surfaceMaterial('earth'), shoulder: 0 });
    expect(classifyLine({ highway: 'track', surface: 'asphalt' })?.ramp).toBe(surfaceMaterial('asphalt', false));
    expect(classifyLine({ highway: 'service', service: 'parking_aisle' })).toMatchObject({ width: 3, shoulder: 0 });
    expect(classifyLine({ highway: 'primary', bridge: 'yes' })?.shoulder).toBe(0);
  });

  it('footways are narrow paving, paths beaten earth, both minor, unpainted and without shoulders', () => {
    expect(classifyLine({ highway: 'footway' })).toMatchObject({ ramp: PAVING_RAMP, width: 2, shoulder: 0, minor: true, marks: 0, path: true });
    expect(classifyLine({ highway: 'path' })).toMatchObject({ ramp: TRAIL_RAMP, width: 1.5 });
    expect(classifyLine({ highway: 'path', surface: 'paving_stones' })?.ramp).toBe(surfaceMaterial('paving_stones', false));
    expect(classifyLine({ highway: 'footway', surface: 'gravel' })?.ramp).toBe(surfaceMaterial('gravel'));
    expect(classifyLine({ highway: 'cycleway', surface: 'asphalt' })?.ramp).toBe(surfaceMaterial('asphalt', false));
    expect(classifyLine({ highway: 'footway', width: '3' })?.width).toBe(3);
    // Unpaved mountain paths carry winter snow just like gravel and dirt roads.
    expect((TRAIL_RAMP & SNOW_FLAG) !== 0).toBe(true);
    for (const surface of ['rock', 'scree', 'stone', 'snow', 'ice']) {
      expect(classifyLine({ highway: 'path', surface })?.ramp).toBe(TRAIL_RAMP);
    }
    // under every road where they meet
    expect(roadRank({ highway: 'footway' })).toBeLessThan(roadRank({ highway: 'service' }));
  });

  it('carries distinct tagged materials through terrain covers, the near road mesh and standalone ribbons', () => {
    const ways = [
      { highway: 'tertiary', surface: 'asphalt', snow: false },
      { highway: 'tertiary', surface: 'paving_stones', snow: false },
      { highway: 'tertiary', surface: 'concrete:plates', snow: false },
      { highway: 'footway', surface: 'gravel', snow: true },
    ];
    const lines = ways.map(({ highway, surface }, i) => road({ highway, surface }, [[8, 14 + 12 * i], [56, 14 + 12 * i]]));
    const flat = () => GROUND;
    const { opts, cover, tin } = osmMeshOf({ lines, points: [], areas: [] }, flat);
    const terrain = buildTerrainMesh({ tile: COVER_TILE, grid: COVER_GRID, heights: lattice(flat), surface: tin, cover });
    const near = buildOsmMesh({ ...opts, cover });
    const ribbons = buildOsmMesh(opts);
    for (const { highway, surface, snow } of ways) {
      const ramp = surfaceMaterial(surface, snow)!;
      expect(band(terrain, ramp).n, surface).toBeGreaterThan(0);
      expect(band(ribbons.roads, ramp).n, surface).toBeGreaterThan(0);
      if (highway !== 'footway') expect(band(near.roads, ramp).n, surface).toBeGreaterThan(0);
    }
  });

  it('applies the first recognised road colour to terrain covers and standalone ribbons', () => {
    const street = { highway: 'tertiary', surface: 'asphalt' };
    const colouredStreet = { ...street, colour: 'red', color: 'blue' };
    const colouredPath = { highway: 'footway', surface: 'gravel', colour: 'unknown', color: 'rgb(72, 143, 91)' };
    const streetRamp = markHardSurface(wallRamp({ 'building:colour': 'red' }));
    const pathRamp = snowy(colour(72, 143, 91));
    expect(classifyLine(colouredStreet)).toEqual({ ...classifyLine(street), ramp: streetRamp });
    expect(classifyLine(colouredPath)?.ramp).toBe(pathRamp);
    expect(classifyLine({ ...street, colour: 'constructor', color: 'invalid' })).toEqual(classifyLine(street));

    const lines = [road(colouredStreet, [[8, 20], [56, 20]]), road(colouredPath, [[8, 40], [56, 40]])];
    const flat = () => GROUND;
    const { opts, cover, tin } = osmMeshOf({ lines, points: [], areas: [] }, flat);
    const terrain = buildTerrainMesh({ tile: COVER_TILE, grid: COVER_GRID, heights: lattice(flat), surface: tin, cover });
    const ribbons = buildOsmMesh(opts);
    for (const ramp of [streetRamp, pathRamp]) {
      expect(band(terrain, ramp).n).toBeGreaterThan(0);
      expect(band(ribbons.roads, ramp).n).toBeGreaterThan(0);
    }
  });

  it.each(['paving_stones', 'concrete:plates', 'sett', 'cobblestone', 'grass_paver', 'wood', 'metal'])(
    'keeps both headings of a bent %s road in all mesh paths', surface => {
      const lines = [road({ highway: 'tertiary', surface }, [[8, 20], [32, 20], [52, 40]])];
      const flat = () => GROUND;
      const { opts, cover, tin } = osmMeshOf({ lines, points: [], areas: [] }, flat);
      const terrain = buildTerrainMesh({ tile: COVER_TILE, grid: COVER_GRID, heights: lattice(flat), surface: tin, cover });
      const paving = surfaceMaterial(surface, surface === 'grass_paver');
      for (const ramps of [
        terrain.ramps.subarray(0, terrain.lodFirst), terrain.ramps.subarray(terrain.lodFirst!),
        buildOsmMesh({ ...opts, cover }).roads.ramps, buildOsmMesh(opts).roads.ramps,
      ]) {
        const directions = new Set(Array.from(ramps)
          .filter((ramp) => withGlow(withoutPavingDirection(ramp), 0) === paving)
          .map((ramp) => ((ramp & PAVING_DIRECTION_MASK) >>> PAVING_DIRECTION_SHIFT) - 1));
        expect([...directions].sort((a, b) => a - b)).toEqual([0, Math.round((PAVING_DIRECTION_STEPS - 1) / 4)]);
      }
    });

  it('keeps the direction on wooden footways with and without a terrain mesh', () => {
    const line = road({ highway: 'footway', surface: 'wood' }, [[30, 30], [34, 34]]);
    const flat = () => GROUND;
    const { opts, cover, tin } = osmMeshOf({ lines: [line], points: [], areas: [] }, flat);
    const terrain = buildTerrainMesh({ tile: COVER_TILE, grid: COVER_GRID, heights: lattice(flat), surface: tin, cover });
    const sampled = buildOsmMesh({ ...opts, tin: undefined }).roads;
    const material = classifyLine(line.tags)!.ramp;
    for (const mesh of [terrain, sampled]) {
      const wood = mesh.ramps.filter(r => withGlow(withoutPavingDirection(r), 0) === material);
      expect(wood.length).toBeGreaterThan(0);
      for (const r of new Set(wood)) {
        const angle = ((r & PAVING_DIRECTION_MASK) >>> PAVING_DIRECTION_SHIFT) - 1;
        expect(angle / (PAVING_DIRECTION_STEPS - 1)).toBeCloseTo(0.25, 3);
      }
    }
  });

  it('aligns taxiway plates and leaves unpatterned surfaces without a heading', () => {
    const lines = ['concrete:plates', 'asphalt', 'concrete', 'gravel'].map((surface, i) =>
      road({ aeroway: 'taxiway', surface }, [[10, 10 + i * 10], [30, 30 + i * 10]]));
    const flat = () => GROUND;
    const { cover, tin } = osmMeshOf({ lines, points: [], areas: [] }, flat);
    const terrain = buildTerrainMesh({ tile: COVER_TILE, grid: COVER_GRID, heights: lattice(flat), surface: tin, cover });
    for (const line of lines) {
      const material = classifyLine(line.tags)!.ramp;
      const ramps = terrain.ramps.filter(r => withoutPavingDirection(r) === material);
      expect(ramps.length).toBeGreaterThan(0);
      for (const r of new Set(ramps)) expect(!!(r & PAVING_DIRECTION_MASK)).toBe(line.tags.surface === 'concrete:plates');
    }
  });

  it('a lit footway gets no street lamps', () => {
    expect(meshOf({ highway: 'footway', lit: 'yes' }).lampPosts.length).toBe(0);
    expect(meshOf({ highway: 'residential' }).lampPosts.length).toBeGreaterThan(0);
  });

  it.each(['ice_road', 'winter_road'])('drapes %s on the river surface without replacing its water', (tag) => {
    const crossing = road({ highway: 'tertiary', [tag]: 'yes' }, [[20, 32], [44, 32]]);
    const withCrossing = osmMeshOf({ lines: [crossing], areas: [pond()], points: [] }, () => 100);
    const waterOnly = osmMeshOf({ lines: [], areas: [pond()], points: [] }, () => 100);
    const mesh = buildOsmMesh({ ...withCrossing.opts, cover: withCrossing.cover });
    const baseline = buildOsmMesh({ ...waterOnly.opts, cover: waterOnly.cover });
    expect(mesh.water.vertexCount).toBeGreaterThan(0);
    expect(mesh.water.vertices).toEqual(baseline.water.vertices);
    expect(mesh.roads.ramps.length).toBeGreaterThan(0);
    expect(new Set(mesh.roads.ramps)).toEqual(new Set([ICE_ROAD_RAMP]));
    expect(mesh.roadLines[3]).toBe(ICE_ROAD_LINE_INDEX);
    expect(mesh.lampPosts).toHaveLength(0);
  });

  it('the full-detail query fetches them (anchored: not highway=services or footway)', () => {
    const sel = parseFilter(osmFilter('full'));
    const fetched = (v: string) => sel.some((s) => s.type === 'way' && s.clauses.some((c) => c.key === 'highway' && c.re?.test(v)));
    for (const hw of ['motorway', 'motorway_link', 'primary_link', 'residential', 'service', 'track', 'living_street', 'pedestrian',
      'footway', 'path', 'cycleway', 'bridleway', 'steps']) expect(fetched(hw), hw).toBe(true);
    for (const hw of ['services', 'corridor', 'footway_link', 'proposed']) expect(fetched(hw), hw).toBe(false);
    const rail = (v: string) => sel.some((s) => s.clauses.some((c) => c.key === 'railway' && c.re?.test(v)));
    for (const kind of ['rail', 'narrow_gauge', 'light_rail', 'subway', 'tram']) expect(rail(kind), kind).toBe(true);
    expect(rail('abandoned')).toBe(false);
  });
});

describe('shoulders', () => {
  it('a tertiary road has 1.5 m shoulders under its carriageway', () => {
    const m = meshOf({ highway: 'tertiary' });
    const asphalt = band(m.roads, RAMP.ASPHALT), shoulder = band(m.roads, SHOULDER_RAMP);
    expect(asphalt.width).toBeCloseTo(9, 1);
    expect(shoulder.width).toBeCloseTo(12, 1);
    expect(shoulder.y).toBeLessThan(asphalt.y);
  });

  it('none on a bridge or a track', () => {
    expect(band(meshOf({ highway: 'tertiary', bridge: 'yes' }).roads, SHOULDER_RAMP).n).toBe(0);
    expect(band(meshOf({ highway: 'track' }).roads, SHOULDER_RAMP).n).toBe(0);
  });
});

describe('railways', () => {
  const trackModes = (m: ReturnType<typeof buildOsmMesh>) => new Set(
    Array.from({ length: m.roads.vertexCount }, (_, i) => i * WINDOW_ATTR_FLOATS)
      .filter((i) => m.roadAttrs[i + 2] === TRACK_EDGE)
      .map((i) => m.roadAttrs[i + 3]),
  );

  it('lights tagged track, including a short section, without drawing street lamp posts', () => {
    const line = rail([[32, 32], [32 + 8 * COVER_M, 32]], { lit: 'yes' });
    const data = { lines: [line], areas: [], points: [] };
    const { opts, cover } = osmMeshOf(data, () => GROUND);
    const mesh = buildOsmMesh({ ...opts, cover });
    expect(mesh.lamps.length).toBe(4);
    expect(mesh.lampPosts).toHaveLength(0);
    const map = streetLightMap(0, 0, [{ offset: [0, 0, 0], lamps: mesh.lamps }]);
    expect(map.some((word, i) => i % 4 === 3 && word !== 0)).toBe(true);
  });

  it('keeps untagged, unlit and underground tracks out of the lighting map', () => {
    const variants: Record<string, string>[] = [{}, { lit: 'no' }, { lit: 'yes', tunnel: 'yes' }, { lit: 'yes', location: 'underground' }];
    for (const tags of variants) {
      expect(meshOf({ railway: 'rail', electrified: 'contact_line', ...tags }).lamps).toHaveLength(0);
    }
  });

  it('renders outdoor metro tracks at both detail levels and hides underground tracks', () => {
    const surface = meshOf({ railway: 'subway' });
    expect(trackModes(surface)).toEqual(new Set([0, 1]));
    expect(surface.roadLines.length).toBeGreaterThan(0);
    const undergroundTags: Record<string, string>[] = [{ tunnel: 'yes' }, { location: 'underground' }];
    for (const tags of undergroundTags) {
      const underground = meshOf({ railway: 'subway', ...tags });
      expect(underground.roads.vertexCount).toBe(0);
      expect(underground.roadLines.length).toBe(0);
    }
  });

  it('draws tram rails over the road pavement with no ground ballast bed', () => {
    for (const sharedWay of [true, false]) {
      const street = road({ highway: 'secondary', ...(sharedWay ? { railway: 'tram' } : {}) }, [[8, 32], [56, 32]]);
      const lines = sharedWay ? [street] : [street, rail([[10, 32], [54, 32]], { railway: 'tram' })];
      const { opts, cover } = osmMeshOf({ lines, areas: [], points: [] }, () => GROUND);
      expect(cover.shapes.some((s) => s.kind === 'carriageway')).toBe(true);
      expect(cover.shapes.some((s) => s.kind === 'ballast' || s.kind === 'railZone')).toBe(false);
      const mesh = buildOsmMesh({ ...opts, cover });
      expect(trackModes(mesh)).toEqual(new Set([1]));
      expect(mesh.roadLines.length).toBeGreaterThan(0);
    }
  });

  it('cuts the sleepers and ground tint at the road edges but keeps the rails across a skew crossing', () => {
    const street = road({ highway: 'tertiary' }, [[8, 32], [56, 32]]);
    const track = rail([[12, 22], [52, 42]]);
    const { opts, cover } = osmMeshOf({ lines: [street, track], areas: [], points: [] }, () => GROUND);
    const { roads, roadAttrs, railGround } = buildOsmMesh({ ...opts, cover });
    const steel: number[] = [], sleepers: number[] = [];
    for (let i = 0; i < roads.vertexCount; i++) {
      const attr = i * WINDOW_ATTR_FLOATS;
      if (roadAttrs[attr + 2] !== TRACK_EDGE) continue;
      (roadAttrs[attr + 3] ? steel : sleepers).push(Math.abs(roads.vertices[i * 6 + 2]));
    }
    // The 9 m carriageway has a 1.5 m shoulder on each side.
    expect(Math.min(...sleepers)).toBeCloseTo(6, 1);
    expect(Math.min(...railGround.filter((_, i) => i % 6 === 2).map(Math.abs))).toBeCloseTo(6, 1);
    expect(Math.min(...steel)).toBeLessThan(4.5);
  });

  it('keeps mapped and generated catenary masts off the road and its shoulders without cutting the wires', () => {
    const street = road({ highway: 'tertiary' }, [[8, 32], [56, 32]]);
    const track = rail([[32, 32], [32, 44]], { electrified: 'contact_line' });
    const at = road({}, [[32 + 3 * COVER_M, 32 + 5 * COVER_M]]).points[0];
    for (const points of [[], [{ at, tags: { power: 'catenary_mast' } }]]) {
      const { opts, cover } = osmMeshOf({ lines: [street, track], areas: [], points }, () => GROUND);
      const { vertices, wires } = buildOsmMesh({ ...opts, cover }).railInfrastructure!;
      const feet = vertices.filter((_, i) => i % 6 === 2 && vertices[i - 1] < GROUND + 1);
      expect(feet.length).toBeGreaterThan(0);
      expect(Math.min(...feet)).toBeGreaterThan(6);
      expect(wires[2]).toBeCloseTo(0, 1);
    }
  });

  it('draws sleepers and rails with track coordinates over a separate ground mask', () => {
    const m = meshOf({ railway: 'rail' });
    const ballast = band(m.roads, BALLAST_RAMP);
    expect(ballast.width).toBeCloseTo(RAIL_ZONE_WIDTH_M, 1);
    const maskZ = m.railGround.filter((_, i) => i % 6 === 2);
    expect(Math.max(...maskZ) - Math.min(...maskZ)).toBeCloseTo(RAIL_ZONE_WIDTH_M, 1);
    expect(m.railGround[1] - GROUND).toBeLessThan(ballast.y);
    // every road vertex has its attributes; the ballast's say "track" with u along and v across, its
    // rails' band (a[3] 1) the same, a metre each side of the line and over the ballast
    expect(m.roadAttrs.length).toBe(m.roads.vertexCount * WINDOW_ATTR_FLOATS);
    let uMax = 0, rails = 0, railsY = -Infinity, ballastY = -Infinity;
    for (let i = 0; i < m.roads.vertexCount; i++) {
      if (m.roads.ramps[i] !== BALLAST_RAMP) continue;
      const a = m.roadAttrs.subarray(i * WINDOW_ATTR_FLOATS, (i + 1) * WINDOW_ATTR_FLOATS);
      expect(a[2]).toBe(TRACK_EDGE);
      expect([0, 1]).toContain(a[3]);
      if (a[3] === 0) expect(a[4]).toBe(1);
      // the lattice's metre is the tile centre's: a hair off at the ribbon's edge
      expect(Math.abs(a[1])).toBeLessThanOrEqual((a[3] ? 1 : RAIL_ZONE_WIDTH_M / 2) + 0.05);
      if (a[3]) rails++;
      // at the line's middle the band over the ballast
      if (Math.abs(a[1]) < 0.05) {
        const y = m.roads.vertices[i * 6 + 1];
        if (a[3]) railsY = Math.max(railsY, y); else ballastY = Math.max(ballastY, y);
      }
      uMax = Math.max(uMax, a[0]);
    }
    expect(rails).toBeGreaterThan(0);
    expect(railsY).toBeGreaterThan(ballastY);
    expect(uMax).toBeGreaterThan(900); // the line is 60% of the tile, about 930 m here
  });

  it('no strip on a bridge; abandoned lines not drawn', () => {
    expect(meshOf({ railway: 'rail', bridge: 'yes' }).railGround).toHaveLength(0);
    expect(classifyLine({ railway: 'abandoned' })).toBeUndefined();
  });

  it('keeps both rails and their sleepers where the neighbouring ballast overlaps', () => {
    const centres = [30, 30 + 2.1 * COVER_M];
    const lines = centres.map((y) => rail([[8, y], [56, y]]));
    const { opts, cover } = osmMeshOf({ lines, areas: [], points: [] }, () => GROUND);
    const { roads, roadAttrs } = buildOsmMesh({ ...opts, cover });
    for (const y of centres) {
      for (const across of [-0.76, 0.76]) {
        const ll = gridLatLon(COVER_TILE, 25.17, y + across * COVER_M, COVER_GRID);
        const [x, north] = latLonToEnu(tileCenter(COVER_TILE), ll.lat, ll.lon, 0);
        const z = -north;
        const modes = new Set<number>();
        for (let i = 0; i < roads.vertexCount; i += 3) {
          const attr = i * WINDOW_ATTR_FLOATS;
          if (roadAttrs[attr + 2] !== TRACK_EDGE) continue;
          const p = i * 6;
          const ax = roads.vertices[p], az = roads.vertices[p + 2];
          const bx = roads.vertices[p + 6] - ax, bz = roads.vertices[p + 8] - az;
          const cx = roads.vertices[p + 12] - ax, cz = roads.vertices[p + 14] - az;
          const det = bx * cz - bz * cx;
          if (!det) continue;
          const b = ((x - ax) * cz - (z - az) * cx) / det;
          const c = (bx * (z - az) - bz * (x - ax)) / det;
          if (b < 0 || c < 0 || b + c > 1) continue;
          const v = (1 - b - c) * roadAttrs[attr + 1] + b * roadAttrs[attr + WINDOW_ATTR_FLOATS + 1] + c * roadAttrs[attr + 2 * WINDOW_ATTR_FLOATS + 1];
          if (Math.abs(v - across) < 0.04) modes.add(roadAttrs[attr + 3]);
        }
        expect(modes).toEqual(new Set([0, 1]));
      }
    }
  });

  it('the world shader draws the track on vertices marked TRACK_EDGE', () => {
    expect(WORLD_FS).toContain('vec3 trackAt(');
    // the rails' band: only the rails, the rest of it discarded
    expect(WORLD_FS).toContain('vec3 railsAt(');
    expect(WORLD_FS).toMatch(/railCover\(vWinUV, winFw\);\s*if \(a <= 0\.0\) discard;/);
    expect(WORLD_FS).toContain('if (!fence && vWinEdge.x < -0.5)');
  });
});

describe('road paint', () => {
  it('lanes, one-way, edge lines and a double centre by class and tags', () => {
    expect(roadMarks('primary', {})).toBe(4 | ROAD_MARK.EDGES | ROAD_MARK.DOUBLE);
    expect(roadMarks('secondary', {})).toBe(2 | ROAD_MARK.EDGES);
    expect(roadMarks('unclassified', {})).toBe(2);
    expect(roadMarks('motorway', { lanes: '3' })).toBe(3 | ROAD_MARK.ONEWAY | ROAD_MARK.EDGES);
    expect(roadMarks('primary_link', {})).toBe(1 | ROAD_MARK.ONEWAY | ROAD_MARK.EDGES);
    expect(roadMarks('trunk', { oneway: 'yes' })).toBe(2 | ROAD_MARK.ONEWAY | ROAD_MARK.EDGES);
    for (const hw of ['residential', 'service', 'track', 'living_street', 'pedestrian']) expect(roadMarks(hw, {}), hw).toBe(0);
    expect(classifyLine({ highway: 'tertiary', surface: 'gravel' })?.marks).toBe(0);
  });

  it('a painted road carries u from its nearer end, v from its left edge, its width and code', () => {
    const m = meshOf({ highway: 'secondary' });
    let n = 0, dMax = 0;
    for (let i = 0; i < m.roads.vertexCount; i++) {
      if (withGlow(m.roads.ramps[i], 0) !== RAMP.ASPHALT) continue;
      const a = m.roadAttrs.subarray(i * WINDOW_ATTR_FLOATS, (i + 1) * WINDOW_ATTR_FLOATS);
      expect(a[2]).toBe(ROAD_EDGE); // no taper
      expect(a[3]).toBe(11 / 0.25); // the full width, no narrowing
      expect(a[4]).toBe(2 | ROAD_MARK.EDGES); // no junction gaps
      expect(a[1]).toBeGreaterThanOrEqual(-0.05);
      expect(a[1]).toBeLessThanOrEqual(11 + 0.05);
      dMax = Math.max(dMax, Math.abs(a[0]) - ROAD_U_BASE);
      n++;
    }
    expect(n).toBeGreaterThan(0);
    expect(dMax).toBeGreaterThan(400); // half of the ~930 m way
    expect(dMax).toBeLessThan(480);
    for (let i = 0; i < m.roads.vertexCount; i++) {
      if (withGlow(m.roads.ramps[i], 0) === withGlow(SHOULDER_RAMP, 0)) expect(m.roadAttrs[i * WINDOW_ATTR_FLOATS + 2]).toBe(0);
    }
  });

  it('the world shader paints vertices marked ROAD_EDGE', () => {
    expect(WORLD_FS).toContain('vec3 roadMarkAt(');
    expect(WORLD_FS).toContain('if (d < gap) return c;');
  });
});

describe('junctions', () => {
  const c = tileCenter(TILE), b = tileBounds(TILE);
  const west = b.west + (b.east - b.west) * 0.2, east = b.west + (b.east - b.west) * 0.8, mid = (west + east) / 2;
  const south = c.lat - (b.north - b.south) * 0.3;
  /** a secondary road west→east through `mid`, and a tertiary from the south ending on it there */
  const tee = (minor: Record<string, string> = { highway: 'tertiary' }): OsmTileData => ({
    areas: [], points: [], buildings: [],
    lines: [
      { points: [[west, c.lat], [mid, c.lat], [east, c.lat]], tags: { highway: 'secondary' } },
      { points: [[mid, south], [mid, c.lat]], tags: minor },
    ],
  });
  const build = (data: OsmTileData) => buildOsmMesh({ tile: TILE, detail: 'full', data, sampleHeight: surface, tin });
  /**
   * the painted asphalt vertices of the road of full width `half` · 2: distance from their end less
   * that end's gap (no paint below 0), height, distance from the left edge, the width there
   */
  const painted = (m: ReturnType<typeof build>, half: number) => {
    const out: { u: number; y: number; vl: number; w: number; x: number }[] = [];
    for (let i = 0; i < m.roads.vertexCount; i++) {
      const a = m.roadAttrs.subarray(i * WINDOW_ATTR_FLOATS, (i + 1) * WINDOW_ATTR_FLOATS);
      if (a[2] > ROAD_EDGE + 0.5 || ((a[3] & 1023) * 0.25) !== half * 2) continue;
      const atEnd = a[0] < 0, d = Math.abs(a[0]) - ROAD_U_BASE;
      const gap = ((atEnd ? a[4] >> 13 : a[4] >> 7) & 63) * 0.5;
      const narrow = ((atEnd ? a[3] >> 15 : a[3] >> 10) & 31) * 0.5;
      const tp = Math.round(ROAD_EDGE - a[2]), taper = (atEnd ? tp & 63 : tp >> 6) * 2;
      const w = half * 2 - (taper > 0 ? narrow * (1 - Math.min(1, d / taper)) : 0);
      out.push({ u: d - gap, y: m.roads.vertices[i * 6 + 1], vl: a[1], w, x: m.roads.vertices[i * 6] });
    }
    return out;
  };

  it('ranks by class and defaults bridges to layer one', () => {
    expect(roadRank({ highway: 'motorway' })).toBeGreaterThan(roadRank({ highway: 'primary' }));
    expect(roadRank({ highway: 'motorway_link' })).toBeLessThan(roadRank({ highway: 'tertiary' }));
    expect(roadRank({ highway: 'residential' })).toBeGreaterThan(roadRank({ highway: 'service' }));
    expect(roadLayer({ highway: 'primary', bridge: 'yes' })).toBe(1);
    expect(roadLayer({ highway: 'primary', layer: '2' })).toBe(2);
    expect(roadLayer({ highway: 'primary', layer: '-1' })).toBe(0);
  });

  it('does not offset an isolated road by its layer in the ribbon mesh', () => {
    const ribbon = (layer: string) => build({
      areas: [], points: [], buildings: [],
      lines: [{ points: [[west, c.lat], [east, c.lat]], tags: { highway: 'secondary', layer } }],
    }).roads.vertices;
    const base = ribbon('0');
    expect(base.length).toBeGreaterThan(0);
    expect(ribbon('3')).toEqual(base);
  });

  it('the road that yields lies under the other and stops its paint short of it', () => {
    const m = build(tee());
    const major = painted(m, 5.5), minor = painted(m, 4.5);
    expect(Math.min(...major.map((p) => p.y))).toBeGreaterThan(Math.max(...minor.map((p) => p.y)));
    // the through road paints on through the junction (its middle node is no end)
    // the tertiary: no paint within the secondary's half width (+ ROAD_MARK_END_M) of the junction
    const atJunction = minor.filter((p) => p.u < 0);
    expect(atJunction.length).toBeGreaterThan(0);
    expect(Math.min(...atJunction.map((p) => p.u))).toBeLessThanOrEqual(-(5.5 + ROAD_MARK_END_M) + 0.5);
  });

  it('a road split in two paints on through the split', () => {
    const m = build({
      areas: [], points: [], buildings: [],
      lines: [
        { points: [[west, c.lat], [mid, c.lat]], tags: { highway: 'secondary' } },
        { points: [[mid, c.lat], [east, c.lat]], tags: { highway: 'secondary' } },
      ],
    });
    // each half's u at the split end: no gap there
    const us = painted(m, 5.5).map((p) => p.u);
    expect(Math.min(...us)).toBeGreaterThan(-5.5 - 0.1); // only the round cap past the end
  });
});

describe('lane tapers', () => {
  const c = tileCenter(TILE), b = tileBounds(TILE);
  const west = b.west + (b.east - b.west) * 0.2, east = b.west + (b.east - b.west) * 0.8, mid = (west + east) / 2;
  const centre = tileCenter(TILE);
  it('a 5-lane way narrows to the 4-lane way that continues it, over ROAD_TAPER_M, lanes from the left edge', () => {
    const m = buildOsmMesh({
      tile: TILE, detail: 'full', sampleHeight: surface, tin,
      data: {
        areas: [], points: [], buildings: [],
        lines: [
          { points: [[west, c.lat], [mid, c.lat]], tags: { highway: 'trunk', oneway: 'yes', lanes: '5' } },
          { points: [[mid, c.lat], [east, c.lat]], tags: { highway: 'trunk', oneway: 'yes', lanes: '4' } },
        ],
      },
    });
    const [midX] = latLonToEnu(centre, c.lat, mid, 0);
    // the wide way's asphalt: full 17.5 m away from the node, 14 m at it
    const xs: { x: number; z: number }[] = [];
    for (let i = 0; i < m.roads.vertexCount; i++) {
      const a = m.roadAttrs.subarray(i * WINDOW_ATTR_FLOATS, (i + 1) * WINDOW_ATTR_FLOATS);
      if (a[2] > ROAD_EDGE + 0.5 || (a[3] & 1023) * 0.25 !== 17.5) continue;
      xs.push({ x: m.roads.vertices[i * 6], z: m.roads.vertices[i * 6 + 2] });
    }
    const spread = (sel: (x: number) => boolean) => {
      const zs = xs.filter((p) => sel(p.x)).map((p) => p.z);
      return Math.max(...zs) - Math.min(...zs);
    };
    expect(spread((x) => x < midX - ROAD_TAPER_M - 20 && x > midX - 300)).toBeCloseTo(17.5, 0);
    expect(spread((x) => Math.abs(x - (midX - 1)) < 1.5)).toBeLessThan(15);
    // the narrow way keeps its width up to the node
    const narrow: number[] = [];
    for (let i = 0; i < m.roads.vertexCount; i++) {
      const a = m.roadAttrs.subarray(i * WINDOW_ATTR_FLOATS, (i + 1) * WINDOW_ATTR_FLOATS);
      if (a[2] <= ROAD_EDGE + 0.5 && (a[3] & 1023) * 0.25 === 14) {
        expect(a[2]).toBe(ROAD_EDGE); // no taper of its own
        narrow.push(m.roads.vertices[i * 6 + 2]);
      }
    }
    expect(Math.max(...narrow) - Math.min(...narrow)).toBeCloseTo(14, 0);
  });
});

describe('dual carriageway forks', () => {
  const c = tileCenter(TILE), b = tileBounds(TILE);
  const centre = tileCenter(TILE);
  const dLon = (b.east - b.west) * 0.15, dLat = (b.north - b.south) * 0.03;
  const node: [number, number] = [(b.west + b.east) / 2, c.lat];

  it('a one-way carriageway is half the road wide without width or lanes', () => {
    expect(classifyLine({ highway: 'secondary', oneway: 'yes' })?.width).toBeCloseTo(5.5, 6);
    expect(classifyLine({ highway: 'motorway' })?.width).toBeCloseTo(10, 6); // oneway by default
    expect(classifyLine({ highway: 'secondary', oneway: 'yes', lanes: '3' })?.width).toBeCloseTo(10.5, 6);
  });

  it('each branch starts on its side of the two-way road, outer edge on its edge, and no paint gap', () => {
    // a two-way secondary from the west ends at the node; eastbound and westbound carriageways fan out east
    const m = buildOsmMesh({
      tile: TILE, detail: 'full', sampleHeight: surface, tin,
      data: {
        areas: [], points: [], buildings: [],
        lines: [
          { points: [[node[0] - dLon, c.lat], node], tags: { highway: 'secondary' } },
          { points: [node, [node[0] + dLon, c.lat - dLat]], tags: { highway: 'secondary', oneway: 'yes' } },
          { points: [[node[0] + dLon, c.lat + dLat], node], tags: { highway: 'secondary', oneway: 'yes' } },
        ],
      },
    });
    const [nx, nzRaw] = latLonToEnu(centre, node[1], node[0], 0);
    const nz = -nzRaw;
    // the branches' asphalt (with their caps) at the node: one each side of the axis, outer edges on the road's
    const near: { z: number }[] = [];
    for (let i = 0; i < m.roads.vertexCount; i++) {
      const a = m.roadAttrs.subarray(i * WINDOW_ATTR_FLOATS, (i + 1) * WINDOW_ATTR_FLOATS);
      const x = m.roads.vertices[i * 6], z = m.roads.vertices[i * 6 + 2];
      if (a[2] > ROAD_EDGE + 0.5 || (a[3] & 1023) * 0.25 !== 5.5 || Math.abs(x - nx) > 3) continue;
      expect((a[4] >> 7) & 4095).toBe(0); // no junction gaps at a fork
      near.push({ z: z - nz });
    }
    expect(near.length).toBeGreaterThan(0);
    const zs = near.map((p) => p.z);
    // together they span the two-way road's 11 m, each on its own side
    expect(Math.min(...zs)).toBeLessThan(-5);
    expect(Math.max(...zs)).toBeGreaterThan(5);
    expect(Math.min(...zs)).toBeGreaterThan(-5.8);
    expect(Math.max(...zs)).toBeLessThan(5.8);
    // and none of it crosses to the other side: each branch is a 5.5 m band, so nothing spans the axis
    expect(zs.some((z) => z > 0.2) && zs.some((z) => z < -0.2)).toBe(true);
  });
});

describe('one-way splits and merges', () => {
  const c = tileCenter(TILE), b = tileBounds(TILE);
  const centre = tileCenter(TILE);
  const dLon = (b.east - b.west) * 0.15, dLat = (b.north - b.south) * 0.03;
  const node: [number, number] = [(b.west + b.east) / 2, c.lat];
  it('measures edge paint in metres throughout a widening fork mouth', () => {
    const ll = (x: number, y: number): [number, number] => [x, y];
    const trunk = { points: [ll(-80, 0), ll(0, 0)], tags: { highway: 'tertiary', oneway: 'yes', lanes: '2' } };
    const branch = { points: [ll(0, 0), ll(100, 0)], tags: { highway: 'tertiary', oneway: 'yes', lanes: '1' } };
    const ramp = { points: [ll(0, 0), ll(100, 35)], tags: { highway: 'tertiary_link', oneway: 'yes', lanes: '1' } };
    const net = lineNetwork([trunk, branch, ramp], ll, (p) => ll(...p), 1);
    const style = classifyLine(branch.tags)!;
    const ribbon = painted(branch, branch.points.map((p) => ({ c: p, e: p })), style.width / 2, style.marks!, net);
    for (const [x, width] of [[0, 7], [30, 5.25], [75, 3.5]]) {
      const seg = ribbon.d.findIndex((d, i) => d <= x && x < ribbon.d[i + 1]);
      const at = (z: number) => ribbon.segs[seg]({ x, z });
      expect(ROAD_FORK_WIDTH - at(0)[2]).toBeCloseTo(width, 6);
      expect(at(-width / 2 + 0.35)[1]).toBeCloseTo(0.35, 6);
      expect(at(0.075)[1] - at(-0.075)[1]).toBeCloseTo(0.15, 6);
    }
  });

  it.each([false, true])('continues all five lanes across a 3 + 2 fork cut (merging: %s)', (merge) => {
    const xy = (x: number, z: number): [number, number] => [x, z];
    const way = (highway: string, lanes: number, width: number, points: [number, number][]) => ({
      points, tags: { highway, lanes: String(lanes), width: String(width), oneway: merge ? '-1' : 'yes' },
    });
    const trunk = way('trunk', 5, 19, [xy(-100, 0), xy(0, 0)]);
    const main = way('trunk', 3, 11.3, [xy(0, 0), xy(100, -6)]);
    const side = way('primary', 2, 7.8, [xy(0, 0), xy(100, 18)]);
    const net = lineNetwork([trunk, main, side], xy, (p) => xy(...p), 1);
    for (const branch of [main, side]) {
      const style = classifyLine(branch.tags)!;
      const pts = branch.points.map((p) => ({ c: p, e: p }));
      const road = painted(branch, pts, style.width / 2, style.marks!, net);
      // Every trunk divider lands on the same line in either overlapping branch.
      for (let k = 1; k < 5; k++) {
        const [, v, ex, ey] = road.segs[0]({ x: 0, z: (k / 5 - 0.5) * 19 });
        const fromRight = !!(ey & ROAD_FORK_FROM_RIGHT);
        expect(fromRight).toBe((branch === side) !== merge);
        const across = fromRight ? ROAD_FORK_WIDTH - ex - v : v;
        expect(across / (ey % ROAD_SHARED_CUT)).toBeCloseTo(branch === side ? 5 - k : k, 1);
      }
      const [x, z] = pts[1].e;
      const [, , ex, ey] = road.segs.at(-1)!({ x, z });
      expect((ROAD_FORK_WIDTH - ex) / (ey % ROAD_SHARED_CUT)).toBeCloseTo(Number(branch.tags.lanes), 5);
    }
  });

  it('keeps the whole merge open when a slip road curves into alignment just before the node', () => {
    const xy = (x: number, y: number): [number, number] => [x, y];
    const node = xy(0, 0);
    const tags = { highway: 'tertiary', oneway: 'yes', lanes: '1' };
    const trunk = { points: [node, xy(50, 0)], tags: { ...tags, lanes: '2' } };
    const main = { points: [xy(-40, -5), node], tags };
    const ramp = { points: [xy(-4, 18), xy(-5, 7), xy(-3, 2), node], tags: { ...tags, highway: 'tertiary_link' } };
    const net = lineNetwork([trunk, main, ramp], xy, (p) => xy(...p), 1);
    expect(net.laneTransitionWidth(trunk, node)).toBeUndefined();
    for (const branch of [main, ramp]) {
      const pts = branch.points.map((p) => ({ c: p, e: p }));
      const style = classifyLine(branch.tags)!;
      const ribbon = painted(branch, pts, style.width / 2, style.marks!, net);
      const cut = ribbonGeom(ribbon.c, ribbon.half, net.roadEnds(branch), 1).outline.at(-1)!;
      expect(cut).toHaveLength(2);
      for (const [x] of cut) expect(x).toBeCloseTo(0, 8);
      const sides = cut.map((p) => p[1]).sort((a, b) => a - b);
      expect(sides[0]).toBeCloseTo(-3.5, 8);
      expect(sides[1]).toBeCloseTo(3.5, 8);
      const attr = ribbon.segs.at(-1)!({ x: 0, z: 0 });
      expect(attr[3] & ROAD_SHARED_CUT).toBe(ROAD_SHARED_CUT);
      expect(ribbon.segs[0]({ x: pts[0].e[0], z: pts[0].e[1] })[3] & ROAD_SHARED_CUT).toBe(0);
    }
  });

  it('a one-way road splitting in three: the branches lie across it in order, outer edges on its edges', () => {
    // a 10.5 m trunk from the west; 3 m, 4 m and 5 m branches fan out north-east, east and south-east
    const branch = (dl: number, width: string) => ({ points: [node, [node[0] + dLon, c.lat + dl]] as [number, number][], tags: { highway: 'primary', oneway: 'yes', lanes: '1', width } });
    const m = buildOsmMesh({
      tile: TILE, detail: 'full', sampleHeight: surface, tin,
      data: {
        areas: [], points: [], buildings: [],
        lines: [
          { points: [[node[0] - dLon, c.lat], node], tags: { highway: 'primary', oneway: 'yes', lanes: '3' } },
          branch(dLat, '3'), branch(0, '4'), branch(-dLat, '5'),
        ],
      },
    });
    const [nx, nn] = latLonToEnu(centre, node[1], node[0], 0);
    const zsOf = (w: number) => {
      const zs: number[] = [];
      for (let i = 0; i < m.roads.vertexCount; i++) {
        const a = m.roadAttrs.subarray(i * WINDOW_ATTR_FLOATS, (i + 1) * WINDOW_ATTR_FLOATS);
        if (a[2] > ROAD_EDGE + 0.5 || (a[3] & 1023) * 0.25 !== w || Math.abs(m.roads.vertices[i * 6] - nx) > 1) continue;
        zs.push(m.roads.vertices[i * 6 + 2] + nn);
      }
      return zs;
    };
    // 12 m of branches on the 10.5 m trunk: 0.5 m of overlap at each seam, the outer edges on ±5.25
    const span = (w: number) => { const zs = zsOf(w); expect(zs.length, `${w} m`).toBeGreaterThan(0); return [Math.min(...zs), Math.max(...zs)]; };
    const [n0, n1] = span(3), [m0, m1] = span(4), [s0, s1] = span(5);
    expect(n0).toBeCloseTo(-5.25, 0); expect(n1).toBeCloseTo(-2.25, 0);
    expect(m0).toBeCloseTo(-3, 0); expect(m1).toBeCloseTo(1, 0);
    expect(s0).toBeCloseTo(0.25, 0); expect(s1).toBeCloseTo(5.25, 0);
  });

  it('joins both ranked one-way branches to the full trunk end, including a narrower branch', () => {
    const m = buildOsmMesh({
      tile: TILE, detail: 'full', sampleHeight: surface, tin,
      data: {
        areas: [], points: [], buildings: [],
        lines: [
          { points: [[node[0] - dLon, c.lat], node], tags: { highway: 'primary', oneway: 'yes', lanes: '2' } },
          { points: [node, [node[0] + dLon, c.lat - dLat]], tags: { highway: 'primary', oneway: 'yes', lanes: '1' } },
          { points: [node, [node[0] + dLon, c.lat + dLat]], tags: { highway: 'primary_link', oneway: 'yes', lanes: '3' } },
        ],
      },
    });
    const [nx, nn] = latLonToEnu(centre, node[1], node[0], 0);
    const zsOf = (lanes: number) => {
      const zs: number[] = [];
      for (let i = 0; i < m.roads.vertexCount; i++) {
        const a = m.roadAttrs.subarray(i * WINDOW_ATTR_FLOATS, (i + 1) * WINDOW_ATTR_FLOATS);
        const x = m.roads.vertices[i * 6];
        if (a[2] >= ROAD_FORK_WIDTH || (a[4] & ROAD_MARK.LANES) !== lanes || Math.abs(x - nx) > 2) continue;
        zs.push(m.roads.vertices[i * 6 + 2] + nn);
      }
      return zs;
    };
    // Both ribbons use the same 7 m cross-section even though one widens and the other narrows.
    for (const lanes of [1, 3]) {
      const z = zsOf(lanes);
      expect(z.length).toBeGreaterThan(0);
      expect(Math.min(...z)).toBeCloseTo(-3.5, 1);
      expect(Math.max(...z)).toBeCloseTo(3.5, 1);
    }
    // the trunk keeps its width up to the node (no taper to either branch)
    for (let i = 0; i < m.roads.vertexCount; i++) {
      const a = m.roadAttrs.subarray(i * WINDOW_ATTR_FLOATS, (i + 1) * WINDOW_ATTR_FLOATS);
      if (a[2] <= ROAD_EDGE + 0.5 && (a[3] & 1023) * 0.25 === 7 && m.roads.vertices[i * 6] < nx - 1) expect(a[2]).toBe(ROAD_EDGE);
    }
  });
});

describe('lanes merging', () => {
  const c = tileCenter(TILE), b = tileBounds(TILE);
  const centre = tileCenter(TILE);
  const dLon = (b.east - b.west) * 0.15, dLat = (b.north - b.south) * 0.03;
  const node: [number, number] = [(b.west + b.east) / 2, c.lat];
  it('two 3-lane roads merging into one 3-lane road meet on its line, no step out of its edges', () => {
    const m = buildOsmMesh({
      tile: TILE, detail: 'full', sampleHeight: surface, tin,
      data: {
        areas: [], points: [], buildings: [],
        lines: [
          { points: [[node[0] - dLon, c.lat - dLat], node], tags: { highway: 'secondary', oneway: 'yes', lanes: '3' } },
          { points: [[node[0] - dLon, c.lat + dLat], node], tags: { highway: 'secondary', oneway: 'yes', lanes: '3' } },
          { points: [node, [node[0] + dLon, c.lat]], tags: { highway: 'secondary', oneway: 'yes', lanes: '3' } },
        ],
      },
    });
    const [nx, nn] = latLonToEnu(centre, node[1], node[0], 0);
    const zs: number[] = [];
    for (let i = 0; i < m.roads.vertexCount; i++) {
      const a = m.roadAttrs.subarray(i * WINDOW_ATTR_FLOATS, (i + 1) * WINDOW_ATTR_FLOATS);
      if (a[2] > ROAD_EDGE + 0.5 || Math.abs(m.roads.vertices[i * 6] - nx) > 0.5) continue;
      zs.push(m.roads.vertices[i * 6 + 2] + nn);
    }
    expect(zs.length).toBeGreaterThan(0);
    // at the node everything lies within the 10.5 m road
    expect(Math.max(...zs.map(Math.abs))).toBeLessThan(5.25 + 0.4);
  });
});

describe('sharp turns', () => {
  it('a way turning a little more than a right angle keeps its full width up to the corner', () => {
    const c = tileCenter(TILE);
    const latPerM = 1 / 111320, lonPerM = 1 / (111320 * Math.cos((c.lat * Math.PI) / 180));
    // south to the corner, then east and a little north (a turn of ~93°): the inside of the turn is north-east
    const m = buildOsmMesh({
      tile: TILE, detail: 'full', sampleHeight: surface, tin,
      data: {
        areas: [], points: [], buildings: [],
        lines: [{ points: [[c.lon, c.lat + 100 * latPerM], [c.lon, c.lat], [c.lon + 100 * lonPerM, c.lat + 5 * latPerM]], tags: { highway: 'service' } }],
      },
    });
    const [cx, cn] = latLonToEnu(c, c.lat, c.lon, 0);
    /** is (east, north) metres from the corner on the asphalt? */
    const covered = (e: number, n: number): boolean => {
      const px = cx + e, pz = -(cn + n);
      for (let v = 0; v + 2 < m.roads.vertexCount; v += 3) {
        if (withGlow(m.roads.ramps[v], 0) !== RAMP.ASPHALT) continue;
        const p = [0, 1, 2].map((k) => [m.roads.vertices[(v + k) * 6], m.roads.vertices[(v + k) * 6 + 2]]);
        const d = (a: number[], b: number[]) => (b[0] - a[0]) * (pz - a[1]) - (b[1] - a[1]) * (px - a[0]);
        const s1 = d(p[0], p[1]), s2 = d(p[1], p[2]), s3 = d(p[2], p[0]);
        if ((s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)) return true;
      }
      return false;
    };
    // 1.8 m off each leg's line on the inside, a few metres from the corner: still on the 4 m road
    for (const along of [3, 6, 10]) {
      expect(covered(along, along * 0.05 + 1.8)).toBe(true); // the east leg, north of its line
      expect(covered(1.8, along)).toBe(true); // the north leg, east of its line
    }
  });
});

describe('bends between legs of unequal length', () => {
  it('a 100 m leg and a 20 m leg at a right-ish angle: the short leg keeps its width up to the corner', () => {
    const c = tileCenter(TILE);
    const latPerM = 1 / 111320, lonPerM = 1 / (111320 * Math.cos((c.lat * Math.PI) / 180));
    // south 100 m to the corner, then 20 m east and 3.5 m south (a turn of ~80°, mitred)
    const m = buildOsmMesh({
      tile: TILE, detail: 'full', sampleHeight: surface, tin,
      data: {
        areas: [], points: [], buildings: [],
        lines: [{ points: [[c.lon, c.lat + 100 * latPerM], [c.lon, c.lat], [c.lon + 20 * lonPerM, c.lat - 3.5 * latPerM]], tags: { highway: 'service' } }],
      },
    });
    const [cx, cn] = latLonToEnu(c, c.lat, c.lon, 0);
    const covered = (e: number, n: number): boolean => {
      const px = cx + e, pz = -(cn + n);
      for (let v = 0; v + 2 < m.roads.vertexCount; v += 3) {
        if (withGlow(m.roads.ramps[v], 0) !== RAMP.ASPHALT) continue;
        const p = [0, 1, 2].map((k) => [m.roads.vertices[(v + k) * 6], m.roads.vertices[(v + k) * 6 + 2]]);
        const d = (a: number[], b: number[]) => (b[0] - a[0]) * (pz - a[1]) - (b[1] - a[1]) * (px - a[0]);
        const s1 = d(p[0], p[1]), s2 = d(p[1], p[2]), s3 = d(p[2], p[0]);
        if ((s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)) return true;
      }
      return false;
    };
    // 1.8 m either side of the short leg's line, 3..10 m from the corner: on the 4 m road
    for (const along of [3, 6, 10]) {
      const n = -along * 0.175;
      expect(covered(along, n + 1.8)).toBe(true);
      expect(covered(along, n - 1.8)).toBe(true);
    }
  });
});

describe('car parks', () => {
  const c = tileCenter(TILE), b = tileBounds(TILE);
  const d = (b.east - b.west) * 0.1;
  const ring: [number, number][] = [[c.lon - d, c.lat - d / 2], [c.lon + d, c.lat - d / 2], [c.lon + d, c.lat + d / 2], [c.lon - d, c.lat + d / 2], [c.lon - d, c.lat - d / 2]];
  const meshOfArea = (tags: Record<string, string>) =>
    buildOsmMesh({ tile: TILE, detail: 'full', data: { areas: [{ rings: [ring], tags }], lines: [], points: [], buildings: [] }, sampleHeight: surface, tin });

  it('an open car park is asphalt, above the ground and under the roads', () => {
    const asphalt = RAMP.ASPHALT | PAVED_PARKING_FLAG;
    const a = band(meshOfArea({ amenity: 'parking', parking: 'surface' }), asphalt);
    expect(a.n).toBeGreaterThan(0);
    expect(a.y).toBeCloseTo(CAR_PARK_BIAS, 1);
    expect(band(meshOfArea({ amenity: 'parking' }), asphalt).n).toBeGreaterThan(0);
    expect(rampIndex(asphalt, 8)).toBe(rampIndex(RAMP.ASPHALT, 8));
  });

  it('marks only hard parking surfaces for puddles and keeps the underlying material', () => {
    for (const surface of ['asphalt', 'paved', 'concrete', 'concrete:plates', 'paving_stones', 'sett', 'cobblestone']) {
      const m = meshOfArea({ amenity: 'parking', surface });
      const ramp = surface === 'asphalt' || surface === 'paved'
        ? classifyLine({ highway: 'service', surface })!.ramp : surfaceMaterial(surface)!;
      expect(band(m, ramp | PAVED_PARKING_FLAG).n, surface).toBeGreaterThan(0);
    }
    for (const surface of ['unpaved', 'gravel', 'grass', 'compacted', 'dirt', 'grass_paver']) {
      const m = meshOfArea({ amenity: 'parking', surface });
      expect(band(m, surfaceMaterial(surface)!).n, surface).toBeGreaterThan(0);
    }
    expect(band(meshOfArea({ aeroway: 'apron', surface: 'asphalt' }), RAMP.AIRFIELD_ASPHALT).n).toBeGreaterThan(0);
  });

  it('one under the ground, in a building or on a roof is not drawn', () => {
    for (const parking of ['underground', 'multi-storey', 'rooftop']) expect(meshOfArea({ amenity: 'parking', parking }).vertexCount, parking).toBe(0);
    expect(meshOfArea({ amenity: 'parking', layer: '-1' }).vertexCount).toBe(0);
  });

  it('is fetched and parsed as an area, a closed way or a multipolygon', () => {
    const sel = parseFilter(osmFilter('full'));
    for (const type of ['way', 'relation'] as const) {
      expect(sel.some((s) => s.type === type && s.clauses.some((k) => k.key === 'amenity' && k.value === 'parking'))).toBe(true);
    }
    const nodes = ring.slice(0, 4).map(([lon, lat], i) => ({ type: 'node' as const, id: i + 1, lon, lat }));
    const data = parseOverpass({ elements: [...nodes, { type: 'way', id: 9, nodes: [1, 2, 3, 4, 1], tags: { amenity: 'parking' } }] });
    expect(data.areas).toHaveLength(1);
    expect(data.lines).toHaveLength(0);
  });
});

describe('paint on the terrain’s own faces', () => {
  const j: [number, number] = [31.9, 32.3];
  const lines = [
    road({ highway: 'primary' }, [[3.3, 30.7], j, [61.1, 33.9]]),
    road({ highway: 'secondary' }, [[30.2, 3.7], j]),
    rail([[2.6, 12.4], [61.4, 18.7]]),
  ];
  const straightRoadOpts = osmMeshOf({ lines, areas: [], points: [] }, (x, y) => 200 + 30 * Math.sin(x / 60) * Math.cos(y / 80) - y / 30);
  const { cover } = straightRoadOpts;
  const center = tileCenter(COVER_TILE);
  /** a lattice point of the tile in the mesh's metres */
  const enuOf = ([x, y]: [number, number]): [number, number] => {
    const ll = gridLatLon(COVER_TILE, x, y, COVER_GRID);
    const [e, n] = latLonToEnu(center, ll.lat, ll.lon, 0);
    return [e, -n];
  };
  /**
   * The vertex attributes (u, v, edge codes) of the road mesh interpolated at lattice point `at`,
   * from the topmost painted or track triangle over it; undefined over none
   */
  const markAt = (m: ReturnType<typeof buildOsmMesh>, at: [number, number]): number[] | undefined => {
    const [x, z] = enuOf(at);
    const v = m.roads.vertices, a = m.roadAttrs;
    let best: number[] | undefined, top = -Infinity;
    for (let t = 0; t + 2 < m.roads.vertexCount; t += 3) {
      if (a[t * WINDOW_ATTR_FLOATS + 2] === 0) continue; // a shoulder or a zone: no paint
      if (a[t * WINDOW_ATTR_FLOATS + 2] === TRACK_EDGE && a[t * WINDOW_ATTR_FLOATS + 3] === 1) continue; // a track's rails: a band of their own over it
      const p = [0, 1, 2].map((k) => [v[(t + k) * 6], v[(t + k) * 6 + 1], v[(t + k) * 6 + 2]]);
      const det = (p[1][0] - p[0][0]) * (p[2][2] - p[0][2]) - (p[2][0] - p[0][0]) * (p[1][2] - p[0][2]);
      if (Math.abs(det) < 1e-9) continue;
      const w1 = ((x - p[0][0]) * (p[2][2] - p[0][2]) - (p[2][0] - p[0][0]) * (z - p[0][2])) / det;
      const w2 = ((p[1][0] - p[0][0]) * (z - p[0][2]) - (x - p[0][0]) * (p[1][2] - p[0][2])) / det;
      if (w1 < -1e-9 || w2 < -1e-9 || w1 + w2 > 1 + 1e-9) continue;
      const w = [1 - w1 - w2, w1, w2];
      const y = w[0] * p[0][1] + w[1] * p[1][1] + w[2] * p[2][1];
      if (y <= top) continue;
      top = y;
      best = [0, 1, 2, 3, 4].map((f) => (f < 2 ? w.reduce((s, wk, k) => s + wk * a[(t + k) * WINDOW_ATTR_FLOATS + f], 0) : a[t * WINDOW_ATTR_FLOATS + f]));
    }
    return best;
  };
  /** probes along and across a way's segment from p to q (lattice), `half` metres each side */
  const probes = (p: [number, number], q: [number, number], half: number): [number, number][] => {
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]), nx = -(q[1] - p[1]) / len, ny = (q[0] - p[0]) / len;
    const out: [number, number][] = [];
    for (let s = 0.07; s < 1; s += 0.11) {
      for (const f of [-0.93, -0.61, -0.17, 0.23, 0.58, 0.91]) out.push([p[0] + (q[0] - p[0]) * s + nx * f * half * COVER_M, p[1] + (q[1] - p[1]) * s + ny * f * half * COVER_M]);
    }
    return out;
  };

  it('paints a road face as the ribbon painted it', () => {
    const withCover = buildOsmMesh({ ...straightRoadOpts.opts, cover }), ribbon = buildOsmMesh(straightRoadOpts.opts);
    const pts = [
      ...probes([3.3, 30.7], j, 7), ...probes(j, [61.1, 33.9], 7), ...probes([30.2, 3.7], j, 5.5), ...probes([2.6, 12.4], [61.4, 18.7], RAIL_ZONE_WIDTH_M / 2),
      // through the junction
      ...Array.from({ length: 81 }, (_, k): [number, number] => [j[0] + ((k % 9) - 4.03) * 1.37 * COVER_M, j[1] + (Math.floor(k / 9) - 4.03) * 1.37 * COVER_M]),
    ];
    // the junction's surface is the cover's own (junctions.ts): the primary's paint across it but for
    // the edge line on the side the secondary joins; and a road's paint runs on to its trim there, no
    // gap at its end (the end-gap bits, 7..18, of the code are the ribbons')
    const GAPS = ((1 << 19) - 1) & ~127;
    const onJunction = ([x, y]: [number, number]) => { const si = cover.locate(x, y); return si >= 0 && !!cover.shapes[si].junction; };
    let painted = 0, across = 0;
    for (const probe of pts) {
      const got = markAt(withCover, probe), want = markAt(ribbon, probe);
      if (onJunction(probe)) {
        if (!got) continue;
        across++;
        expect(got[4] & (ROAD_EDGE_OFF.LEFT | ROAD_EDGE_OFF.RIGHT), `edge off at ${probe}`).not.toBe(0);
        expect(got[4] & ROAD_MARK.LANES, `lanes at ${probe}`).toBe(markAt(ribbon, j)![4] & ROAD_MARK.LANES);
        continue;
      }
      expect(got === undefined, `${probe}`).toBe(want === undefined);
      if (!got || !want) continue;
      painted++;
      // u lies on ROAD_U_BASE: its float32 attribute is only good to its last bit (4 mm), in either mesh
      expect(Math.abs(got[0] - want[0]), `u at ${probe}`).toBeLessThan(Math.max(1e-3, 2 ** (Math.floor(Math.log2(Math.abs(want[0]))) - 23)));
      expect(Math.abs(got[1] - want[1]), `v at ${probe}`).toBeLessThan(1e-3);
      expect([got[2], got[3], got[4] & ~GAPS], `codes at ${probe}`).toEqual([want[2], want[3], want[4] & ~GAPS]);
    }
    expect(painted).toBeGreaterThan(200);
    expect(across).toBeGreaterThan(20);
  });
});

describe('a fork branch mapped as several ways', () => {
  // metres as they are: x east (lon), z south (−lat)
  const enu = (lon: number, lat: number): [number, number] => [lon, -lat];
  const pts = (line: { points: [number, number][] }) => line.points.map(([lon, lat]) => ({ c: enu(lon, lat), e: enu(lon, lat) }));
  const trunk = { points: [[-100, 0], [0, 0]] as [number, number][], tags: { highway: 'secondary' } };
  // eastbound: an 8 m way off the node, then one carrying it on; westbound back into the node
  const a1 = { points: [[0, 0], [8, -1]] as [number, number][], tags: { highway: 'secondary', oneway: 'yes' } };
  const a2 = { points: [[8, -1], [100, -4]] as [number, number][], tags: { highway: 'secondary', oneway: 'yes' } };
  const back = { points: [[100, 4], [0, 0]] as [number, number][], tags: { highway: 'secondary', oneway: 'yes' } };
  const net = lineNetwork([trunk, a1, a2, back], enu, (p) => enu(p[0], p[1]), 1);

  it('the shift goes on into the next way, the two meeting where they join, easing out past the first', () => {
    const s1 = net.forkShift(a1, pts(a1)), s2 = net.forkShift(a2, pts(a2));
    const end1 = s1[s1.length - 1].e, start2 = s2[0].e;
    expect(Math.hypot(end1[0] - start2[0], end1[1] - start2[1])).toBeLessThan(1e-6);
    // still off its own line at the join (8 m in of a taper of about half the branch)
    expect(Math.hypot(start2[0] - 8, start2[1] - 1)).toBeGreaterThan(1);
    // and on it again by the far end
    const end2 = s2[s2.length - 1].e;
    expect(Math.hypot(end2[0] - 100, end2[1] - 4)).toBeLessThan(1e-6);
  });

  it('keeps the mapped bend between independent forks, including two forks with two-way trunks', () => {
    const way = (points: [number, number][], oneway: string) => ({
      points, tags: { highway: 'secondary', lanes: oneway === 'no' ? '2' : '1', oneway },
    });
    const bend = way([[0, 0], [15, 5], [35, 12], [55, 5], [70, 0]], 'yes');
    const start = way([[-80, 0], [0, 0]], 'no');
    const otherAtStart = way([[50, 35], [0, 0]], 'yes');
    for (const twoWay of [true, false]) {
      const end = way([[70, 0], [150, 0]], twoWay ? 'no' : 'yes');
      end.tags.lanes = '2';
      const otherAtEnd = way([[70, 0], [20, 35]], twoWay ? 'yes' : '-1');
      const n = lineNetwork([start, end, bend, otherAtStart, otherAtEnd], enu, (p) => enu(...p), 1);
      for (const at of [bend.points[0], bend.points.at(-1)!]) expect(n.isFork(at, 0)).toBe(true);
      expect(n.forkShift(bend, pts(bend)).map((p) => p.e)).toContainEqual([35, -12]);
      expect(n.widthsAlong(bend)).toBeUndefined();
    }
  });

  it('round a short pedestrian refuge: on the trunks\' edges all along, square to the trunk at each fork', () => {
    // a 4-lane road (14 m) parts for 30 m round a refuge, its one-lane branches 2 m off its line
    const w = { points: [[-100, 0], [0, 0]] as [number, number][], tags: { highway: 'primary', lanes: '4' } };
    const e = { points: [[30, 0], [130, 0]] as [number, number][], tags: { highway: 'primary', lanes: '4' } };
    const east = { points: [[0, 0], [8, -2], [22, -2], [30, 0]] as [number, number][], tags: { highway: 'primary', lanes: '1', oneway: 'yes' } };
    const westb = { points: [[30, 0], [22, 2], [8, 2], [0, 0]] as [number, number][], tags: { highway: 'primary', lanes: '1', oneway: 'yes' } };
    const n = lineNetwork([w, e, east, westb], enu, (p) => enu(p[0], p[1]), 1);
    const half = classifyLine(w.tags)!.width / 2, own = classifyLine(east.tags)!.width / 2;
    const s = n.forkShift(east, pts(east));
    // every vertex as far south (z) as the trunk's edge puts it, the ends straight across the node
    for (const q of s) expect(q.e[1]).toBeCloseTo(half - own, 1);
    expect(s[0].e[0]).toBeCloseTo(0, 6);
    expect(s[s.length - 1].e[0]).toBeCloseTo(30, 6);
  });
});

describe('round a refuge OSM draws as a bulge', () => {
  const enu = (lon: number, lat: number): [number, number] => [lon, -lat];
  const pts = (line: { points: [number, number][] }) => line.points.map(([lon, lat]) => ({ c: enu(lon, lat), e: enu(lon, lat) }));
  const w = { points: [[-100, 0], [0, 0]] as [number, number][], tags: { highway: 'primary', lanes: '4' } };
  const e = { points: [[30, 0], [130, 0]] as [number, number][], tags: { highway: 'primary', lanes: '4' } };
  const west = (off: number) => ({ points: [[30, 0], [22, off], [8, off], [0, 0]] as [number, number][], tags: { highway: 'primary', lanes: '2', oneway: 'yes' } });
  const east = { points: [[0, 0], [8, -2], [22, -2], [30, 0]] as [number, number][], tags: { highway: 'primary', lanes: '1', oneway: 'yes' } };

  it('the branch keeps to the trunks\' edge all along, not out on the bulge nor turning sharply into it', () => {
    // the two-lane branch's line 7 m off the road's: 3.5 m farther than the trunk's edge puts it, less than it is wide
    const b = west(7), n = lineNetwork([w, e, east, b], enu, (p) => enu(p[0], p[1]), 1);
    const half = classifyLine(w.tags)!.width / 2, own = classifyLine(b.tags)!.width / 2;
    for (const q of n.forkShift(b, pts(b))) expect(Math.abs(-q.e[1] - (half - own))).toBeLessThan(0.3);
    // its ends cut square to the trunk
    const { start, end } = n.roadEnds(b);
    expect(Math.abs(start![1])).toBeLessThan(1e-6);
    expect(Math.abs(end![1])).toBeLessThan(1e-6);
  });

  it('a median wider than the branch is kept, all but the branch\'s width of it', () => {
    // 12 m off: 8.5 m past the trunk's edge, 1.5 m more than the branch is wide
    const b = west(12), n = lineNetwork([w, e, east, b], enu, (p) => enu(p[0], p[1]), 1);
    const half = classifyLine(w.tags)!.width / 2, own = classifyLine(b.tags)!.width / 2;
    const mid = n.forkShift(b, pts(b))[1];
    expect(Math.abs(-mid.e[1] - (half - own + (12 - (half - own) - 2 * own)))).toBeLessThan(0.3);
    expect(-mid.e[1]).toBeGreaterThan(half - own);
  });
});

describe('a refuge past a few metres of a wider road', () => {
  // Kensington Road: a two-lane road (7 m), 6 m of four lanes (14 m), then a refuge 28 m long, its
  // one-lane branch (one way) and two-lane one (two ways in a row) meeting a four-lane road beyond
  const enu = (lon: number, lat: number): [number, number] => [lon, -lat];
  const w = { points: [[-100, 0], [0, 0]] as [number, number][], tags: { highway: 'primary', lanes: '2' } };
  const stub = { points: [[0, 0], [6, 0]] as [number, number][], tags: { highway: 'primary', lanes: '4' } };
  const e = { points: [[34, 0], [134, 0]] as [number, number][], tags: { highway: 'primary', lanes: '4' } };
  const east = { points: [[6, 0], [34, 0]] as [number, number][], tags: { highway: 'primary', lanes: '1', oneway: 'yes' } };
  const west1 = { points: [[34, 0], [20, -3]] as [number, number][], tags: { highway: 'primary', lanes: '2', oneway: 'yes' } };
  const west2 = { points: [[20, -3], [6, 0]] as [number, number][], tags: { highway: 'primary', lanes: '2', oneway: 'yes' } };
  const n = lineNetwork([w, stub, e, east, west1, west2], enu, (p) => enu(p[0], p[1]), 1);
  const narrow = classifyLine(w.tags)!.width, wide = classifyLine(e.tags)!.width;
  const drawn = (l: { points: [number, number][]; tags: Record<string, string> }) => {
    const pts = n.forkShift(l, l.points.map(([lon, lat]) => ({ c: enu(lon, lat), e: enu(lon, lat) })));
    const st = classifyLine(l.tags)!;
    return painted(l, pts, st.width / 2, st.marks!, n);
  };

  it('the short wide stretch keeps the narrower road\'s width: no splay to the refuge\'s', () => {
    expect(n.widthsAlong(stub)).toEqual([narrow, narrow]);
    const p = drawn(stub);
    for (const h of p.half) expect(h * 2).toBeCloseTo(narrow, 6);
    // painted with the lanes that fit it: two, not four squeezed in
    expect(p.segs[0]({ x: p.c[0][0], z: p.c[0][1] })[4] & ROAD_MARK.LANES).toBe(2);
  });

  it('the branches widen from fork to fork instead, their outer edges straight from one trunk\'s to the other\'s', () => {
    const two = classifyLine(west1.tags)!.width;
    // the two-lane branch leaves the narrow trunk beside the one-lane one, sharing its width out
    const [a1, b1] = n.widthsAlong(west1)!, [a2, b2] = n.widthsAlong(west2)!;
    expect(b1).toBe(a2);
    expect(a1).toBe(two);
    expect(b2).toBe(narrow - classifyLine(east.tags)!.width);
    expect(a1 > b1 && b1 > b2).toBe(true);
    // its outer edge (south, +z: the side OSM draws it on) along the line from the narrow trunk's edge to the wide one's
    for (const l of [west1, west2]) {
      const p = drawn(l);
      p.c.forEach(([x, z], i) => {
        const edge = z + p.half[i], want = narrow / 2 + ((wide - narrow) / 2) * ((x - 6) / 28);
        expect(Math.abs(edge - want), `${x}`).toBeLessThan(0.6);
      });
    }
  });

  it('where its two ways join, each ends mitred onto the other as drawn, not onto OSM\'s bend there', () => {
    // OSM bends 12° there; shifted onto the trunks' edges the branch runs all but straight
    const next = drawn(west2).c, l = Math.hypot(next[1][0] - next[0][0], next[1][1] - next[0][1]);
    const dir = n.roadEnds(west1).end!;
    expect(dir[0]).toBeCloseTo((next[1][0] - next[0][0]) / l, 6);
    expect(dir[1]).toBeCloseTo((next[1][1] - next[0][1]) / l, 6);
  });
});

describe('a bridge starting with a short wider way (Westbourne Bridge)', () => {
  // a one-lane road (no layer), 7 m of a two-lane bridge (layer=1), a one-lane bridge on (layer=1)
  const enu = (lon: number, lat: number): [number, number] => [lon, -lat];
  const road = { points: [[-100, 0], [0, 0]] as [number, number][], tags: { highway: 'tertiary', lanes: '1', oneway: 'yes' } };
  const stub = { points: [[0, 0], [7, 0]] as [number, number][], tags: { highway: 'tertiary', lanes: '2', oneway: 'yes', bridge: 'yes', layer: '1' } };
  const bridge = { points: [[7, 0], [100, 0]] as [number, number][], tags: { highway: 'tertiary', lanes: '1', oneway: 'yes', bridge: 'yes', layer: '1' } };
  const n = lineNetwork([road, stub, bridge], enu, (p) => enu(p[0], p[1]), 1);
  const one = classifyLine(road.tags)!.width;

  it('is continued by its approach whatever their layers', () => {
    expect(n.continuationWidth(stub, stub.points[0])).toBe(one);
  });

  it('is drawn as wide as the ways either side, not bulging between them', () => {
    expect(n.widthsAlong(stub)).toEqual([one, one]);
    const pts = stub.points.map(([lon, lat]) => ({ c: enu(lon, lat), e: enu(lon, lat) }));
    const st = classifyLine(stub.tags)!;
    for (const h of painted(stub, pts, st.width / 2, st.marks!, n).half) expect(h * 2).toBeCloseTo(one, 6);
  });
});

describe('a fork branch\'s end', () => {
  const enu = (lon: number, lat: number): [number, number] => [lon, -lat];
  it('is cut square to the trunk, on the trunk\'s own end: no wedge into it, no gap', () => {
    // a two-way trunk from the west; branches leaving 30° north and 30° south of its axis
    const t = Math.tan(Math.PI / 6);
    const trunk = { points: [[-100, 0], [0, 0]] as [number, number][], tags: { highway: 'secondary' } };
    const north = { points: [[0, 0], [100, 100 * t]] as [number, number][], tags: { highway: 'secondary', oneway: 'yes' } };
    const south = { points: [[100, -100 * t], [0, 0]] as [number, number][], tags: { highway: 'secondary', oneway: 'yes' } };
    const net = lineNetwork([trunk, north, south], enu, (p) => enu(p[0], p[1]), 1);
    for (const b of [north, south]) {
      const pts = net.forkShift(b, b.points.map(([lon, lat]) => ({ c: enu(lon, lat), e: enu(lon, lat) })));
      const half = classifyLine(b.tags)!.width / 2;
      const { tris } = ribbonGeom(pts.map((p) => p.c), half, net.roadEnds(b), 1);
      const style = classifyLine(b.tags)!;
      const paint = painted(b, pts, half, style.marks!, net);
      const seg = b === north ? paint.segs[0] : paint.segs.at(-1)!;
      const [u, v, , , mark] = seg({ x: 0, z: 0 });
      expect(Math.abs(u)).toBe(ROAD_U_BASE);
      const inner = v < half ? ROAD_FORK_MARK.LEFT : ROAD_FORK_MARK.RIGHT;
      expect(mark & (ROAD_FORK_MARK.LEFT | ROAD_FORK_MARK.RIGHT)).toBe(inner);
      expect(Math.min(v, 2 * half - v)).toBeCloseTo(0, 8);
      expect(Math.min(...tris.map((p) => p[0]))).toBeCloseTo(0, 8);
      const on = tris.filter((p) => Math.abs(p[0]) < 1e-8).map((p) => p[1]);
      expect(Math.min(...on)).toBeCloseTo(b === north ? -2 * half : 0, 8);
      expect(Math.max(...on)).toBeCloseTo(b === north ? 0 : 2 * half, 8);
    }
  });
});
