import { describe, expect, it } from 'vitest';
import { fitBridgeOutlines } from '../src/world/bridge-outlines';
import { buildDecks, deckJoint, type DeckRun, type DeckStation } from '../src/world/bridge-mesher';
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

  it('adds two upright elbows outside the carriageway and keeps the span clear of supports', () => {
    const pipe = { points: [at(-36, 0), at(-1, 0), at(36, 1)], tags: { man_made: 'pipeline', location: 'overground' } };
    const street = { points: [at(0, -25), at(0, 25)], tags: { highway: 'residential', width: '8' } };
    const { lines, parts } = buildManMade(tile, data({ lines: [pipe, street] }), flat);
    const elbows = [];
    for (let i = 0; i < lines.length; i += 8) {
      if (lines[i] === lines[i + 4] && lines[i + 2] === lines[i + 6]) {
        elbows.push({ x: lines[i], start: lines[i + 1], end: lines[i + 5] });
      }
    }
    expect(elbows).toHaveLength(2);
    expect(elbows[0].x).toBeLessThan(-5);
    expect(elbows[1].x).toBeGreaterThan(5);
    expect(elbows[0].end - elbows[0].start).toBeCloseTo(4.45, 3);
    expect(elbows[1].start - elbows[1].end).toBeCloseTo(4.45, 3);
    const vertices = parts[0][0].vertices;
    const overRoad = heights(vertices).filter((_, i) => Math.abs(vertices[i * 6]) <= 4);
    expect(overRoad.length).toBeGreaterThan(0);
    expect(Math.min(...overRoad)).toBeCloseTo(25, 4);
    expect(Math.min(...heights(vertices))).toBeCloseTo(19.7, 4);
    const tunnel = { ...street, tags: { ...street.tags, tunnel: 'yes' } };
    expect(buildManMade(tile, data({ lines: [pipe, tunnel] }), flat)).toEqual(buildManMade(tile, data({ lines: [pipe] }), flat));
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

  it('stops the outline-widened slab at the deck member tagged on another layer', () => {
    const group = {};
    const runs = [{ ...deck(-3), group, outline }, { ...deck(3, 2), group, outline }];
    fitBridgeOutlines(runs, [outline], enu);
    expect(runs[0].stations[1].r?.[1]).toBeCloseTo(0, 3);
    expect(runs[1].stations[1].l?.[1]).toBeCloseTo(0, 3);
    expect(runs[1].stations[1].r?.[1]).toBeCloseTo(10, 3);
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

  it('does not stretch a cross-section down a perpendicular arm of a multi-arm bridge outline', () => {
    // T-shaped bridge: east-west main deck (z in [-2, 2], x in [-10, 10]) with a 24 m southern ramp (x in [-2, 2], z in [2, 26]).
    const tBridge: OsmArea = {
      rings: [[[-10, -2], [10, -2], [10, 2], [2, 2], [2, 26], [-2, 26], [-2, 2], [-10, 2], [-10, -2]].map(([x, z]) => at(x, z))],
      tags: { man_made: 'bridge', layer: '1' },
    };
    const makeRun = (pts: [number, number][], joined?: [boolean, boolean]): DeckRun => ({
      bridge: true, earth: 0, layer: 1, level: true, joined,
      stations: pts.map(([x, z], i) => {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return { x, z, d: i * 10, y: 32, ground: 20, groundL: 20, groundR: 20, nx: (b[1] - a[1]) / len, nz: -(b[0] - a[0]) / len, half: 1 };
      }),
    });
    // Test both unjoined (road-style) and joined (path-structure) T-junctions.
    for (const joined of [undefined, [false, true] as [boolean, boolean]]) {
      const main = makeRun([[-10, 0], [0, 0]], joined);
      const branch = makeRun([[0, 0], [0, 24]], joined ? [true, false] : undefined);
      fitBridgeOutlines([main, branch], [tBridge], enu);
      for (const s of [...main.stations, ...branch.stations]) {
        const [lw, rw] = s.outlineWidths ?? [s.half, s.half];
        expect(lw).toBeLessThanOrEqual(2.2);
        expect(rw).toBeLessThanOrEqual(2.2);
      }
    }
  });

  it('does not self-cross or fold edges around a tight hairpin turn inside one bridge outline', () => {
    // U-shaped hairpin cycleway ramp inside a single man_made=bridge outline (mirrors London footbridge geometry).
    const uRing: [number, number][] = [
      [-5.0, 20.0], [-5.0, 4.6], [-4.3, 3.2], [-2.0, 2.1], [-0.9, 2.1], [0.6, 3.2], [1.3, 4.0],
      [6.0, 20.0], [3.5, 20.0], [-1.3, 5.4], [-2.0, 5.8], [-2.5, 20.0], [-5.0, 20.0],
    ];
    const uBridge: OsmArea = { rings: [uRing.map(([x, z]) => at(x, z))], tags: { man_made: 'bridge', layer: '1' } };
    const pts: [number, number][] = [
      [-3.5, 20.0], [-3.5, 6.1], [-3.9, 5.0], [-3.5, 4.6], [-2.4, 3.9], [-1.3, 3.9], [-0.5, 3.9], [-0.2, 5.0], [4.7, 20.0],
    ];
    const run: DeckRun = {
      bridge: true, earth: 0, layer: 1, level: true,
      stations: pts.map(([x, z], i) => {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const legs = [];
        if (i > 0) {
          const dx = pts[i - 1][0] - x, dz = pts[i - 1][1] - z, l = Math.hypot(dx, dz);
          legs.push({ dir: [dx / l, dz / l] as [number, number], half: 1 });
        }
        if (i + 1 < pts.length) {
          const dx = pts[i + 1][0] - x, dz = pts[i + 1][1] - z, l = Math.hypot(dx, dz);
          legs.push({ dir: [dx / l, dz / l] as [number, number], half: 1 });
        }
        const j = deckJoint([x, z], legs);
        const edges = i + 1 < pts.length ? j[j.length - 1] : { l: j[0].r, r: j[0].l };
        return { x, z, d: i * 2, y: 24, ground: 20, groundL: 20, groundR: 20, nx: (b[1] - a[1]) / len, nz: -(b[0] - a[0]) / len, half: 1, ...edges };
      }),
    };
    fitBridgeOutlines([run], [uBridge], enu);
    for (const s of run.stations) {
      const [lw, rw] = s.outlineWidths ?? [s.half, s.half];
      expect(lw).toBeLessThanOrEqual(2.2);
      expect(rw).toBeLessThanOrEqual(2.2);
    }
    // Widening must not fold edges backwards on any widened segment.
    for (let i = 0; i + 1 < run.stations.length; i++) {
      const a = run.stations[i], b = run.stations[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z;
      if (a.outlineWidths?.[0] !== undefined || b.outlineWidths?.[0] !== undefined) {
        const la = a.l ?? [a.x + a.nx * a.half, a.z + a.nz * a.half];
        const lb = b.l ?? [b.x + b.nx * b.half, b.z + b.nz * b.half];
        expect((lb[0] - la[0]) * dx + (lb[1] - la[1]) * dz).toBeGreaterThan(0);
      }
      if (a.outlineWidths?.[1] !== undefined || b.outlineWidths?.[1] !== undefined) {
        const ra = a.r ?? [a.x - a.nx * a.half, a.z - a.nz * a.half];
        const rb = b.r ?? [b.x - b.nx * b.half, b.z - b.nz * b.half];
        expect((rb[0] - ra[0]) * dx + (rb[1] - ra[1]) * dz).toBeGreaterThan(0);
      }
    }
  });

  it('rejects widening when a ray or widened edge spans open space outside a concave bridge outline', () => {
    // U-shaped courtyard: two parallel legs at x=-10 and x=+10 connected at z in [10, 14], open gap between x=-8 and x=+8 for z<10.
    const cRing: [number, number][] = [
      [-12, 0], [-8, 0], [-8, 10], [8, 10], [8, 0], [12, 0], [12, 14], [-12, 14], [-12, 0],
    ];
    const cBridge: OsmArea = { rings: [cRing.map(([x, z]) => at(x, z))], tags: { man_made: 'bridge', layer: '1' } };
    // Station 0 sits at the courtyard corner z=10 with a slightly skewed normal aiming into the bridge apron at z>10,
    // which would stretch the right edge from x=+8 down to (-9, 0) straight across the open courtyard.
    const run: DeckRun = {
      bridge: true, earth: 0, layer: 1, level: true,
      stations: [
        { x: -10, z: 10, d: 0, y: 24, ground: 20, groundL: 20, groundR: 20, nx: -0.99, nz: -0.14, half: 1 },
        { x: -10, z: 0, d: 10, y: 24, ground: 20, groundL: 20, groundR: 20, nx: -1, nz: 0, half: 1 },
      ],
    };
    fitBridgeOutlines([run], [cBridge], enu);
    expect((run.stations[0].outlineWidths?.[1] ?? 1)).toBeLessThanOrEqual(2.2);
  });
});
