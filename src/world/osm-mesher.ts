import { joinMeshes, packMesh, type MeshScratch, type PackedMesh } from './mesh-buffers';
import { CROP_ROWS_SIZE, writeCropRows, type CropRows } from './crop-rows';
import { cropEdges } from './crop-edges';
import earcut from 'earcut';
import { colour, colourOf, ELEVATED_SURFACE_FLAG, ICE_ROAD_LINE_INDEX, ICE_ROAD_RAMP, isMaterial, LUT_SIZE, ROAD_EDGE, ROAD_MARK, streetLampValue, STREET_LAMP, RAMP, rampIndex, rgbOf, snowy, TIMBER_DECK_UV, withGlow, ZEBRA_WHITE, type RGB } from '../engine/palette';
import { areaSurfaceRamp, DEFAULT_AREA_STYLES, type AreaStyles } from './area-styles';
import type { FaceColor } from './landsat';
import { enuToLatLon, gridLatLon, latLonToEnu, tileBounds, tileCenter, tileLattice, tileSizeMeters, type Tile } from './geodesy';
import { buildBuildingMesh, hangarTargets, WINDOW_ATTR_FLOATS } from './building-mesher';
import { areaFlow, CHANNEL_RAMP, flowRamp, flowingWater, type FlowAt } from './water-flow';
import { clipTileData } from './clip';
import { INSTANCE, LAMP_SHAPE, lampArmTip, lampHead, pushInstance } from './props-mesher';
import { LENS, LENS_OUT, LENS_RGB, lensCorners, lensY, WALK_SCALE } from './traffic-signals';
import { SIGN_KINDS, SIGN_SHAPE } from './road-signs';
import { isLitPitch, pitchFrame } from './pitch-markings';
import { aerowayMarkings, apronJunctionCuts, apronServiceWidth, SQUARE_ENDS } from './aeroway-markings';
import { MAX_TRIM_M } from './junctions';
export { PITCH_LIT_MIN_M2 } from './pitch-markings';
import { TrafficBuilder, trafficFlow, trafficLanes, waySeed } from './traffic';
export { FORK_TAPER_M, ROAD_EDGE, ROAD_MARK, ROAD_MARK_END_M, ROAD_TAPER_M, ROAD_U_BASE, TRACK_EDGE } from '../engine/palette';
import type { LonLat, OsmArea, OsmDetail, OsmLine, OsmPoint, OsmTileData } from './osm-types';
import type { HeightSampler } from './terrain-source';
import { VEGETATION, type Vegetation } from '../engine/grass';
import { faceVegetation, latticeToWorld, terrainFaceRamp, vegetationCover, type TerrainMeshData } from './terrain-mesher';
import type { SurfaceTin } from './surface-tin';
import { isSeaFace, latticeLocator } from './terrain-tin';
import { COVER_RANK, coverRamp, cumulative, groundRuns, isRailGround, isWaterCover, liftedJoints, liftedRuns, runPart, type CoverKind, type GroundCover } from './ground-cover';
import { buildRoadLevels, coverLifted, LIFT_EPS_M, type RoadLevels } from './road-levels';
import type { DeckHeightSampler } from './wall-mesher';
import { bridgeDecks, DECK_CLEAR_M, LANDING_BLEND_M, roadPullOf, type RoadSurface } from './road-pull';
import { buildRailInfrastructure, type RailInfrastructure } from './rail-infrastructure';
import type { RailHeight } from './rail-site-geometry';
import { buildRailSites } from './rail-sites';
import { DeckClearance } from './deck-clearance';
import { projectedStations } from './road-net';
import { TUNNEL_OPENING_M, type TunnelMouth } from './road-tunnels';
import { buildDecks, deckJoint, isTimberBridge, PARAPET_THICK_M, PATH_STRUCTURE, PIER_MIN_CLEAR_M, SLAB_THICK_M, type JointLeg, type DeckRun, type DeckStation } from './bridge-mesher';
import { bridgeOutlineAtEnds, fitBridgeOutlines, trimPathCorners, trimPathLanding } from './bridge-outlines';
import { buildCableStayedBridge } from './cable-stayed-bridge';
import { isLaidSurface, pavingRamp, pavingRamps, pavingSegment, poolRamp, surfaceMaterial } from './surface-materials';

import { apronServiceSegs, roadSurfaceSegs, lineNetwork, painted, ribbonGeom, ROUND_ENDS, timberDeckSegs, trackSegs, type P2, type RibbonEnds, type VertexAttr } from './ribbon-shapes';
import { clipToBox, depthLevels, type LevelItem } from './depth-levels';
import {
  AEROWAY_LINE_BIAS, aerowayWidth, beltFilter, classifyArea, classifyLine, highwaySurfaceRamp, isBridge, isIceRoad, isLitRoad, isOnewayRoad, isTunnel, LIT_ROAD_GLOW, PISTE_BIAS, pisteRamp, pisteWidth,
  PITCH_GLOW, PITCH_LINE_BIAS, RAIL_ZONE_WIDTH_M, RAIL_ZONE_RAMP, ROAD_RANK_STEP_M, ROAD_TIE_M, roadLayer, roadPriority,
  SHOULDER_RAMP, tieBreak, UNLIT_ROAD_GLOW,
} from './way-styles';
export {
  AEROWAY_AREA_BIAS, AEROWAY_LINE_BIAS, BALLAST_RAMP, BALLAST_WIDTH_M, CAR_PARK_BIAS, classifyLine, DIRT_ROAD_RAMP, GRAVEL_ROAD_RAMP, isLitRoad,
  isOnewayRoad, isOpenCarPark, isTunnel, LIT_ROAD_GLOW, osmWidthM, PAVING_RAMP, PITCH_BIAS, PITCH_GLOW, PITCH_LINE_BIAS, RAIL_ZONE_WIDTH_M, RAIL_ZONE_RAMP,
  roadClassWidth, roadLayer, roadMarks, roadPriority, roadRank, ROAD_RANK_STEP_M, ROAD_TIE_M, SHOULDER_RAMP, TRAIL_RAMP,
  UNLIT_ROAD_GLOW, waterwayWidth,
} from './way-styles';

export interface OsmMeshOptions {
  tile: Tile;
  detail: OsmDetail;
  data: OsmTileData;
  sampleHeight: HeightSampler;
  /** Max horizontal triangle edge before subdivision; defaults from tile size. */
  maxEdgeMeters?: number;
  /** include building geometry (default true); the game builds it as a separate mesh */
  buildings?: boolean;
  /**
   * The terrain the mesh lies on. With it, areas are cut by the terrain's faces and every piece
   * lies on its face; without it they are draped on `sampleHeight` (subdivided to maxEdgeMeters).
   */
  tin?: SurfaceTin;
  /**
   * Imagery colour of a TIN face (the terrain mesh's own). With it, filtered areas (AreaStyle.filter)
   * take the colour of the face under each piece blended with their filter (area-styles).
   */
  faceColor?: FaceColor;
  /** filters of the areas over the imagery (area style editor); DEFAULT_AREA_STYLES by default */
  areaStyles?: AreaStyles;
  /** Leave area filters to the editor's shader. */
  liveAreaColours?: boolean;
  /**
   * The tile's roads with their heights (surface-tin.ts), the TIN built under them. A bridge then
   * runs at its own height (H and its lift), whatever the ground under it; every other way lies
   * on the TIN, which is its road surface.
   */
  roads?: RoadSurface;
  /**
   * The ground covers the TIN was built with (its `cover` per face); used near ('full') only. With
   * both, the ground is one layer: the carriageway and ballast faces of the TIN go to
   * `roads` and its water faces to `water`, on its own vertices, lifted by nothing; the areas, the
   * pitch markings and the helipads are the terrain's (terrain-mesher), not drawn here; of a way only
   * its lifted stretches are ribbons (with their lift, no bias, square where they meet the ground's
   * ways), but a way the TIN's budget dropped (`tin.loose`), drawn as without the cover yet on the
   * faces too (no bias), over the ground and over each other by its depth level (depth-levels.ts,
   * OsmMeshData.depthLevels), and an area or water it dropped (`tin.looseShapes`), drawn over the
   * faces that are not its own, under the ribbons; neither over the face of a cover senior to it.
   * Areas are known for the cover's by their tags object (the same object
   * in `data`, as clip.ts keeps it): the cover must be built from this very `data`, in the same worker.
   */
  cover?: GroundCover;
}

/** metres a vertex of a ribbon is lifted over the ground under it (road-levels.ts), from its position */
type Lift = (p: { x: number; z: number }) => number;
/** a lifted ribbon has a vertex at least this often along it: the lift bends between the vertices */
const LIFT_STEP_M = 10;
/** a straight deck (straightDecks) is fitted to its way's ground and lift sampled this often, m */
const DECK_SAMPLE_M = 2;
/** a cover's shapes are fewer than this: a shape's index a share of a rank (shapeRank) */
const SHAPE_RANK_SPAN = 1e7;
/** a road lifted less than this has nothing built under it */
const DECK_MIN_LIFT_M = 0.3;
/** Allow for parapets and small offsets between a mapped fence and the drawn deck edge. */
const BARRIER_DECK_MARGIN_M = 2;
/**
 * how far a ribbon reaches from its centre line, × its half width and in metres more: a mitred
 * joint (a turn no sharper than a right angle, ribbon-shapes) reaches √2 half widths out
 */
const LOOSE_REACH = Math.SQRT2;
const LOOSE_MARGIN_M = 0.5;

/** the covers drawn as faces of the road mesh (the water's go to the water mesh; the rest are the terrain's) */
const FACE_KINDS: ReadonlySet<CoverKind> = new Set<CoverKind>(['carriageway', 'ballast']);

/** the covers a lifted ribbon barely over them gives way to (liftedRibbons onJunction) */
const JUNCTION_KINDS: ReadonlySet<CoverKind> = new Set<CoverKind>(['carriageway', 'ballast', 'runway', 'path']);
/** the covers a junction's shoulders (an overlay) are not drawn over: the ways' own, water and a railway's strip */
const OVERLAY_OFF: ReadonlySet<CoverKind> = new Set<CoverKind>(['runway', 'ballast', 'carriageway', 'shoulder', 'path', 'water', 'pool', 'railZone']);
/**
 * on a deck a carriageway's (a railway's) ribbon lies this far over a path's: a cycle track's link
 * across the bridge's carriageway (Lambeth Bridge's) goes under the road, not over its paint, metres
 */
const DECK_OVER_PATH_M = 0.03;
/** a lifted ribbon's piece lifted less than this over a junction's face is left out, metres */
const JUNCTION_LIFT_M = 0.5;
/**
 * a bridge's deck with its own height is drawn lifted only where it is this over the face under it,
 * whatever that face's cover, metres: lower, it lies on the face (the bed of a road along the bank a
 * bridge crosses holds the ground under the deck's end at the deck's own height)
 */
const DECK_FLOOR_M = DECK_CLEAR_M;

/** colour of a far road line: mid-lit asphalt (GL lines are not lit) */
const ROAD_LINE_INDEX = rampIndex(RAMP.ASPHALT, 8);
/** colour of a far railway line */
const RAIL_LINE_INDEX = rampIndex(RAMP.HULL_DARK, 7);

/** street lamps along lit roads: one every LAMP_SPACING_M, sides alternating; a one-way road keeps
 *  them on one side (see lampSide) */
export const LAMP_SPACING_M = 35;
export const LAMP_HEIGHT_M = LAMP_SHAPE.HEIGHT;
/** pole foot this far beyond the road edge; the arm reaches back over the road */
const LAMP_SETBACK_M = 1;

/**
 * the side of the way's drawing direction its lamps stand on: oneway=yes only to the right,
 * oneway=-1 only to the left, anything else alternating (0)
 */
export function lampSide(tags: Record<string, string>): 1 | -1 | 0 {
  if (tags.oneway === 'yes') return 1;
  if (tags.oneway === '-1') return -1;
  return 0;
}
const LAMP_RAMP = RAMP.HULL_DARK;
/**
 * the key of a row of lamps, its colour's (palette.ts streetLampValue): the street's name, else its
 * ref, else all its tags (the data carries no way ids: our own tiles number their ways afresh)
 */
export function streetLampKey(tags: Record<string, string>): string {
  return tags.name ?? tags.ref ?? Object.keys(tags).sort().map((k) => `${k}=${tags[k]}`).join(';');
}

export interface OsmMeshData extends TerrainMeshData {
  /** Position and normal of each vertex of the at-grade rail mask. */
  railGround: Float32Array;
  /** road ribbons (highway=*) with their shoulders and railway tracks, drawn only near like the buildings */
  roads: TerrainMeshData;
  /** per road vertex WINDOW_ATTR_FLOATS (WORLD_VS aWinUV, aWinEdge): zero, on a track u, v and TRACK_EDGE */
  roadAttrs: Float32Array;
  /** street lamp posts: instances of INSTANCE.LAMP (props-mesher TREE_STRIDE), drawn with the trees */
  lampPosts: Float32Array;
  /** the traffic lights (traffic-signals SIGNAL_STRIDE): their lenses lit each frame by their cycle */
  signals: Float32Array;
  /** the road signs (road-signs SIGN_STRIDE): the near ones' posts and plates drawn from their rows (signFaces) */
  signs: Float32Array;
  /**
   * water areas and river/canal ribbons, drawn after the drape without writing depth: whatever
   * comes after (roads first of all) always shows over the water
   */
  water: TerrainMeshData;
  /**
   * what carries the lifted roads (bridge-mesher.ts): slabs, parapets and piers of the bridges, the
   * embankments of their approaches; solid like the buildings, and drawn with them
   */
  bridges: TerrainMeshData & { attrs?: Float32Array };
  bridgeBeacons: Float32Array;
  /** The top of a nearby raised way on the requested layer, in tile ENU. */
  deckHeight?: DeckHeightSampler;
  /** Catenary and railway signals on the same height profile as their tracks. */
  railInfrastructure?: RailInfrastructure;
  railSites?: ReturnType<typeof buildRailSites>;
  /** far stand-in for the roads: GL line vertex pairs (x, y, z, palette index) on the terrain */
  roadLines: Float32Array;
  /** pitch markings, drawn near: 1 px GL line vertex pairs (x, y, z, palette index) on the terrain */
  pitchLines: Float32Array;
  /**
   * Night: lamp light points (x, y, z, palette.ts streetLampValue). The visible ones come first,
   * in INSTANCE.LAMP order. The tail contains illumination without visible fixtures.
   */
  lamps: Float32Array;
  /**
   * per vertex of the drape, the roads and the water: its depth level (WORLD_VS aDepthLevel, 0 for
   * all but the ribbons of the ways the TIN dropped, with the cover: depth-levels.ts); empty when
   * the mesh has none (without the cover always)
   */
  depthLevels: Float32Array;
  roadDepthLevels: Float32Array;
  waterDepthLevels: Float32Array;
  /** cars on the roads (traffic.ts): the ways' pieces on the terrain and directed lanes with their stop lines */
  traffic: { ways: Float32Array; cars: Float32Array };
}

/** part [t0, t1] of segment p→q inside triangle `c` (lattice coordinates), or undefined */
function segmentInTriangle(p: P2, q: P2, c: [P2, P2, P2]): [number, number] | undefined {
  const turn = (c[1][0] - c[0][0]) * (c[2][1] - c[0][1]) - (c[1][1] - c[0][1]) * (c[2][0] - c[0][0]);
  if (turn === 0) return undefined;
  const sign = turn > 0 ? 1 : -1;
  let t0 = 0, t1 = 1;
  for (let e = 0; e < 3; e++) {
    const a = c[e], b = c[(e + 1) % 3];
    const side = (x: number, y: number) => sign * ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]));
    const sp = side(p[0], p[1]), sq = side(q[0], q[1]);
    if (sp < 0 && sq < 0) return undefined;
    if (sp < 0) t0 = Math.max(t0, sp / (sp - sq));
    else if (sq < 0) t1 = Math.min(t1, sp / (sp - sq));
  }
  return t1 > t0 + 1e-9 ? [t0, t1] : undefined;
}

/** convex polygon `subject` cut to the triangle `clip` (Sutherland–Hodgman); lattice coordinates */
function clipToTriangle(subject: P2[], clip: [P2, P2, P2]): P2[] {
  const turn = (clip[1][0] - clip[0][0]) * (clip[2][1] - clip[0][1]) - (clip[1][1] - clip[0][1]) * (clip[2][0] - clip[0][0]);
  if (turn === 0) return [];
  const sign = turn > 0 ? 1 : -1;
  let out = subject;
  for (let e = 0; e < 3 && out.length; e++) {
    const a = clip[e], b = clip[(e + 1) % 3];
    const side = (p: P2) => sign * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
    const next: P2[] = [];
    for (let k = 0; k < out.length; k++) {
      const p = out[k], q = out[(k + 1) % out.length];
      const sp = side(p), sq = side(q);
      if (sp >= 0) next.push(p);
      if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
        const t = sp / (sp - sq);
        next.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
    out = next;
  }
  return out;
}

/** a mesh vertex: tile-centre world metres */
interface Vtx {
  x: number;
  z: number;
  y: number;
}
interface Pt extends Vtx {
  lon: number;
  lat: number;
}

/** the floodlight poles stand this far out from the pitch's corners, metres */
const PITCH_LAMP_SETBACK_M = 1.5;
/** pitch markings: white paint (the snow ramp, well lit) in the palette of the day */
export const PITCH_LINE_INDEX = rampIndex(RAMP.SNOW, 10);
/** on a floodlit pitch: the same from the brightest street-lit copy (the plain one by day, buildLUT) */
export const LIT_PITCH_LINE_INDEX = PITCH_GLOW * LUT_SIZE + PITCH_LINE_INDEX;

/** shape of a tunnel portal: an arch tube from the mouth into the hill, metres */
const PORTAL = {
  /** between the carriageway's edge and the wall */
  CLEARANCE: 1,
  /** the shell's thickness */
  WALL: 1.2,
  /** walls rise this high above the road before the arch springs */
  SPRING: 2.5,
  /** the arch's rise over the springing line at most (a wide road gets a flat arch, not a dome) */
  RISE: 5,
  /** walls reach this far below the road, so no gap opens on a slope */
  FOOT: 1.5,
  /** tube rings this far apart along the tunnel */
  STEP: 6,
  /** the tube ends where the hill buries it, at most this long (and half the tunnel) */
  MAX: 120,
  /** sides of the arch */
  SIDES: 10,
};
/** A road portal's lining projects over the start of the approach and disappears under the roof. */
const ROAD_PORTAL = { CLEARANCE: 0.5, WALL: 0.55, SPRING: 3.6, PROJECTION: 2.4, REVEAL_STEP: 0.25, CUT_REACH: 18 };
/**
 * a pedestrian underpass's way in: not a tube into a hill but a box over the stairs down, metres
 * (CANOPY_WALL / CANOPY_ROOF its colours)
 */
const CANOPY = {
  /** the footways that go under a street this way */
  KINDS: new Set(['footway', 'steps', 'pedestrian', 'path']),
  /** between the path's edge and the side wall */
  CLEARANCE: 0.4,
  /** the box's inside walls at least this far apart */
  MIN_WIDTH: 2.6,
  /** over the stairs: this long along the way, at most (and at most the way) */
  LENGTH: 7,
  /** the walls' height over the ground at the mouth */
  HEIGHT: 2.6,
  /** the roof slab's thickness, and how far it reaches past the walls */
  ROOF: 0.3,
  EAVE: 0.35,
  /** the opening's top this far under the walls' top */
  LINTEL: 0.5,
  /** a mouth this close to a mapped building's wall is that building's way in */
  AT_BUILDING_M: 1.5,
  /** the dark of the stairs this far in from the front */
  RECESS: 0.4,
  /** walls reach this far below the ground's lowest point under the box, so no gap opens on a slope */
  FOOT: 0.6,
};
/** a canopy's walls: glazed panels in a pale metal frame */
const CANOPY_WALL = colour(176, 186, 190);
/** a canopy's roof: painted sheet metal */
const CANOPY_ROOF = colour(84, 104, 122);
/** the tube's inside and its far cap: the dark of a tunnel seen from outside */
const TUNNEL_DARK = colour(16, 16, 18);
const TUNNEL_LINING = colour(77, 75, 71);
/** the tube's outside when there is no imagery under it */
const TUNNEL_EARTH = colour(112, 94, 70);

export function buildOsmMesh(opts: OsmMeshOptions): OsmMeshData {
  const { tile, sampleHeight } = opts;
  // only this tile's share: the drape knows no terrain beyond the tile border
  const data = clipTileData(opts.data, tile);
  const center = tileCenter(tile);
  const maxEdge = opts.maxEdgeMeters ?? Math.max(120, Math.min(500, tileSizeMeters(tile) / 12));
  // far 'large' layer sits slightly lower so the near 'full' layer wins depth where they overlap
  const biasScale = opts.detail === 'large' ? 0.4 : 1;
  // attrs: per vertex WINDOW_ATTR_FLOATS (WORLD_VS aWinUV, aWinEdge) where the mesh carries them;
  // faceOf: per vertex the TIN face it lies on (onFaces), where the mesh keeps them (what lies on the ground's faces: flushLoose)
  interface Out extends MeshScratch { flowAt?: FlowAt; faceOf?: number[]; crop?: { frame: CropRows; coords: number[] } }
  /** whether a piece on a face of cover `cover` (−1: none), TIN face `face`, its vertices lifted `lifts`, is left out (onFaces) */
  type LeftOut = (cover: number, lifts: number[] | undefined, face: number) => boolean;
  /** the least lift of a lifted ribbon's piece over its face, and where what is lower goes, on the face (onFaces) */
  interface Floor { clear: number | ((p: P2) => number); low: (cover: number) => Out | undefined; joinRoad?: boolean }
  const main: Out = { verts: [], ramps: [] };
  const railGround: Out = { verts: [], ramps: [] };
  const roads: Out = { verts: [], ramps: [], attrs: [] };
  const water: Out = { verts: [], ramps: [] };
  const roadLines: number[] = [];
  const pitchLines: number[] = [];
  const lamps: number[] = [];
  const illuminationLamps: number[] = [];
  const lampPosts: number[] = [];
  const deckClearance = new DeckClearance();
  const signals: number[] = [];
  const signs: number[] = [];

  const enu = (lon: number, lat: number): [number, number] => {
    const [e, n] = latLonToEnu(center, lat, lon, 0);
    return [e, -n];
  };
  const groundY = (lon: number, lat: number, bias: number): number => Math.max(sampleHeight(lon, lat), 0) + bias * biasScale;
  const makePt = (lon: number, lat: number, y: number): Pt => {
    const [x, z] = enu(lon, lat);
    return { lon, lat, x, z, y };
  };

  /** `normal`: a piece lying on a face of the ground takes the face's (its own, from a sliver's corners, was a hair off it) */
  const emitTri = (a: Vtx, b: Vtx, c: Vtx, ramp: number, out: Out = main, attr?: VertexAttr, normal?: readonly [number, number, number]): void => {
    const e1x = b.x - a.x, e1y = b.y - a.y, e1z = b.z - a.z;
    const e2x = c.x - a.x, e2y = c.y - a.y, e2z = c.z - a.z;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    nx /= len; ny /= len; nz /= len;
    if (normal) [nx, ny, nz] = normal;
    if (out.flowAt) ramp = out.flowAt((a.x + b.x + c.x) / 3, (a.z + b.z + c.z) / 3);
    if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
    for (const p of [a, b, c]) {
      out.verts.push(p.x, p.y, p.z, nx, ny, nz);
      out.ramps.push(ramp);
      if (out.attrs) {
        if (attr) out.attrs.push(...attr(p));
        else out.attrs.push(0, 0, 0, 0, 0);
      }
    }
  };

  const mid = (a: Pt, b: Pt, bias: number, flatY?: number): Pt => {
    const lon = (a.lon + b.lon) / 2;
    const lat = (a.lat + b.lat) / 2;
    const y = flatY ?? groundY(lon, lat, bias);
    return makePt(lon, lat, y);
  };
  const edgeLen = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.z - b.z);

  const subdivide = (a: Pt, b: Pt, c: Pt, ramp: number, bias: number, depth: number): void => {
    const longest = Math.max(edgeLen(a, b), edgeLen(b, c), edgeLen(c, a));
    if (longest <= maxEdge || depth >= 7) {
      emitTri(a, b, c, ramp);
      return;
    }
    const ab = mid(a, b, bias);
    const bc = mid(b, c, bias);
    const ca = mid(c, a, bias);
    subdivide(a, ab, ca, ramp, bias, depth + 1);
    subdivide(ab, b, bc, ramp, bias, depth + 1);
    subdivide(ca, bc, c, ramp, bias, depth + 1);
    subdivide(ab, bc, ca, ramp, bias, depth + 1);
  };

  // --- areas on the terrain's own faces ---
  const tin = opts.tin;
  /** the covers of the TIN's faces: with them the ground is one layer (OsmMeshOptions.cover) */
  const cover = opts.detail === 'full' && opts.cover && tin?.cover ? opts.cover : undefined;
  /** the areas with a shape among the covers (by the tags object of the whole, which the clipped share keeps): the terrain draws them */
  const coveredAreas = cover ? new Set(cover.shapes.filter((s) => 'rings' in s.source).map((s) => s.source.tags)) : undefined;
  const faces = tin
    ? tin.tris.map((t, fi) => {
        const c: [P2, P2, P2] = [[tin.vx[t.a], tin.vy[t.a]], [tin.vx[t.b], tin.vy[t.b]], [tin.vx[t.c], tin.vy[t.c]]];
        // the mesh draws water and anything below it at 0 m
        const h = [Math.max(0, tin.vh[t.a]), Math.max(0, tin.vh[t.b]), Math.max(0, tin.vh[t.c])];
        const det = (c[1][0] - c[0][0]) * (c[2][1] - c[0][1]) - (c[2][0] - c[0][0]) * (c[1][1] - c[0][1]);
        return {
          c, h, det,
          // its index among the TIN's faces
          id: fi,
          // its cover (an index into opts.cover's shapes), or −1
          cover: tin.cover ? tin.cover[fi] : -1,
          x0: Math.min(c[0][0], c[1][0], c[2][0]), x1: Math.max(c[0][0], c[1][0], c[2][0]),
          y0: Math.min(c[0][1], c[1][1], c[2][1]), y1: Math.max(c[0][1], c[1][1], c[2][1]),
        };
      }).filter((f) => f.det !== 0)
    : [];
  // faces by lattice cell, so a small piece looks at the few faces around it
  const g = tin?.grid ?? 1;
  const buckets: number[][] = Array.from({ length: g * g }, () => []);
  const cell = (v: number) => Math.max(0, Math.min(g - 1, Math.floor(v)));
  faces.forEach((f, fi) => {
    for (let j = cell(f.y0); j <= cell(f.y1); j++) for (let i = cell(f.x0); i <= cell(f.x1); i++) buckets[j * g + i].push(fi);
  });
  const seen = new Uint32Array(faces.length);
  let stamp = 0;
  /** faces whose bounding box overlaps the box, each once */
  const facesNear = (x0: number, y0: number, x1: number, y1: number): typeof faces => {
    stamp++;
    const found: typeof faces = [];
    for (let j = cell(y0); j <= cell(y1); j++) {
      for (let i = cell(x0); i <= cell(x1); i++) {
        for (const fi of buckets[j * g + i]) {
          if (seen[fi] === stamp) continue;
          seen[fi] = stamp;
          const f = faces[fi];
          if (f.x1 <= x0 || f.x0 >= x1 || f.y1 <= y0 || f.y0 >= y1) continue;
          found.push(f);
        }
      }
    }
    return found;
  };
  /** a lattice point on face f, `bias` metres above it */
  const onFace = (f: (typeof faces)[number], x: number, y: number, bias: number): Pt => {
    const w1 = ((x - f.c[0][0]) * (f.c[2][1] - f.c[0][1]) - (f.c[2][0] - f.c[0][0]) * (y - f.c[0][1])) / f.det;
    const w2 = ((f.c[1][0] - f.c[0][0]) * (y - f.c[0][1]) - (x - f.c[0][0]) * (f.c[1][1] - f.c[0][1])) / f.det;
    const ll = gridLatLon(tile, x, y, tin!.grid);
    return makePt(ll.lon, ll.lat, f.h[0] * (1 - w1 - w2) + f.h[1] * w1 + f.h[2] * w2 + bias * biasScale);
  };
  /** the TIN's lattice point of a lon/lat (only with the TIN) */
  const latticeOf = tin ? tileLattice(tile, tin.grid) : undefined;
  const toLattice = (p: LonLat): P2 => latticeOf!(p);
  /** imagery colour of a face, once per face (undefined: none, a material ramp) */
  const faceRgb = new Map<(typeof faces)[number], RGB | undefined>();
  const imageryOf = (f: (typeof faces)[number]): RGB | undefined => {
    if (!opts.faceColor) return undefined;
    if (faceRgb.has(f)) return faceRgb.get(f);
    const packed = opts.faceColor(f.c[0][0], f.c[0][1], f.c[1][0], f.c[1][1], f.c[2][0], f.c[2][1]);
    const rgb = isMaterial(packed) ? undefined : rgbOf(packed);
    faceRgb.set(f, rgb);
    return rgb;
  };
  /** one triangle of an area, cut by every terrain face under it: each piece lies on its face */
  /**
   * `over`: whether a piece on a face of that cover (and that index among the TIN's faces), lifted so
   * (its vertices' lifts; undefined: none), is left out; `floor`: what is left of it is drawn only where it is lifted `clear` over its face,
   * the rest of it on the face itself, into `low` of the face's cover (undefined: left out)
   */
  /**
   * Each face's unit normal, as the pieces on it are placed (onFace): every piece lying on a face lit
   * alike. Two pieces over each other on one face (two shapes of one depth level, a belt's band over
   * itself at its corners) took a normal each from their own corners, a hair apart, and the stepped
   * light made two greens of one lawn where their depths took turns (14/8186/5448)
   */
  const faceNormals = new Map<number, [number, number, number]>();
  const normalOf = (f: (typeof faces)[number]): [number, number, number] => {
    let n = faceNormals.get(f.id);
    if (!n) {
      const [a, b, c] = f.c.map(([x, y]) => onFace(f, x, y, 0));
      const e1x = b.x - a.x, e1y = b.y - a.y, e1z = b.z - a.z, e2x = c.x - a.x, e2y = c.y - a.y, e2z = c.z - a.z;
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x, len = Math.hypot(nx, ny, nz) || 1;
      n = ny < 0 ? [-nx / len, -ny / len, -nz / len] : [nx / len, ny / len, nz / len];
      faceNormals.set(f.id, n);
    }
    return n;
  };
  const onFaces = (tri: [P2, P2, P2], ramp: number, bias: number, out: Out = main, filter?: (base: RGB) => number, attr?: VertexAttr, lift?: Lift, over?: LeftOut, floor?: Floor): void => {
    const x0 = Math.min(tri[0][0], tri[1][0], tri[2][0]), x1 = Math.max(tri[0][0], tri[1][0], tri[2][0]);
    const y0 = Math.min(tri[0][1], tri[1][1], tri[2][1]), y1 = Math.max(tri[0][1], tri[1][1], tri[2][1]);
    for (const f of facesNear(x0, y0, x1, y1)) {
      // a face left out whatever the piece (no lift to weigh): before cutting the piece and placing its points
      if (!lift && over?.(f.cover, undefined, f.id)) continue;
      const piece = clipToTriangle(tri, f.c);
      if (piece.length < 3) continue;
      const pts = piece.map(([x, y]) => onFace(f, x, y, bias));
      const lifts = lift ? pts.map((p) => lift(p)) : undefined;
      if (lift && over?.(f.cover, lifts, f.id)) continue;
      if (lifts) pts.forEach((p, k) => { p.y += lifts[k]; });
      const clear = floor?.clear;
      const margins = lifts && clear !== undefined ? lifts.map((l, k) => l - (typeof clear === 'number' ? clear : clear(piece[k]))) : undefined;
      if (lifts && floor && margins?.some((m) => m < 0)) {
        // cut where its lift passes the floor along its edges (the piece as drawn is straight along them)
        const high: Pt[] = [], low: Pt[] = [];
        const on = floor.low(f.cover);
        const seam = on && floor.joinRoad ? new Map<Pt, Pt>() : undefined;
        for (let k = 0; k < pts.length; k++) {
          const n = (k + 1) % pts.length, la = lifts[k], lb = lifts[n];
          const ma = margins[k], mb = margins[n];
          if (ma >= 0) high.push(pts[k]);
          else low.push({ ...pts[k], y: pts[k].y - la });
          if ((ma >= 0) === (mb >= 0)) continue;
          const t = ma / (ma - mb), cut = onFace(f, piece[k][0] + (piece[n][0] - piece[k][0]) * t, piece[k][1] + (piece[n][1] - piece[k][1]) * t, bias);
          const raised = { ...cut, y: cut.y + la + (lb - la) * t };
          low.push(cut);
          high.push(raised);
          seam?.set(raised, cut);
        }
        // what is under the floor lies on the face itself
        if (on) {
          for (let k = 1; k + 1 < low.length; k++) emitTri(low[0], low[k], low[k + 1], ramp, on, attr, normalOf(f));
          if (on.faceOf) while (on.faceOf.length < on.ramps.length) on.faceOf.push(f.id);
        }
        if (high.length < 3) continue;
        // The two pieces of the road must share a surface across the cut, even at different heights.
        if (seam) for (let k = 0; k < high.length; k++) {
          const a = high[k], b = high[(k + 1) % high.length];
          const groundA = seam.get(a), groundB = seam.get(b);
          if (!groundA || !groundB) continue;
          emitTri(a, b, groundB, ramp, out, attr, [0, 1, 0]);
          emitTri(a, groundB, groundA, ramp, out, attr, [0, 1, 0]);
        }
        pts.length = 0;
        pts.push(...high);
      }
      const under = filter && imageryOf(f);
      const base = filter && under ? filter(under) : ramp;
      const col = out === roads && lifts?.some((l) => l >= DECK_CLEAR_M) ? (base | ELEVATED_SURFACE_FLAG) >>> 0 : base;
      // on the face (not lifted off it): the face's normal
      const flat = !lifts || lifts.every((l) => l === 0) ? normalOf(f) : undefined;
      for (let k = 1; k + 1 < pts.length; k++) {
        const first = out.ramps.length;
        emitTri(pts[0], pts[k], pts[k + 1], col, out, attr, flat);
        if (out.crop && out.ramps.length > first) {
          const { frame, coords } = out.crop;
          for (const p of [pts[0], pts[k], pts[k + 1]]) {
            const [x, y] = toLattice([p.lon, p.lat]);
            writeCropRows(coords, coords.length, frame, x, y);
          }
        }
      }
      if (out.faceOf) while (out.faceOf.length < out.ramps.length) out.faceOf.push(f.id);
    }
  };
  /** a segment cut by the terrain faces it crosses: GL line pairs lying on them */
  const lineOnFaces = (p: P2, q: P2, bias: number, out: number[], index: number, lift?: Lift): void => {
    const x0 = Math.min(p[0], q[0]), x1 = Math.max(p[0], q[0]);
    const y0 = Math.min(p[1], q[1]), y1 = Math.max(p[1], q[1]);
    // a box of zero width finds no face: widen it a hair
    for (const f of facesNear(x0 - 1e-6, y0 - 1e-6, x1 + 1e-6, y1 + 1e-6)) {
      const t = segmentInTriangle(p, q, f.c);
      if (!t) continue;
      for (const s of t) {
        const v = onFace(f, p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s, bias);
        out.push(v.x, v.y + (lift ? lift(v) : 0), v.z, index);
      }
    }
  };

  const buildArea = (area: OsmArea): void => {
    if (coveredAreas?.has(area.tags)) return;
    let style = classifyArea(area.tags, opts.areaStyles ?? DEFAULT_AREA_STYLES);
    if (!style) return;
    if (style.ramp === RAMP.POOL) style = { ...style, ramp: poolRamp(wholeRing(area).map(([lon, lat]) => enu(lon, lat))) };
    // a floodlit pitch is lit at night (its rect, from the whole outline: the same in every tile)
    if (area.tags.leisure === 'pitch' && litPitch(area)) style = { ...style, ramp: withGlow(style.ramp, PITCH_GLOW) };
    const flat: number[] = [];
    const holes: number[] = [];
    const lls: LonLat[] = [];
    area.rings.forEach((ring, ri) => {
      let pts = ring;
      if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) {
        pts = pts.slice(0, -1);
      }
      if (pts.length < 3) return;
      if (ri > 0) holes.push(lls.length);
      for (const [lon, lat] of pts) {
        flat.push(lon, lat);
        lls.push([lon, lat]);
      }
    });
    if (lls.length < 3) return;
    const tris = earcut(flat, holes.length ? holes : undefined, 2);

    const flowAt = style.ramp === RAMP.WATER ? areaFlow(area, tile, data.lines, ([lon, lat]) => enu(lon, lat)) : undefined;
    const wet = flowAt ? { ...water, flowAt } : water;
    if (style.water && tin) {
      // on the terrain faces like any area. A flat plane at the shore's highest point hung metres
      // over every water area that runs downhill — a canal mapped as an area beside its own line
      // floated above the ribbon of that line, a second copy of it (14/9517/6398)
      const lp = lls.map(toLattice);
      for (let i = 0; i < tris.length; i += 3) onFaces([lp[tris[i]], lp[tris[i + 1]], lp[tris[i + 2]]], style.ramp, style.bias, wet);
      return;
    }
    if (style.water) {
      // no TIN to lie on: a flat water plane at the sampled boundary height
      let level = 0;
      const outer = area.rings[0];
      const probes = Math.min(outer.length, 8);
      for (let i = 0; i < probes; i++) {
        const [lon, lat] = outer[Math.floor((i / probes) * outer.length)];
        level = Math.max(level, sampleHeight(lon, lat));
      }
      level = Math.max(level, 0) + style.bias * biasScale;
      const pts = lls.map(([lon, lat]) => makePt(lon, lat, level));
      for (let i = 0; i < tris.length; i += 3) emitTri(pts[tris[i]], pts[tris[i + 1]], pts[tris[i + 2]], style.ramp, wet);
      return;
    }

    if (tin) {
      // cut by the terrain's faces: a piece is coplanar with the face under it, so the terrain
      // cannot show through (a draped triangle spans its creases and it did, in saw-teeth)
      const lp = lls.map(toLattice);
      const { ramp, bias, kind, filter } = style;
      const colour = filter && ((base: RGB) => areaSurfaceRamp(base, filter, ramp, opts.liveAreaColours ? kind : undefined));
      for (let i = 0; i < tris.length; i += 3) onFaces([lp[tris[i]], lp[tris[i + 1]], lp[tris[i + 2]]], ramp, bias, main, colour);
      return;
    }
    const pts = lls.map(([lon, lat]) => makePt(lon, lat, groundY(lon, lat, style.bias)));
    for (let i = 0; i < tris.length; i += 3) {
      subdivide(pts[tris[i]], pts[tris[i + 1]], pts[tris[i + 2]], style.ramp, style.bias, 0);
    }
  };

  /** a pitch's outer ring in tile-centre ENU (x, z), without the closing point */
  const pitchRing = (area: OsmArea): [number, number][] => {
    const ring = area.rings[0] ?? [];
    const pts = ring.map(([lon, lat]) => enu(lon, lat));
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    return pts;
  };
  // Pitch lighting and pool tile direction use the whole outline. ClipTileData preserves the tags object.
  const wholeRings = new Map<Record<string, string>, LonLat[]>();
  for (const a of opts.data.areas) {
    if (a.tags.leisure === 'pitch' || a.tags.leisure === 'swimming_pool') wholeRings.set(a.tags, a.rings[0]);
  }
  const wholeRing = (area: OsmArea) => wholeRings.get(area.tags) ?? area.rings[0] ?? [];
  const litPitch = (area: OsmArea): boolean => isLitPitch(wholeRing(area));

  /**
   * A pitch's markings (big-field sports, 1 px lines on the terrain faces, this tile's share) and the
   * floodlights on the corners of its rectangle (those standing in this tile), arms over the pitch
   */
  const buildPitch = (area: OsmArea): void => {
    const ring = pitchRing(area);
    const pf = pitchFrame(ring, area.tags);
    if (!pf) return;
    const { rect: r, toXZ, segs, frame } = pf;
    const lattice = ([x, z]: [number, number]): P2 => {
      const ll = enuToLatLon(center, x, -z, 0);
      return toLattice([ll.lon, ll.lat]);
    };
    const lit = litPitch(area);
    // with the cover the markings are the terrain's (its pitchPaint faces)
    if (!cover) for (const [s0, t0, s1, t1] of segs ?? []) {
      lineOnFaces(lattice(frame(s0, t0)), lattice(frame(s1, t1)), PITCH_LINE_BIAS, pitchLines, lit ? LIT_PITCH_LINE_INDEX : PITCH_LINE_INDEX);
    }
    if (!lit) return;
    const g = tin!.grid;
    for (const [es, et] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const d = Math.hypot(r.length, r.width) || 1;
      const s = es * (r.length / 2 + PITCH_LAMP_SETBACK_M * r.length / d), t = et * (r.width / 2 + PITCH_LAMP_SETBACK_M * r.width / d);
      const [fx, fz] = toXZ(s, t);
      const [lx, ly] = lattice([fx, fz]);
      if (lx < 0 || ly < 0 || lx >= g || ly >= g) continue; // the neighbour tile's pole
      const ll = enuToLatLon(center, fx, -fz, 0);
      const y0 = Math.max(sampleHeight(ll.lon, ll.lat), 0);
      const yaw = Math.atan2(r.cz - fz, r.cx - fx);
      pushInstance(lampPosts, fx, y0, fz, 1, LAMP_RAMP, INSTANCE.LAMP, yaw);
      const h = lampHead(fx, y0, fz, yaw);
      lamps.push(h.x, h.y, h.z, streetLampValue(streetLampKey(area.tags)));
    }
  };

  const skipNonCarriageway = (i: number): boolean => cover!.shapes[i].kind !== 'carriageway';
  const roadSurface = (kind: CoverKind) => kind === 'carriageway' || kind === 'shoulder';
  const skipNonRoad = (i: number): boolean => !roadSurface(cover!.shapes[i].kind);
  const roadUnderPost = (at: LonLat, radius: number, skip = skipNonRoad): boolean => {
    if (!cover) return false;
    const [x, y] = toLattice(at);
    const r = radius * latticePerMetre;
    const onRoad = (x: number, y: number) => cover.locate(x, y, skip) >= 0;
    return onRoad(x, y) || onRoad(x - r, y - r) || onRoad(x - r, y + r) || onRoad(x + r, y - r) || onRoad(x + r, y + r);
  };

  /** Street lamps along a road: poles beside the carriageway and lenses facing back over it. */
  const placeLamps = (points: LonLat[], half: number, fixedSide: 1 | -1 | 0, tags: Record<string, string>, lift?: Lift, level = false): void => {
    const p = points.map(([lon, lat]) => enu(lon, lat));
    const value = streetLampValue(streetLampKey(tags));
    let next = LAMP_SPACING_M / 2;
    let walked = 0;
    // side 1 is to the right of the drawing direction (z points south: walking east, +z is right)
    let side: number = fixedSide || 1;
    for (let i = 0; i + 1 < p.length; i++) {
      const [ax, az] = p[i], [bx, bz] = p[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-6) continue;
      const dx = (bx - ax) / len, dz = (bz - az) / len;
      while (next <= walked + len) {
        const t = next - walked;
        const nx = -dz * side, nz = dx * side;
        next += LAMP_SPACING_M;
        if (!fixedSide) side = -side;
        const x = ax + dx * t, z = az + dz * t;
        const fx = x + nx * (half + LAMP_SETBACK_M), fz = z + nz * (half + LAMP_SETBACK_M);
        const raised = lift?.({ x, z }) ?? 0, elevated = raised >= DECK_CLEAR_M;
        const ll = enuToLatLon(center, elevated && level ? x : fx, -(elevated && level ? z : fz), 0);
        if (!elevated && roadUnderPost([ll.lon, ll.lat], LAMP_SHAPE.POLE_HALF * Math.SQRT2, skipNonCarriageway)) continue;
        // on a lifted road the lamp stands on the deck's edge
        const y0 = Math.max(sampleHeight(ll.lon, ll.lat), 0) + raised;
        const yaw = Math.atan2(-nz, -nx);
        const h = lampHead(fx, y0, fz, yaw);
        const covered = deckClearance.blocks([fx, y0, fz], [fx, y0 + LAMP_SHAPE.HEIGHT, fz], LAMP_SHAPE.POLE_HALF * Math.SQRT2, y0, tags) ||
          deckClearance.blocks([fx, y0 + LAMP_SHAPE.HEIGHT - LAMP_SHAPE.POLE_HALF, fz],
            lampArmTip(fx, y0, fz, yaw), Math.hypot(LAMP_SHAPE.HEAD_HALF, LAMP_SHAPE.POLE_HALF + LAMP_SHAPE.HEAD_DROP), y0, tags);
        const source = elevated ? value | STREET_LAMP.ELEVATED : value;
        if (covered) illuminationLamps.push(h.x, h.y, h.z, source);
        else {
          pushInstance(lampPosts, fx, y0, fz, 1, LAMP_RAMP, INSTANCE.LAMP, yaw);
          lamps.push(h.x, h.y, h.z, source);
        }
      }
      walked += len;
    }
  };

  /** lit=yes gives the extent of the lighting, but does not locate its fixtures. */
  const placeRailLights = (line: OsmLine, lift?: Lift): void => {
    const { points, tags } = line;
    const path = points.map(([lon, lat]) => enu(lon, lat));
    const stations = cumulative(path), length = stations[stations.length - 1];
    if (length < 1e-6) return;
    // Fit at least one pool to a short tagged section, including fragments at a tile edge.
    const count = Math.ceil(length / LAMP_SPACING_M), step = length / count;
    const bounds = tileBounds(tile), value = streetLampValue(streetLampKey(tags));
    let j = 1;
    for (let i = 0; i < count; i++) {
      const d = (i + 0.5) * step;
      while (stations[j] < d) j++;
      const t = (d - stations[j - 1]) / (stations[j] - stations[j - 1]);
      const [a, b] = [points[j - 1], points[j]];
      const lon = a[0] + (b[0] - a[0]) * t, lat = a[1] + (b[1] - a[1]) * t;
      if (lon < bounds.west || lon >= bounds.east || lat <= bounds.south || lat > bounds.north) continue;
      const [x, z] = enu(lon, lat);
      const raised = lift?.({ x, z }) ?? 0;
      const y = groundY(lon, lat, 0) + LAMP_HEIGHT_M + raised;
      illuminationLamps.push(x, y, z, raised >= DECK_CLEAR_M ? value | STREET_LAMP.ELEVATED : value);
    }
  };

  /** lattice units per metre: Mercator is conformal, so the same both ways inside the tile */
  const latticePerMetre = tin ? tin.grid / tileSizeMeters(tile) : 0;

  /** bridges over what they cross and the approaches to them: near, on the TIN (road-levels.ts) */
  const plainLevels = tin && opts.detail === 'full' ? buildRoadLevels(opts.data.lines, opts.data.areas, ([lon, lat]) => enu(lon, lat)) : undefined;
  const deckLandings = cover && tin && opts.roads ? roadPullOf(tile, tin.grid, opts.roads, true).deckLandings : undefined;
  /** with the cover: whether a way is lifted d metres along it, as the cover was cut (ground-cover.ts) */
  const coverLift = cover && plainLevels ? coverLifted(opts.roads, plainLevels, opts.roads && bridgeDecks(tile, tin!.grid, opts.roads, ([lon, lat]) => enu(lon, lat))) : undefined;
  const levels = straightDecks(plainLevels && opts.roads ? bridgeLevels(opts.roads, plainLevels) : plainLevels);
  /** with the cover: the ends of the ways where a lifted run ends, as the cover has them (ground-cover liftedJoints) */
  const coverJoints = coverLift ? liftedJoints(opts.data.lines, enu, toLattice, coverLift) : undefined;
  /** whether a way's lift is its own height over the ground (a carriageway of the roads with heights) */
  const ownHeight = (line: OsmLine): boolean => !!opts.roads && !!levels && 'own' in levels && !!(levels as RoadLevels & { own?(l: OsmLine): boolean }).own?.(line);
  /** whether a way's deck has a height of its own (ownHeight, or a straight deck): level across, whatever the ground under it */
  const levelDeck = (line: OsmLine): boolean => ownHeight(line) || !!levels?.straight(line);
  /** the ground under a mesh point (world metres), as the TIN's faces draw it */
  const groundUnder = (p: { x: number; z: number }): number => {
    const ll = enuToLatLon(center, p.x, -p.z, 0);
    return Math.max(sampleHeight(ll.lon, ll.lat), 0);
  };
  /** the ground under way `l`'s centre line `d` metres along it (where its lift is measured from) */
  function groundAlong(l: OsmLine, d: number): number {
    let left = d;
    for (let i = 1; i < l.points.length; i++) {
      const [ax, az] = enu(l.points[i - 1][0], l.points[i - 1][1]), [bx, bz] = enu(l.points[i][0], l.points[i][1]);
      const len = Math.hypot(bx - ax, bz - az);
      if (left <= len || i + 1 === l.points.length) {
        const t = len > 0 ? Math.max(0, Math.min(1, left / len)) : 0;
        return groundUnder({ x: ax + (bx - ax) * t, z: az + (bz - az) * t });
      }
      left -= len;
    }
    const [x, z] = enu(l.points[0][0], l.points[0][1]);
    return groundUnder({ x, z });
  }
  /**
   * A bridge's deck straight between what holds it up. A way tagged a bridge whose lift is over the
   * drawn ground (a path, a railway, a road without a height of its own) lifted to that ground plus
   * its lift took the ground's shape: a footway over a river 6–7 m up at the banks and 4 m over the
   * water, a V (14/9517/6398). Its deck is the upper hull of that profile along it instead: straight
   * between its ends and between the points that hold it highest, nowhere lower than its lift asks,
   * at its ends where it was (its approaches meet it as before); each run of it the lift lifts on its
   * own, so a long way tagged a bridge still comes down to the ground at LIFT_GRADE where it did.
   * A bridge mapped as several ways is one deck from end to end (each piece straightened alone sagged
   * where the ground under it did). A road with a height of its own has its deck straight already
   * (surface-tin straightBridges): its cover and the ground pulled to it agree with it.
   */
  function straightDecks(inner?: RoadLevels): (RoadLevels & { straight(line: OsmLine): boolean; own?(line: OsmLine): boolean }) | undefined {
    if (!inner) return undefined;
    const own = 'own' in inner ? (inner as RoadLevels & { own(l: OsmLine): boolean }).own : undefined;
    /**
     * A bridge mapped as several ways (Westminster Bridge: four): the ways end to end, each where it
     * lies along the whole (`off` metres from its start, `rev` drawn the other way) and how long it is.
     * Ways of one kind (a road, a railway), two of them at each joint and no more.
     */
    interface Chain { ways: Array<{ line: OsmLine; off: number; len: number; rev: boolean }>; runs: Array<{ d: number[]; h: number[] }> | null }
    const nodeKey = (p: LonLat): string => `${p[0]},${p[1]}`;
    const lengthOfWay = (line: OsmLine): number => {
      let len = 0;
      for (let i = 1; i < line.points.length; i++) {
        const [ax, az] = enu(line.points[i - 1][0], line.points[i - 1][1]), [bx, bz] = enu(line.points[i][0], line.points[i][1]);
        len += Math.hypot(bx - ax, bz - az);
      }
      return len;
    };
    const kindOf = (l: OsmLine): string => l.tags.railway ? 'r' : 'h';
    const bridgeEnds = new Map<string, OsmLine[]>();
    for (const l of opts.data.lines) {
      if (!isBridge(l.tags) || (!l.tags.highway && !l.tags.railway) || l.points.length < 2) continue;
      for (const p of [l.points[0], l.points[l.points.length - 1]]) {
        const list = bridgeEnds.get(nodeKey(p));
        if (list) list.push(l);
        else bridgeEnds.set(nodeKey(p), [l]);
      }
    }
    /** the way carrying `line` on at its end `at`, or undefined */
    const onFrom = (line: OsmLine, at: LonLat): OsmLine | undefined => {
      const here = bridgeEnds.get(nodeKey(at)) ?? [];
      if (here.length !== 2) return undefined;
      const o = here[0] === line ? here[1] : here[0];
      return o !== line && kindOf(o) === kindOf(line) ? o : undefined;
    };
    const chains = new Map<OsmLine, Chain | null>();
    const chainOf = (line: OsmLine): Chain | null => {
      let chain = chains.get(line);
      if (chain !== undefined) return chain;
      chain = null;
      if (isBridge(line.tags) && line.points.length >= 2) {
        // back to the first way, then on to the last
        let start = line, from = line.points[0];
        const seen = new Set<OsmLine>([line]);
        for (;;) {
          const o = onFrom(start, from);
          if (!o || seen.has(o)) break;
          seen.add(o);
          from = nodeKey(o.points[0]) === nodeKey(from) ? o.points[o.points.length - 1] : o.points[0];
          start = o;
        }
        const ways: Chain['ways'] = [];
        let cur: OsmLine | undefined = start, at = from, off = 0;
        const walked = new Set<OsmLine>();
        while (cur && !walked.has(cur)) {
          walked.add(cur);
          const rev = nodeKey(cur.points[0]) !== nodeKey(at), len = lengthOfWay(cur);
          ways.push({ line: cur, off, len, rev });
          off += len;
          at = rev ? cur.points[0] : cur.points[cur.points.length - 1];
          cur = onFrom(cur, at);
        }
        chain = { ways, runs: null };
        // its profile: the deck as it was (the ground under it and its lift), each lifted run's upper hull
        const runs: Array<{ d: number[]; h: number[] }> = [];
        let open: { d: number[]; h: number[] } | undefined;
        for (const w of ways) {
          const n = Math.max(1, Math.ceil(w.len / DECK_SAMPLE_M));
          for (let k = 0; k <= n; k++) {
            if (k === 0 && w !== ways[0] && open) continue; // the joint: the way before has it
            const dk = (w.len * k) / n, D = w.off + (w.rev ? w.len - dk : dk);
            const lift = inner.liftAt(w.line, dk);
            if (lift < LIFT_EPS_M) { open = undefined; continue; }
            if (!open) runs.push(open = { d: [], h: [] });
            const ground = groundAlong(w.line, dk);
            open.d.push(D);
            open.h.push(ground + lift);
          }
        }
        const hulls: Array<{ d: number[]; h: number[] }> = [];
        for (const r of runs) {
          // in order along the chain (a way drawn the other way gave its stations backwards)
          const order = r.d.map((_, k) => k).sort((a, b) => r.d[a] - r.d[b]);
          const d: number[] = [], h: number[] = [];
          for (const k of order) {
            const dk = r.d[k], hk = r.h[k];
            if (d.length && dk - d[d.length - 1] < 1e-6) { h[h.length - 1] = Math.max(h[h.length - 1], hk); continue; }
            // the upper hull: drop the last station while it lies on or under the chord past it
            while (d.length >= 2 && (h[h.length - 1] - h[h.length - 2]) * (dk - d[d.length - 2]) <= (hk - h[h.length - 2]) * (d[d.length - 1] - d[d.length - 2])) {
              d.pop();
              h.pop();
            }
            d.push(dk);
            h.push(hk);
          }
          if (d.length >= 2) hulls.push({ d, h });
        }
        chain.runs = hulls.length ? hulls : null;
        if (!chain.runs) chain = null;
      }
      if (chain) for (const w of chain.ways) chains.set(w.line, chain);
      else chains.set(line, null);
      return chain;
    };
    /** per way: its lifted runs on its chain (stations in the chain's metres), or null for a way not straightened */
    const hullOf = (line: OsmLine): Array<{ d: number[]; h: number[] }> | null => (!own?.(line) && inner.maxLift(line) >= LIFT_EPS_M ? chainOf(line)?.runs ?? null : null);
    /** where `d` metres along `line` lies along its chain */
    const onChain = (line: OsmLine, d: number): number => {
      const w = chainOf(line)!.ways.find((x) => x.line === line)!;
      return w.off + (w.rev ? w.len - d : d);
    };
    const liftAt = (line: OsmLine, d: number): number => {
      const runs = hullOf(line);
      if (!runs) return inner.liftAt(line, d);
      const D = onChain(line, d);
      const hull = runs.find((r) => D >= r.d[0] - 1e-6 && D <= r.d[r.d.length - 1] + 1e-6);
      if (!hull) return inner.liftAt(line, d);
      let i = 0;
      while (i + 2 < hull.d.length && hull.d[i + 1] < D) i++;
      const t = hull.d[i + 1] > hull.d[i] ? Math.max(0, Math.min(1, (D - hull.d[i]) / (hull.d[i + 1] - hull.d[i]))) : 0;
      return Math.max(0, hull.h[i] + (hull.h[i + 1] - hull.h[i]) * t - groundAlong(line, d));
    };
    /** the straightened bridges by their tags (a tile's share of a line keeps the whole line's) */
    const byTags = new Map<Record<string, string>, OsmLine[]>();
    for (const l of opts.data.lines) {
      if (!isBridge(l.tags)) continue;
      const list = byTags.get(l.tags);
      if (list) list.push(l);
      else byTags.set(l.tags, [l]);
    }
    return {
      ...(own ? { own } : {}),
      straight: (line) => !!hullOf(line),
      liftAt,
      maxLift: (line) => {
        if (!hullOf(line)) return inner.maxLift(line);
        const len = lengthOfWay(line), n = Math.max(1, Math.ceil(len / DECK_SAMPLE_M));
        let top = inner.maxLift(line);
        for (let k = 0; k <= n; k++) top = Math.max(top, liftAt(line, (len * k) / n));
        return top;
      },
      liftNear: (tags, x, z) => {
        const lines = (byTags.get(tags) ?? []).filter((l) => hullOf(l));
        if (!lines.length) return inner.liftNear(tags, x, z);
        let best = Infinity, lift = 0;
        for (const l of lines) {
          let at = 0;
          for (let i = 1; i < l.points.length; i++) {
            const [ax, az] = enu(l.points[i - 1][0], l.points[i - 1][1]), [bx, bz] = enu(l.points[i][0], l.points[i][1]);
            const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
            const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
            const dist = (x - ax - dx * t) ** 2 + (z - az - dz * t) ** 2;
            if (dist < best) {
              best = dist;
              lift = liftAt(l, at + Math.sqrt(l2) * t);
            }
            at += Math.sqrt(l2);
          }
        }
        return lift;
      },
      liftedTags: (tags) => inner.liftedTags(tags),
    };
  }

  /**
   * With the roads' own heights: of the carriageways with a height (the network's ways), only the
   * bridges are lifted, to their height, over the ground left as it was under them (the approaches
   * lie on ground pulled up to them; a footbridge's, NetWay.approach, are lifted like it where they
   * climb to it). A lift is the bridge's height less the ground under its centre
   * line. Every other way (railways, paths, a road without a height) lifts as without them.
   */
  function bridgeLevels(roads: RoadSurface, plain: RoadLevels): RoadLevels & { own(line: OsmLine): boolean } {
    const { net, z } = roads;
    const wayOf = new Map<OsmLine, number>();
    const byTags = new Map<Record<string, string>, number[]>();
    net.ways.forEach((w, k) => {
      for (let i = w.first; i < w.first + w.count; i++) if (!Number.isFinite(z[i])) return;
      wayOf.set(w.line, k);
      const l = byTags.get(w.line.tags);
      if (l) l.push(k);
      else byTags.set(w.line.tags, [k]);
    });
    const byStation = new Map<number, number[]>();
    function stations(k: number): number[] {
      let along = byStation.get(k);
      if (!along) {
        const w = net.ways[k];
        // Deck and cover cuts both use distances in the projected polyline.
        along = w.bridge && coverLift
          ? projectedStations(net, w, ([lon, lat]) => enu(lon, lat))
          : Array.from({ length: w.count }, (_, i) => net.samples[w.first + i].d);
        byStation.set(k, along);
      }
      return along;
    }
    /** the centre line of way k at station d: lon, lat and height */
    const axis = (k: number, d: number): [number, number, number] => {
      const w = net.ways[k];
      const along = stations(k), last = w.count - 1;
      let i = 0;
      while (i < last && along[i + 1] < d) i++;
      const j = Math.min(last, i + 1), a = net.samples[w.first + i], b = net.samples[w.first + j];
      const t = along[j] > along[i] ? Math.max(0, Math.min(1, (d - along[i]) / (along[j] - along[i]))) : 0;
      const za = z[w.first + i], zb = z[w.first + j];
      return [a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t, za + (zb - za) * t];
    };
    const liftOf = (k: number, d: number): number => {
      const w = net.ways[k];
      if (!w.bridge) return 0;
      // a footbridge's approach: lifted only where it is a deck (its climb: road-pull liftDecks), on the ground elsewhere
      if (w.approach && !coverLift?.(w.line, d)) return 0;
      const [lon, lat, h] = axis(k, d);
      return Number.isFinite(h) ? h - Math.max(sampleHeight(lon, lat), 0) : 0;
    };
    const maxOf = new Map<number, number>();
    const maxLift = (k: number): number => {
      let m = maxOf.get(k);
      if (m === undefined) {
        m = 0;
        const w = net.ways[k];
        if (w.bridge) for (const d of stations(k)) m = Math.max(m, liftOf(k, d));
        maxOf.set(k, m);
      }
      return m;
    };
    return {
      own: (line) => wayOf.has(line),
      liftAt: (line, d) => {
        const k = wayOf.get(line);
        return k === undefined ? plain.liftAt(line, d) : liftOf(k, d);
      },
      maxLift: (line) => {
        const k = wayOf.get(line);
        return k === undefined ? plain.maxLift(line) : maxLift(k);
      },
      liftNear: (tags, x, zz) => {
        if (!byTags.has(tags)) return plain.liftNear(tags, x, zz);
        let best = Infinity, lift = 0;
        for (const k of byTags.get(tags) ?? []) {
          const w = net.ways[k];
          const along = w.bridge ? stations(k) : undefined;
          for (let i = w.first; i + 1 < w.first + w.count; i++) {
            const [ax, az] = enu(net.samples[i].lon, net.samples[i].lat), [bx, bz] = enu(net.samples[i + 1].lon, net.samples[i + 1].lat);
            const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
            const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (zz - az) * dz) / l2)) : 0;
            const dist = (x - ax - dx * t) ** 2 + (zz - az - dz * t) ** 2;
            if (dist < best) {
              best = dist;
              const j = i - w.first;
              lift = along ? liftOf(k, along[j] + (along[j + 1] - along[j]) * t) : 0;
            }
          }
        }
        return lift;
      },
      liftedTags: (tags) => (byTags.has(tags) ? byTags.get(tags)!.some((k) => maxLift(k) >= LIFT_EPS_M) : plain.liftedTags(tags)),
    };
  }

  const LINE_BIAS = 1.4;
  /** under a road's carriageway its shoulders, over a railway's right-of-way strip its track */
  const SHOULDER_BIAS = 1.3;
  // A road draped over the faces must also cover the sleepers at a crossing.
  const SLEEPER_BIAS = 1.2;
  const RAIL_BIAS = 1.5;
  /**
   * A track's rails: a band RAIL_BAND_M each side of its line this far over every ballast (WORLD_FS
   * railsAt: only the rails drawn), so one track's ballast never hides another's rails
   */
  const RAIL_TOP_M = 0.04;
  const RAIL_BAND_M = 1;
  /** the depth key of a track's rails on the faces (with the cover): over every ribbon's */
  const RAIL_KEY = 1e6;
  const tramOnRoadDeck = (line: OsmLine): boolean => {
    if (line.tags.highway || line.tags.railway !== 'tram') return false;
    const road = opts.roads?.deckGroups?.get(line);
    // A separately layered tramway can share the slab while retaining its own track bed.
    return !!road?.tags.highway && roadLayer(line.tags) === roadLayer(road.tags);
  };
  const outlineAtEnds = bridgeOutlineAtEnds(opts.data.areas);
  const outlineOf = (line: OsmLine) => outlineAtEnds(line.points[0], line.points.at(-1)!);
  const timberDeck = (line: OsmLine): boolean =>
    (!line.tags.surface || isTimberBridge({ surface: line.tags.surface })) && isTimberBridge(line.tags, outlineOf(line)?.tags);
  /** how a line is drawn: undefined when it is not drawn at all */
  const lineLook = (line: OsmLine) => {
    const style = classifyLine(line.tags, true);
    if (!style || line.points.length < 2 || isTunnel(line.tags)) return undefined;
    const iceRoad = isIceRoad(line.tags);
    const road = !!line.tags.highway;
    const tram = line.tags.railway === 'tram';
    const lit = road && !iceRoad && isLitRoad(line.tags);
    const bridge = !iceRoad && isBridge(line.tags);
    const timber = bridge && !style.rail && timberDeck(line);
    const ramp = style.ramp === RAMP.WATER && flowingWater(line.tags) ? CHANNEL_RAMP
      : timber && line.tags.surface !== 'wood' ? highwaySurfaceRamp(line.tags, surfaceMaterial('wood')!) : style.ramp;
    return {
      half: style.width / 2,
      road,
      iceRoad,
      lit,
      rail: !!style.rail,
      tram,
      bridge,
      timber,
      minor: !!style.minor,
      path: !!style.path,
      marks: style.marks ?? 0,
      shoulder: style.shoulder ?? 0,
      // its place among the roads of the cover (ground-cover.ts): a path has none
      prio: road && !style.path ? roadPriority(line.tags, style.width) : 0,
      tie: road && !style.path ? tieBreak(line.points[0]) : 0,
      // the right-of-way strip: not on a bridge (it would paint the river under it)
      zone: style.rail && !bridge && !tram ? RAIL_ZONE_WIDTH_M / 2 : 0,
      out: road || style.rail ? roads : style.ramp === RAMP.WATER ? water : main,
      // runways and taxiways lie on the flat aerodrome pad: just above its asphalt areas, not a
      // ribbon raised over bumps (the aircraft stands on the pad, it sank into a 1.4 m ribbon)
      bias: line.tags.aeroway ? AEROWAY_LINE_BIAS
        : road ? LINE_BIAS + roadPriority(line.tags, style.width) * ROAD_RANK_STEP_M
          // equals (two merging branches alike): one over the other by the way's first point, never in a tie
          + tieBreak(line.points[0]) * ROAD_TIE_M
        : LINE_BIAS,
      // a street-lit surface glows at night (the shader shows the level only then); an unlit road
      // a little too, lighter than the ground round it
      ramp: iceRoad ? highwaySurfaceRamp(line.tags, ICE_ROAD_RAMP) : lit ? withGlow(ramp, LIT_ROAD_GLOW) : road ? withGlow(ramp, UNLIT_ROAD_GLOW) : ramp,
    };
  };
  /** where roads meet (the whole ways, not this tile's share): ribbon ends, forks, paint gaps */
  const net = lineNetwork(opts.data.lines, enu, toLattice, latticePerMetre);
  /** with the cover a road's paint runs on to its trim at a junction's surface (ground-cover junctionNodes), as on the cover's faces */
  const junctionGap = cover ? (_line: OsmLine, at: LonLat): number | undefined => (cover.junctionNodes.has(`${at[0]},${at[1]}`) ? 0 : undefined) : undefined;

  /** the footbridges' approaches of the network (NetWay.approach): decks where they climb, on the ground elsewhere */
  const approaches = new Set<OsmLine>();
  for (const w of opts.roads?.net.ways ?? []) if (w.approach) approaches.add(w.line);
  /** a lifted way as the bridge and embankment builder takes it: its centre line and what it looks like */
  /** `halves`: a painted road's half widths (its shoulders with them) at metres `d` along it, where they are not `half` all along (painted) */
  interface RaisedPoint { c: P2; e: P2; d: number; mapped?: boolean }
  const raisedWays: {
    line: OsmLine; half: number; bias: number; pts: RaisedPoint[];
    surface?: DeckRun['surface']; ends?: RibbonEnds; pavement?: number;
    halves?: { d: number[]; h: number[] };
  }[] = [];
  /**
   * A way the road levels lift: its centre line with a vertex every LIFT_STEP_M where it is lifted
   * (the lift bends between the vertices of a long straight), and the lift of a ribbon vertex — that
   * of the point of the centre line nearest to it. Undefined for a way on the ground.
   */
  const raise = (line: OsmLine, src: { c: P2; e: [number, number] }[], half: number, bias: number): { pts: { c: P2; e: [number, number] }[]; lift: Lift } | undefined => {
    if (!levels) return undefined;
    if (levels.maxLift(line) < LIFT_EPS_M) {
      // A short bridge may have only its two grounded endpoints sampled.
      // Keep the shell wherever the cover left room for the deck.
      if (!coverLift || !isBridge(line.tags)) return undefined;
      const points = src.map(p => p.e);
      if (opts.roads?.deckGroups?.has(line)) {
        if (!liftedRuns(line, points, coverLift).runs.length) return undefined;
      } else if (!PATH_STRUCTURE.has(line.tags.highway) || groundRuns(line, points, coverLift).runs.length) return undefined;
    }
    // metres along the way itself at each vertex (a fork's shift stretches the drawn line a little)
    let wayLen = 0;
    for (let i = 1; i < line.points.length; i++) {
      const [ax, az] = enu(line.points[i - 1][0], line.points[i - 1][1]), [bx, bz] = enu(line.points[i][0], line.points[i][1]);
      wayLen += Math.hypot(bx - ax, bz - az);
    }
    const lens = src.slice(1).map((p, i) => Math.hypot(p.e[0] - src[i].e[0], p.e[1] - src[i].e[1]));
    const scale = wayLen / (lens.reduce((a, b) => a + b, 0) || 1);
    const pts: RaisedPoint[] = [];
    let at = 0;
    for (let i = 0; i < src.length; i++) {
      pts.push({ ...src[i], d: at * scale, mapped: true });
      if (i + 1 === src.length) break;
      const a = src[i], b = src[i + 1], d0 = at * scale, d1 = (at + lens[i]) * scale;
      const steps = Math.ceil(lens[i] / LIFT_STEP_M);
      // Include the crown even when a crossing lies at the middle of a long segment.
      const n = isBridge(line.tags) && steps > 1 ? steps + steps % 2 : steps;
      for (let k = 1; k < n; k++) {
        const f = k / n;
        // only where it is lifted: the rest of a long way stays as it was
        if (!levels.liftAt(line, d0 + (d1 - d0) * ((k - 1) / n)) && !levels.liftAt(line, d0 + (d1 - d0) * f) && !levels.liftAt(line, d0 + (d1 - d0) * ((k + 1) / n))) continue;
        pts.push({ c: [a.c[0] + (b.c[0] - a.c[0]) * f, a.c[1] + (b.c[1] - a.c[1]) * f], e: [a.e[0] + (b.e[0] - a.e[0]) * f, a.e[1] + (b.e[1] - a.e[1]) * f], d: d0 + (d1 - d0) * f });
      }
      at += lens[i];
    }
    const lift: Lift = (p) => {
      let best = Infinity, d = 0;
      for (let i = 0; i + 1 < pts.length; i++) {
        const [ax, az] = pts[i].e, [bx, bz] = pts[i + 1].e;
        const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.z - az) * dz) / l2)) : 0;
        const dist = (p.x - ax - dx * t) ** 2 + (p.z - az - dz * t) ** 2;
        if (dist < best) {
          best = dist;
          d = pts[i].d + (pts[i + 1].d - pts[i].d) * t;
        }
      }
      // with a height of its own (the roads', a straight deck's): the deck's height over the ground
      // under this very vertex, so it is level across however the ground under it slopes
      // (a footbridge's approach off its decks lies on its face, as a way on the ground does;
      // on a deck, level across, never under the face beside it: a path along a slope)
      if (approaches.has(line)) {
        const up = levels.liftAt(line, d);
        return up === 0 ? 0 : Math.max(0, up + groundAlong(line, d) - groundUnder(p));
      }
      return levelDeck(line) ? levels.liftAt(line, d) + groundAlong(line, d) - groundUnder(p) : levels.liftAt(line, d);
    };
    raisedWays.push({ line, half, bias, pts });
    return { pts, lift };
  };

  // A road meeting the middle of a bank road shares the at-grade part of
  // its surface with that junction. The TIN owns this part of the landing.
  const groundArms = new Map<string, number>();
  if (cover) for (const line of opts.data.lines) {
    if (!line.tags.highway || isBridge(line.tags) || isTunnel(line.tags)) continue;
    line.points.forEach((p, i) => {
      const key = p.join(',');
      groundArms.set(key, (groundArms.get(key) ?? 0) + (i && i + 1 < line.points.length ? 2 : 1));
    });
  }
  const buildRibbon = (line: OsmLine): void => {
    const look = lineLook(line);
    if (!tin) return;
    if (!look) {
      if (!cover && line.points.length >= 2) {
        const width = pisteWidth(line.tags);
        if (width !== undefined) {
          const c = line.points.map(toLattice).filter((p, i, a) => i === 0 || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
          const r = (width / 2) * latticePerMetre;
          const g = tin.grid;
          if (c.length >= 2 && !(c.every((p) => p[0] < -r) || c.every((p) => p[0] > g + r) || c.every((p) => p[1] < -r) || c.every((p) => p[1] > g + r))) {
            ribbon(c, width / 2, pisteRamp(line.tags), PISTE_BIAS, main, undefined, ROUND_ENDS);
          }
        }
      }
      return;
    }
    let pts = line.points.map((ll) => ({ c: toLattice(ll), e: enu(ll[0], ll[1]) }))
      .filter((p, i, a) => i === 0 || p.c[0] !== a[i - 1].c[0] || p.c[1] !== a[i - 1].c[1]);
    if (pts.length < 2) return;
    // Paint the crossing over the existing surface, which may be open water on the sim date.
    if (look.iceRoad) {
      const c = pts.map((p) => p.c);
      if (cover) looseRibbon('shoulder', 0, 0, c, look.half, look.ramp, look.bias, roads);
      else ribbon(c, look.half, look.ramp, look.bias, roads);
      return;
    }
    if (look.road) pts = net.forkShift(line, pts);
    // with the cover a way is the terrain's faces but where it is lifted (or the TIN dropped its edges)
    const asCover = !!cover && !tin.loose?.has(line);
    // with the cover every ribbon lies on the faces, the bridge under it too (a dropped way's included)
    const raised = look.road || look.rail ? raise(line, pts, look.half + look.shoulder, cover ? 0 : look.rail ? RAIL_BIAS : look.bias) : undefined;
    if (raised) pts = raised.pts;
    const lift = raised?.lift;
    // a deck as wide as its road is drawn (narrowing into a narrower continuation)
    const paint = raised && look.road && look.marks ? painted(line, pts, look.half, look.marks, net, junctionGap, cover?.junctionHold) : undefined;
    if (paint?.c.length) {
      const w = raisedWays.at(-1)!;
      // Fork shifts change the drawn length. Match widths, markings and patterns to deck stations.
      const scale = w.pts.at(-1)!.d / (paint.d.at(-1) || 1);
      paint.d = paint.d.map(d => d * scale);
      if (paint.half.some(h => Math.abs(h - look.half) > 1e-6)) w.halves = { d: paint.d, h: paint.half.map(h => h + look.shoulder) };
    }
    const c = pts.map((p) => p.c);
    const ends = look.road ? net.roadEnds(line) : ROUND_ENDS;
    // nothing of it reaches this tile: skip the work
    const g = tin.grid, r = Math.max(look.half + look.shoulder, look.zone) * latticePerMetre;
    if (c.every((p) => p[0] < -r) || c.every((p) => p[0] > g + r) || c.every((p) => p[1] < -r) || c.every((p) => p[1] > g + r)) return;
    // The body owns lifted triangles. A separate drape would cut through the
    // slab at mitres and at every change of grade or width.
    const shell = raised && (look.bridge || (look.road && PATH_STRUCTURE.has(line.tags.highway)));
    let drape = !shell;
    if (shell) {
      const w = raisedWays.at(-1)!;
      w.ends = coverJoints?.(line, ends);
      // On low carriageways over a bank, part of the asphalt belongs to the
      // terrain. Keep the structural slab closed below the clipped pavement.
      if (asCover && look.road && !opts.roads?.deckGroups?.has(line) && !PATH_STRUCTURE.has(line.tags.highway) && !isTimberBridge(line.tags, outlineOf(line)?.tags)) {
        const banks = [line.points[0], line.points.at(-1)!].map(p => groundArms.get(p.join(',')) ?? 0);
        const low = banks.some(Boolean) && !deckLandings?.has(line) && levels!.maxLift(line) < PIER_MIN_CLEAR_M + SLAB_THICK_M;
        if (low || banks.some(count => count >= 2)) {
          drape = true;
          w.pavement = DECK_FLOOR_M + DECK_OVER_PATH_M;
        }
      }
      const attrs = look.rail ? trackSegs(pts) : paint?.segs ?? (look.path ? undefined : roadSurfaceSegs(pts, look.ramp, look.half * 2, look.tie, line.tags.service));
      const deckPaint = !look.timber && paint?.c.length ? paint : undefined;
      const distances = deckPaint?.d ?? w.pts.map(p => p.d);
      const colours = !drape && !look.timber ? pavingRamps(look.ramp, deckPaint?.c ?? c) : undefined;
      const vertex = ([x, y, z]: [number, number, number]): Vtx => ({ x, y, z });
      let segment = 0;
      if (!drape && !tramOnRoadDeck(line)) w.surface = (a, b, c, from, to, third) => {
        const d = (from + to) / 2;
        while (segment + 2 < distances.length && d > distances[segment + 1]) segment++;
        const first = roads.ramps.length;
        const col = ((colours?.[segment] ?? look.ramp) | ELEVATED_SURFACE_FLAG) >>> 0;
        const positive = (b[2] - a[2]) * (c[0] - a[0]) > (b[0] - a[0]) * (c[2] - a[2]);
        const va = vertex(a), vb = vertex(b), vc = vertex(c);
        // Projection onto each tangent gives two values at a mitre. The board
        // coordinate belongs to the station and is shared across its width.
        const attr: VertexAttr | undefined = look.timber
          ? p => [p === va ? from : p === vb ? to : third, 0, 0, 0, TIMBER_DECK_UV]
          : attrs?.[segment];
        emitTri(va, positive ? vb : vc, positive ? vc : vb, col, roads, attr);
        if (look.rail && !look.tram) railsOnBallast(roads, first, roads, RAIL_TOP_M);
      };
    }
    if (asCover) {
      // The rails over the ground faces, including the pavement shared with a tramway.
      if (look.rail || look.tram) {
        const { runs, len } = groundRuns(line, line.points.map(([lon, lat]) => enu(lon, lat)), coverLift!);
        const cum = cumulative(c), segs = trackSegs(pts, 'rails');
        const trackEnds = coverJoints!(line, ends);
        const sleepers = look.zone ? trackSegs(pts, 'sleepers') : undefined;
        for (const [d0, d1] of runs) {
          const part = runPart(c, cum, RAIL_BAND_M, trackEnds, d0, d1, len);
          if (part.c.length >= 2) groundRails(part.c, look.ramp, segs.slice(part.first), part.ends);
          if (sleepers) {
            // Each track owns its sleepers through a turnout, including on a neighbour's ballast.
            const bed = runPart(c, cum, look.zone, trackEnds, d0, d1, len);
            const paint = partOf(roads);
            ribbon(bed.c, bed.half, look.ramp, 0, paint, sleepers.slice(bed.first), bed.ends, undefined, railGroundHidden);
            onGround(bed.c, bed.half, SLEEPER_BIAS, roads, paint);
          }
        }
      }
      if (drape || look.tram) liftedRibbons(line, look, pts, lift, !drape);
      return;
    }
    const lit = look.lit ? (ramp: number) => withGlow(ramp, LIT_ROAD_GLOW) : (ramp: number) => ramp;
    // with the cover a way the TIN dropped lies on the faces too, its bias the key of its depth level,
    // but on the faces of the covers senior to it (its `kind` of cover, a road's priority and tie)
    const draw = (kind: CoverKind, cl: P2[], half: number | number[], ramp: number, bias: number, out: Out, segs?: VertexAttr[], ends?: RibbonEnds, lift?: Lift): void => {
      const part = (c: P2[], h: number | number[], attr?: VertexAttr[], cap?: RibbonEnds) => {
        if (cover) looseRibbon(kind, look.prio, look.tie, c, h, ramp, bias, out, attr, cap, lift);
        else ribbon(c, h, ramp, bias, out, attr, cap, lift);
      };
      if (!shell) return part(cl, half, segs, ends);
      const w = raisedWays.at(-1)!;
      const ground = coverLift
        ? groundRuns(line, line.points.map(([lon, lat]) => enu(lon, lat)), coverLift)
        : groundRuns(line, line.points.map(([lon, lat]) => enu(lon, lat)), (_, d) => levels!.liftAt(line, d) >= DECK_MIN_LIFT_M);
      const cum = cumulative(cl);
      for (const [a, b] of ground.runs) {
        const slice = runPart(cl, cum, half, w.ends ?? ends ?? ROUND_ENDS, a, b, ground.len);
        if (slice.c.length > 1) part(slice.c, slice.half, segs?.slice(slice.first), slice.ends);
      }
    };
    const kind: CoverKind = look.path ? 'path' : look.road ? 'carriageway' : look.out === water ? 'water' : 'runway';
    if (look.zone && !cover) ribbon(c, look.zone, RAIL_ZONE_RAMP, 0, railGround, undefined, ROUND_ENDS, undefined, (_, _lifts, f) => isSeaFace(tin, f) || !!tin.standingWater?.[f]);
    // the shoulders of an approach rise with it: the top of its embankment
    // a painted road: narrowing into a narrower continuation, its paint in its vertex attributes
    const p = !look.rail && look.marks ? painted(line, pts, look.half, look.marks, net, junctionGap, cover?.junctionHold) : undefined;
    // its shoulders narrowing with it
    if (look.shoulder) {
      if (p?.c.length) draw('shoulder', p.c, p.half.map((h) => h + look.shoulder), lit(SHOULDER_RAMP), SHOULDER_BIAS, roads, undefined, ends, lift);
      else draw('shoulder', c, look.half + look.shoulder, lit(SHOULDER_RAMP), SHOULDER_BIAS, roads, undefined, ends, lift);
    }
    if (look.tram) {
      // On the legacy drape, clear the highest at-grade carriageway bias as well as its paint.
      const bias = Math.max(look.bias, LINE_BIAS + 10 * ROAD_RANK_STEP_M + ROAD_TIE_M);
      groundRails(c, look.ramp, trackSegs(pts, 'rails'), ends, lift, bias);
    }
    if (!look.rail) {
      if (!p) {
        const attrs = look.timber ? timberDeckSegs(pts) : look.road && !look.path ? roadSurfaceSegs(pts, look.ramp, look.half * 2, look.tie, line.tags.service) : undefined;
        draw(kind, c, look.half, look.ramp, look.bias, look.out, attrs, ends, lift);
        return;
      }
      if (p.c.length) draw(kind, p.c, p.half, look.ramp, look.bias, look.out, p.segs, ends, lift);
      return;
    }
    // the track: each segment's vertices carry u along the line and v across it; its rails over it
    if (look.tram && (!look.bridge || tramOnRoadDeck(line))) return;
    draw('ballast', c, look.zone ? look.zone : look.half, look.ramp, cover && look.zone ? SLEEPER_BIAS : RAIL_BIAS, roads, trackSegs(pts, look.zone ? 'sleepers' : 'ballast'), ROUND_ENDS, lift);
    if (!look.tram && !shell) groundRails(c, look.ramp, trackSegs(pts, 'rails'), ROUND_ENDS, lift);
  };

  /**
   * What lies on the ground's own faces over them (with the cover), each with the mesh it goes to: a
   * dropped way's ribbon with its key (`item`), or what is the ground's under every ribbon (`rank`,
   * its cover's: a dropped area's or water's pieces; a
   * dropped shape's its cover's rank and a share of its index, shapeRank)
   */
  const loose: { item?: LevelItem; rank?: number; plants?: Vegetation; out: Out; part: PackedMesh; faceOf: Int32Array; cropRows?: Float32Array }[] = [];
  const keepLoose = (out: Out, part: Out, order: { item: LevelItem } | { rank: number; plants: Vegetation | undefined }): void => {
    loose.push({ out, part: packMesh(part), faceOf: new Int32Array(part.faceOf!), cropRows: part.crop && new Float32Array(part.crop.coords), ...order });
  };
  /**
   * A dropped shape's place among the ground's pieces on a face: its cover's rank, and among the
   * shapes of one rank its own (the senior, earlier in the cover, over the junior). Two of one rank
   * shared a level: a park and the lawn in it coplanar, their depths a toss-up a few pixels at a time
   * and the stepped light on the two pulls' slightly different slopes two greens in squares (the
   * gardens by Westminster Bridge Road)
   */
  const shapeRank = (kind: CoverKind, si: number): number => COVER_RANK[kind] + (si + 1) / SHAPE_RANK_SPAN;
  /** a mesh of its own for what lies on the faces, as `out` is */
  const partOf = (out: Out): Out => ({ verts: [], ramps: [], attrs: out.attrs ? [] : undefined, faceOf: [] });
  /** per shape of the cover, a road's tie among its equals (ground-cover.ts: a carriageway's, a shoulder's and a track's) */
  const tieOf = (si: number): number => {
    const sh = cover!.shapes[si];
    return sh.kind === 'carriageway' || sh.kind === 'shoulder' || sh.kind === 'ballast' ? tieBreak((sh.source as OsmLine).points[0]) : 0;
  };
  /**
   * With the cover: whether a piece of a dropped way's ribbon, a cover of `kind` (a road's `prio` and
   * `tie`), is left out on a face: on one of a cover senior to it (COVER_RANK, then the roads'
   * priority and tie, as the cover orders its shapes) unless it is lifted JUNCTION_LIFT_M over it on
   * average (a bridge). The face is the senior's surface, as it is where both are in the surface.
   */
  const underSenior = (kind: CoverKind, prio: number, tie: number): LeftOut => (si, lifts) => {
    if (si < 0) return false;
    const sh = cover!.shapes[si], rank = COVER_RANK[sh.kind] - COVER_RANK[kind];
    if (kind === 'ballast' && sh.kind === 'ballast' && isRailGround(sh)) return false;
    if (rank > 0 || (rank === 0 && (sh.prio < prio || (sh.prio === prio && tieOf(si) >= tie)))) return false;
    return !lifts || lifts.reduce((a, b) => a + b, 0) / lifts.length < JUNCTION_LIFT_M;
  };
  /**
   * With the cover: a ribbon of a way the TIN's budget dropped (tin.loose), on the faces like the
   * cover's own (no bias) but those of its seniors (underSenior), kept aside until every ribbon is in
   * (flushLoose). `bias`, the height that ordered it over the others when it was lifted, is the key
   * of its depth level.
   */
  const looseRibbon = (kind: CoverKind, prio: number, tie: number, c: P2[], half: number | number[], ramp: number, bias: number, out: Out, segs?: VertexAttr[], ends: RibbonEnds = ROUND_ENDS, lift?: Lift): void => {
    const part = partOf(out);
    ribbon(c, half, ramp, 0, part, segs, ends, lift, underSenior(kind, kind === 'carriageway' || kind === 'shoulder' ? prio : 0, kind === 'carriageway' || kind === 'shoulder' ? tie : 0));
    onGround(c, half, bias, out, part);
  };
  /** what of a ribbon lies on the faces (`part`, of centre line `c`) to the loose ribbons, its key `bias` */
  const onGround = (c: P2[], half: number | number[], bias: number, out: Out, part: Out): void => {
    if (!part.ramps.length) return;
    const widest = typeof half === 'number' ? half : half.reduce((a, b) => Math.max(a, b), 0);
    const reach = (widest * LOOSE_REACH + LOOSE_MARGIN_M) * latticePerMetre, g = tin!.grid;
    // only what of its centre line can reach into the tile: an overlap beyond it raises nothing here
    keepLoose(out, part, { item: { key: bias, lines: clipToBox(c, -reach, -reach, g + reach, g + reach), reach } });
  };

  /** Aerodrome paint drapes over the same terrain faces as the pavement, including loose ribbons. */
  const paintAeroway = (line: OsmLine): void => {
    const { tags } = line, runway = tags.aeroway === 'runway';
    if (!runway && tags.aeroway !== 'taxiway' && tags.aeroway !== 'taxilane') return;
    if (tags.area === 'yes' || tags.marking === 'no' || isTunnel(tags) || /^(grass|gravel|fine_gravel|compacted|dirt|earth|ground|sand|mud|unpaved|snow|ice)$/.test(tags.surface ?? '')) return;
    const c = line.points.map(toLattice).filter((p, i, a) => i === 0 || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
    const width = aerowayWidth(tags), reach = width * latticePerMetre;
    if (c.every((p) => p[0] < -reach) || c.every((p) => p[0] > g + reach) || c.every((p) => p[1] < -reach) || c.every((p) => p[1] > g + reach)) return;
    const paint = aerowayMarkings(c, runway, width, latticePerMetre);
    if (!paint) return;
    const part = cover ? partOf(roads) : roads;
    const bias = AEROWAY_LINE_BIAS + (runway ? 0.02 : 0.01);
    const over: LeftOut = (si, _lifts, face) => {
      const surface = cover?.shapes[si];
      return isSeaFace(tin!, face) || isWaterCover(surface?.kind) || (!runway && surface?.source.tags.aeroway === 'runway');
    };
    const { tris } = paint;
    for (let i = 0; i < tris.length; i += 3) onFaces([tris[i], tris[i + 1], tris[i + 2]], paint.ramp, cover ? 0 : bias, part, undefined, undefined, undefined, over);
    if (cover) onGround(c, width / 2, bias, roads, part);
  };

  const sharedAircraftPavement = cover?.shapes.map(({ kind, source }) =>
    (kind === 'aeroArea' || kind === 'runway') && (source.tags.aeroway === 'apron' || source.tags.aeroway === 'taxiway'));

  /** Vehicle routes are paint on aircraft pavement. Their ordinary road covers remain outside it. */
  const paintApronRoads = (): void => {
    if (!sharedAircraftPavement?.some(Boolean)) return;
    const over: LeftOut = (si) => !sharedAircraftPavement[si];
    const routes = opts.data.lines.flatMap((line) => {
      const { tags } = line;
      if (tags.highway !== 'service' || tags.area === 'yes' || isTunnel(tags) || isBridge(tags)) return [];
      const pts = line.points.map((ll) => ({ c: toLattice(ll), e: enu(...ll) }))
        .filter(({ c }, i, a) => i === 0 || c[0] !== a[i - 1].c[0] || c[1] !== a[i - 1].c[1]);
      const path = pts.map(({ c }) => c), oneway = isOnewayRoad(tags), half = apronServiceWidth(oneway) / 2;
      // Include room for the fragment's paint filter at aerial viewing distances.
      const band = half + 1, reach = (band + MAX_TRIM_M) * latticePerMetre;
      if (path.length < 2 || path.every((p) => p[0] < -reach) || path.every((p) => p[0] > g + reach) || path.every((p) => p[1] < -reach) || path.every((p) => p[1] > g + reach)) return [];
      return [{ line, pts, path, oneway, half, band, distances: cumulative(path), layer: roadLayer(tags) }];
    });
    const junctions = apronJunctionCuts(routes, latticePerMetre);
    for (const route of routes) {
      const { line, pts, path, oneway, half, band, distances } = route;
      if (line.tags.marking === 'no') continue;
      const part = partOf(roads);
      const attrs = apronServiceSegs(pts, half, oneway), len = distances.at(-1)!;
      const ends = { ...net.roadEnds(line), ...SQUARE_ENDS };
      let start = 0;
      for (const [from, to] of [...(junctions.get(route) ?? []), [len, len]]) {
        if (from - start > 1e-9) {
          const run = runPart(path, distances, band, ends, start, from, len);
          ribbon(run.c, run.half, ZEBRA_WHITE, 0, part, attrs.slice(run.first), run.ends, undefined, over);
        }
        start = Math.max(start, to);
      }
      onGround(path, band, AEROWAY_LINE_BIAS + 0.005, roads, part);
    }
  };
  /**
   * A track's rails on the ground (RAIL_BAND_M each side of `c`): without the cover RAIL_TOP_M over
   * its ballast; with it on the faces, a depth level over every ribbon there (RAIL_KEY: over a road
   * at a level crossing too)
   */
  const groundRails = (c: P2[], ramp: number, segs: VertexAttr[], ends: RibbonEnds, lift?: Lift, bias = RAIL_BIAS): void => {
    if (!cover) {
      ribbon(c, RAIL_BAND_M, ramp, bias + RAIL_TOP_M, roads, segs, ends, lift);
      return;
    }
    const part = partOf(roads);
    ribbon(c, RAIL_BAND_M, ramp, 0, part, segs, ends, lift);
    onGround(c, RAIL_BAND_M, RAIL_KEY, roads, part);
  };
  /** Give steel the exact triangles of the ballast it sits on, including where a deck meets the TIN. */
  const railsOnBallast = (from: Out, first: number, to: Out, raise: number): void => {
    const count = from.ramps.length, attrs = from.attrs!;
    for (let i = first; i < count; i += 3) {
      const a = attrs[i * 5 + 1], b = attrs[(i + 1) * 5 + 1], c = attrs[(i + 2) * 5 + 1];
      if (Math.min(a, b, c) > RAIL_BAND_M || Math.max(a, b, c) < -RAIL_BAND_M) continue;
      for (let v = i; v < i + 3; v++) {
        const p = v * 6, t = v * 5;
        to.verts.push(from.verts[p], from.verts[p + 1] + raise, from.verts[p + 2], from.verts[p + 3], from.verts[p + 4], from.verts[p + 5]);
        to.ramps.push(from.ramps[v]);
        to.attrs!.push(attrs[t], attrs[t + 1], attrs[t + 2], 1, 0);
        if (to.faceOf) to.faceOf.push(from.faceOf![v]);
      }
    }
  };
  /**
   * With the cover: the areas and waters the TIN's budget dropped (tin.looseShapes), each over the
   * faces it covers but its own (a face wholly in it is its already: surface-tin) and those of its
   * seniors (the shapes before it), cut by the faces and on them (no bias); a water not over a
   * road's bank, an area not over the sea (the terrain's faces keep theirs). The ground's, under
   * every ribbon: flushLoose.
   */
  const buildLooseShapes = (): void => {
    if (!cover || !tin?.looseShapes) return;
    const styles = opts.areaStyles ?? DEFAULT_AREA_STYLES;
    /** per face: 0 not asked, 1 a road's bank, 2 not */
    const banks = new Uint8Array(tin.tris.length);
    const onBank = (f: number): boolean => (banks[f] ||= tin.bank?.(f) ? 1 : 2) === 1;
    const hasGlacier = cover.shapes.some((s) => s.kind === 'glacier');
    for (const si of tin.looseShapes) {
      const shape = cover.shapes[si], wet = isWaterCover(shape.kind);
      if (shape.kind === 'railZone') {
        const t = shape.tris;
        for (let k = 0; k < t.length; k += 6) {
          onFaces([[t[k], t[k + 1]], [t[k + 2], t[k + 3]], [t[k + 4], t[k + 5]]], RAIL_ZONE_RAMP, 0, railGround, undefined, undefined, undefined, railGroundHidden);
        }
        continue;
      }
      // a junction's surface, its shoulders and a crossing's stripes (overlays) go with the roads, unpainted
      const out = wet ? water : shape.junction || shape.kind === 'zebra' ? roads : main, part = partOf(out);
      if (shape.cropRows) part.crop = { frame: shape.cropRows, coords: [] };
      // an area with a filter: the imagery of the face under each piece through it, as the terrain colours its faces (coverRamp)
      const belt = shape.kind === 'belt';
      const style = belt || shape.kind === 'pitch' || shape.kind === 'area' || shape.kind === 'zone'
        ? classifyArea(shape.source.tags, styles) : undefined;
      const filter = belt ? beltFilter(shape.source.tags, styles) : style?.filter;
      const ramp = coverRamp(shape, styles, undefined);
      const checkGlacier = hasGlacier && (shape.kind === 'piste' || ((shape.kind === 'path' || shape.kind === 'carriageway') && !!shape.source.tags['piste:type']));
      const glacierRamp = checkGlacier ? coverRamp(shape, styles, undefined, false, true) : ramp;
      const colour = filter && ((base: RGB) => areaSurfaceRamp(base, filter, ramp, opts.liveAreaColours ? style?.kind : undefined, belt));
      // an overlay (a junction's shoulders) on the ground and the areas, not on a road's cover, water or a bank
      const over: LeftOut = shape.kind === 'zebra'
        // a crossing's stripes on the carriageways' faces alone
        ? (fc) => fc < 0 || cover.shapes[fc].kind !== 'carriageway'
        : shape.overlay
        ? (fc, _lifts, f) => (fc >= 0 && (fc < si || OVERLAY_OFF.has(cover.shapes[fc].kind))) || onBank(f) || isSeaFace(tin, f)
        : (fc, _lifts, f) => {
          const base = tin.groundCover?.[f] ?? fc;
          return base === si || (base >= 0 && base < si)
            || (wet ? onBank(f) : isSeaFace(tin, f) || (!!shape.cropRows && !!tin.standingWater?.[f]));
        };
      const t = shape.tris;
      for (let k = 0; k < t.length; k += 6) {
        const p0: P2 = [t[k], t[k + 1]], p1: P2 = [t[k + 2], t[k + 3]], p2: P2 = [t[k + 4], t[k + 5]];
        const triRamp = checkGlacier && cover.locate((p0[0] + p1[0] + p2[0]) / 3, (p0[1] + p1[1] + p2[1]) / 3, (i) => cover.shapes[i].kind !== 'glacier') >= 0
          ? glacierRamp : ramp;
        const x = (p0[0] + p1[0] + p2[0]) / 3, y = (p0[1] + p1[1] + p2[1]) / 3;
        const material = shape.flowAt?.(x, y) ?? pavingRamp(triRamp, shape.pavingAt?.(x, y));
        onFaces([p0, p1, p2], material, 0, part, colour, undefined, undefined, over);
      }
      if (part.ramps.length) keepLoose(out, part, { rank: shapeRank(shape.kind, si), plants: vegetationCover(shape) });
    }
  };
  // Preserve the draw order: regular faces already emitted, loose pieces, then portals and lines.
  const prefixes = new Map<Out, { parts: PackedMesh[]; levels: Float32Array; length: number; cropRows?: Float32Array; vegetation?: Uint32Array }>();
  /**
   * What lies on the faces into its mesh, each vertex with its depth level. On a face, the ground's
   * pieces first, the junior cover lowest (level 1 and up, by the ranks of those on that face: pieces
   * on different faces never overlap), then the ribbons, each by its own level among the ribbons
   * (depth-levels.ts) over the ground's on its face.
   */
  const flushLoose = (): void => {
    const ribbons = loose.filter((l) => l.item);
    const levels = depthLevels(ribbons.map((l) => l.item!));
    /** per face, the ranks of the ground's pieces on it, the junior first */
    const ranks = new Map<number, number[]>();
    for (const { rank, faceOf } of loose) {
      if (rank === undefined) continue;
      let last = -1;
      for (const f of faceOf) {
        if (f === last) continue;
        last = f;
        const of = ranks.get(f);
        if (!of) ranks.set(f, [rank]);
        else if (!of.includes(rank)) of.push(rank);
      }
    }
    for (const of of ranks.values()) of.sort((a, b) => b - a);
    const totals = new Map<Out, number>();
    for (const { out, part } of loose) totals.set(out, (totals.get(out) ?? out.ramps.length) + part.ramps.length);
    for (const [out, count] of totals) {
      prefixes.set(out, { parts: [packMesh(out)], levels: new Float32Array(count), length: out.ramps.length });
      out.verts.length = out.ramps.length = 0;
      if (out.attrs) out.attrs.length = 0;
    }
    let ri = 0;
    for (const { item, rank, plants, out, part, faceOf, cropRows } of loose) {
      const own = item ? levels[ri++] : 0;
      const prefix = prefixes.get(out)!;
      prefix.parts.push(part);
      if (cropRows) {
        prefix.cropRows ??= new Float32Array(prefix.levels.length * CROP_ROWS_SIZE);
        prefix.cropRows.set(cropRows, prefix.length * CROP_ROWS_SIZE);
      }
      let face = -1, level = 0, planting: Vegetation = VEGETATION.none;
      for (let v = 0; v < part.ramps.length; v++) {
        if (faceOf[v] !== face) {
          face = faceOf[v];
          const of = ranks.get(face);
          level = rank === undefined ? own + (of?.length ?? 0) : of!.indexOf(rank) + 1;
          // Only clipped ground polygons have a cover rank. The base terrain may be
          // residential even when the visible polygon is a small park.
          if (out === main && rank !== undefined && plants !== VEGETATION.none && tin && !tin.standingWater?.[face]) {
            const ny = part.vertices[v * 6 + 4];
            const base = plants === undefined ? terrainFaceRamp(tin, face, ny, opts.faceColor) : 0;
            planting = faceVegetation(plants, ny, base);
          } else planting = VEGETATION.none;
        }
        if (planting) {
          prefix.vegetation ??= new Uint32Array(prefix.levels.length);
          prefix.vegetation[prefix.length + v] = planting;
        }
        prefix.levels[prefix.length + v] = level;
      }
      prefix.length += part.ramps.length;
    }
    loose.length = 0;
  };

  /**
   * With the cover: whether a piece of a lifted ribbon on a face of cover `si`, lifted `lifts` at its
   * vertices, is left out: one on a carriageway, ballast, runway or path face lifted less than
   * JUNCTION_LIFT_M on average (a bridge ending on the middle of the bank road, a path ending on the
   * foot of an approach), whose face is the junction's surface
   */
  const onJunction: LeftOut = (si, lifts) => {
    if (si < 0 || !JUNCTION_KINDS.has(cover!.shapes[si].kind)) return false;
    const mean = lifts ? lifts.reduce((a, b) => a + b, 0) / lifts.length : 0;
    return mean < JUNCTION_LIFT_M;
  };

  /**
   * With the cover: a way's lifted stretches (what its cover leaves of it, ground-cover liftedRuns)
   * as ribbons with their lift and no bias, square where a stretch ends inside the way, mitred onto
   * a single continuation (liftedJoints); no shoulders or right-of-way strip on them. A piece barely
   * lifted over a road's, a railway's, a runway's or a path's face is left out (onJunction); a deck
   * with its own height is drawn only where it is DECK_FLOOR_M over its face, whatever the face (a
   * plain way's ramp rises from the ground itself: drawn from its foot); lower, it lies on the face
   * (a ground's, a shoulder's: onGround), so the carriageway goes on to the junction.
   */
  const liftedRibbons = (line: OsmLine, look: NonNullable<ReturnType<typeof lineLook>>, pts: { c: P2; e: [number, number] }[], lift?: Lift, trackOnly = false): void => {
    const { runs, len } = liftedRuns(line, line.points.map(([lon, lat]) => enu(lon, lat)), coverLift!);
    if (!runs.length) return;
    let cl = pts.map((p) => p.c), half: number | number[] = look.half, segs: VertexAttr[] | undefined;
    const railsOnly = tramOnRoadDeck(line);
    if (look.rail && !railsOnly) segs = trackSegs(pts);
    else if (look.marks) {
      const p = painted(line, pts, look.half, look.marks, net, junctionGap, cover?.junctionHold);
      if (!p.c.length) return;
      cl = p.c;
      half = p.half;
      segs = p.segs;
    }
    else if (look.timber) segs = timberDeckSegs(pts);
    else if (look.road && !look.path) segs = roadSurfaceSegs(pts, look.ramp, look.half * 2, look.tie, line.tags.service);
    const ends = coverJoints!(line, look.road ? net.roadEnds(line) : ROUND_ENDS), cum = cumulative(cl);
    const tramRails = look.tram && (!look.rail || railsOnly) ? trackSegs(pts, 'rails') : undefined;
    const tramTrack = tramRails ? pts.map((p) => p.c) : [];
    const tramCum = cumulative(tramTrack);
    const tie = look.rail ? tieBreak(line.points[0]) * ROAD_TIE_M : 0;
    /** a lift `by` more where there is one (none where there is none: what lies on the face stays on it), and what it leaves out as it was */
    const raisedBy = (l: Lift | undefined, by: number): Lift | undefined => (l && by ? (p) => { const v = l(p); return v > 0 ? v + by : 0; } : l);
    const raisedOut = (o: LeftOut, by: number): LeftOut => (by ? (si, lifts, face) => o(si, lifts?.map((v) => (v > 0 ? v - by : 0)), face) : o);
    const out = look.rail ? roads : look.out, deck = levelDeck(line);
    const shared = opts.roads?.deckGroups?.has(line);
    const landings = deckLandings?.get(line);
    // Ease the clearance at the pinned cross-sections so the asphalt meets the approaching road.
    const clear = shared ? LIFT_EPS_M : !landings ? DECK_FLOOR_M : ([x, y]: P2): number => {
      let blend = 1;
      for (const s of landings) {
        const dx = x - s.x, dy = y - s.y;
        const along = dx * s.dx + dy * s.dy, across = Math.abs(dx * s.dy - dy * s.dx);
        const distance = Math.hypot(along, Math.max(0, across - s.half * latticePerMetre));
        blend = Math.min(blend, distance / (LANDING_BLEND_M * latticePerMetre));
      }
      return LIFT_EPS_M + blend * (DECK_FLOOR_M - LIFT_EPS_M);
    };
    // where it is lifted, a carriageway (a railway) over the paths on the same deck
    // (on the deck proper: a piece barely lifted where it meets the ground's roads keeps to their face)
    const overPaths: Lift | undefined = lift && !look.path ? (p) => { const l = lift(p); return l >= JUNCTION_LIFT_M ? l + DECK_OVER_PATH_M : l; } : lift;
    /** onJunction on the lifts as they are, without that: what it leaves out stays as it was */
    const leftOut: LeftOut = overPaths === lift ? onJunction : (si, lifts, face) => onJunction(si, lifts?.map((l) => (l >= JUNCTION_LIFT_M + DECK_OVER_PATH_M ? l - DECK_OVER_PATH_M : l)), face);
    for (const [d0, d1] of runs) {
      const part = runPart(cl, cum, half, ends, d0, d1, len);
      if (part.c.length < 2) continue;
      // under its floor a deck lies on the ground's faces as a dropped way's ribbon does (a road's, a path's and the water's are their own)
      const low = partOf(out);
      const floor = deck ? {
        clear,
        low: (si: number) => (si < 0 || !(JUNCTION_KINDS.has(cover!.shapes[si].kind) || isWaterCover(cover!.shapes[si].kind)) ? low : undefined),
        joinRoad: look.road,
      } : undefined;
      // Lifted ballast needs a tie at overlapping tracks; steel follows the same surface.
      if (!railsOnly && !trackOnly) {
        const first = out.ramps.length;
        ribbon(part.c, part.half, look.ramp, 0, out, segs?.slice(part.first), part.ends, raisedBy(overPaths, tie), shared ? undefined : raisedOut(leftOut, tie), floor);
        onGround(part.c, part.half, look.bias, out, low);
        if (look.rail) {
          railsOnBallast(out, first, out, RAIL_TOP_M);
          const lowRails = partOf(out);
          railsOnBallast(low, 0, lowRails, 0);
          onGround(part.c, RAIL_BAND_M, RAIL_KEY, out, lowRails);
        }
      }
      if (!tramRails) continue;
      const band = runPart(tramTrack, tramCum, RAIL_BAND_M, ends, d0, d1, len);
      if (band.c.length < 2) continue;
      const bandLow = partOf(out);
      const bandFloor = floor ? { clear: floor.clear, low: (si: number) => (floor.low(si) ? bandLow : undefined) } : undefined;
      ribbon(band.c, band.half, look.ramp, 0, out, tramRails.slice(band.first), band.ends, raisedBy(overPaths, RAIL_TOP_M), shared ? undefined : raisedOut(leftOut, RAIL_TOP_M), bandFloor);
      onGround(band.c, band.half, RAIL_KEY, out, bandLow);
    }
  };

  /**
   * A line's ribbon on the TIN (ribbonGeom), from the whole way (not this tile's share of it): each
   * triangle is cut by the terrain faces under it, so the relief cannot cut through it, and whatever
   * lies past the tile border finds no face here and is dropped. The neighbour cuts the same ribbon
   * at the same border, so the two halves meet exactly. Per segment vertex attributes optional (the
   * caps take the first and last segment's, a joint disc its vertex's).
   */
  const ribbon = (c: P2[], half: number | number[], ramp: number, bias: number, out: Out, segs?: VertexAttr[], ends: RibbonEnds = ROUND_ENDS, lift?: Lift, over?: LeftOut, floor?: Floor): void => {
    const { tris, triSeg } = ribbonGeom(c, half, ends, latticePerMetre);
    const colours = ramp === CHANNEL_RAMP
      ? c.slice(1).map(([x, y], i) => flowRamp(x - c[i][0], y - c[i][1]))
      : pavingRamps(ramp, c);
    for (let k = 0; k < triSeg.length; k++) {
      const i = triSeg[k];
      onFaces([tris[3 * k], tris[3 * k + 1], tris[3 * k + 2]], colours?.[i] ?? ramp, bias, out, undefined, segs?.[i], lift, over, floor);
    }
  };

  /** this tile's share of a line: its lamps and far lines (the TIN ribbon is buildRibbon's) */
  const buildLine = (line: OsmLine): void => {
    const look = lineLook(line);
    if (!look) return;
    const { half, road, lit, out, ramp } = look;
    // a tile's share of a line: its lift by the tags it shares with the whole way
    const lift: Lift | undefined = !look.iceRoad && levels?.liftedTags(line.tags) ? (p) => levels.liftNear(line.tags, p.x, p.z) : undefined;
    if (lit && !look.path) placeLamps(line.points, half, lampSide(line.tags), line.tags, lift, isBridge(line.tags));
    else if (opts.detail === 'full' && (look.rail || look.tram) && line.tags.lit === 'yes' && line.tags.indoor !== 'yes') placeRailLights(line, lift);

    if (tin) {
      // far lines: roads but the minor ones, and railways
      if (!(road && !look.minor) && !look.rail && !look.tram) return;
      const index = look.iceRoad ? ICE_ROAD_LINE_INDEX : look.rail || look.tram ? RAIL_LINE_INDEX : ROAD_LINE_INDEX;
      const c = line.points.map(toLattice).filter((p, i, a) => i === 0 || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
      for (let i = 0; i < c.length - 1; i++) {
        // a lifted line in pieces of LIFT_STEP_M, each end at its own height
        const n = lift ? Math.max(1, Math.ceil(Math.hypot(c[i + 1][0] - c[i][0], c[i + 1][1] - c[i][1]) / latticePerMetre / LIFT_STEP_M)) : 1;
        for (let k = 0; k < n; k++) {
          const at = (f: number): P2 => [c[i][0] + (c[i + 1][0] - c[i][0]) * f, c[i][1] + (c[i + 1][1] - c[i][1]) * f];
          lineOnFaces(at(k / n), at((k + 1) / n), look.bias, roadLines, index, lift);
        }
      }
      return;
    }
    // without the TIN the ribbon is sampled point by point and must clear the relief between them
    const bias = LINE_BIAS;

    // densify long segments so the ribbon follows terrain
    const path: LonLat[] = [];
    const flowing = ramp === CHANNEL_RAMP;
    const colours: number[] | undefined = flowing || isLaidSurface(ramp) ? [] : undefined;
    for (let i = 0; i < line.points.length - 1; i++) {
      const a = line.points[i];
      const b = line.points[i + 1];
      path.push(a);
      const [ax, az] = enu(a[0], a[1]);
      const [bx, bz] = enu(b[0], b[1]);
      const segLen = Math.hypot(bx - ax, bz - az);
      const steps = Math.min(64, Math.ceil(segLen / maxEdge));
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        path.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
      // All samples of the same mapped segment share its heading.
      if (colours) {
        const col = flowing ? flowRamp(bx - ax, bz - az) : pavingRamp(ramp, pavingSegment([ax, az], [bx, bz]));
        while (colours.length < path.length) colours.push(col);
      }
    }
    path.push(line.points[line.points.length - 1]);
    if (path.length < 2) return;

    const centers = path.map(([lon, lat]) => {
      const [x, z] = enu(lon, lat);
      const base = Math.max(sampleHeight(lon, lat), 0);
      return { lon, lat, x, z, y: base + bias * biasScale };
    });
    const drape = (width: number, raise: number, attrs?: VertexAttr[], target = out, material = ramp) => {
      const sides = centers.map((c, i) => {
        const prev = centers[Math.max(0, i - 1)];
        const next = centers[Math.min(centers.length - 1, i + 1)];
        const dx = next.x - prev.x, dz = next.z - prev.z;
        const scale = width / (Math.hypot(dx, dz) || 1);
        const x = -dz * scale, z = dx * scale, y = c.y + raise * biasScale;
        return [{ ...c, x: c.x + x, z: c.z + z, y }, { ...c, x: c.x - x, z: c.z - z, y }];
      });
      for (let i = 0; i < sides.length - 1; i++) {
        const col = material === ramp ? colours?.[i] ?? material : material;
        const [left, right] = sides[i], [nextLeft, nextRight] = sides[i + 1];
        emitTri(left, right, nextLeft, col, target, attrs?.[i]);
        emitTri(right, nextRight, nextLeft, col, target, attrs?.[i]);
      }
    };
    const track = look.rail || look.tram ? centers.map(({ x, z }) => ({ e: [x, z] as P2 })) : undefined;
    if (look.zone) drape(look.zone, -bias, undefined, railGround, RAIL_ZONE_RAMP);
    if (!look.tram || road || look.bridge) drape(look.zone ? look.zone : half, 0, look.rail && track ? trackSegs(track, look.zone ? 'sleepers' : 'ballast') : undefined);
    if (track) drape(RAIL_BAND_M, RAIL_TOP_M, trackSegs(track, 'rails'));
    if (road || track) {
      const index = look.iceRoad ? ICE_ROAD_LINE_INDEX : track ? RAIL_LINE_INDEX : ROAD_LINE_INDEX;
      for (let i = 0; i < centers.length - 1; i++) {
        const a = centers[i], b = centers[i + 1];
        roadLines.push(a.x, a.y, a.z, index, b.x, b.y, b.z, index);
      }
    }
  };

  const buildPoint = (p: OsmPoint): void => {
    // with the cover the square is the terrain's (an aeroArea face)
    if (p.tags.aeroway !== 'helipad' || cover) return;
    const bias = 1.2;
    const half = 8;
    const y = groundY(p.at[0], p.at[1], bias);
    const c = makePt(p.at[0], p.at[1], y);
    const a = { ...c, x: c.x - half, z: c.z - half };
    const b = { ...c, x: c.x + half, z: c.z - half };
    const d = { ...c, x: c.x + half, z: c.z + half };
    const e = { ...c, x: c.x - half, z: c.z + half };
    emitTri(a, b, d, RAMP.ASPHALT);
    emitTri(a, d, e, RAMP.ASPHALT);
  };

  /** colour of the terrain's imagery at a point (a face colour, snow-capable); earth without imagery */
  const groundColourAt = (lon: number, lat: number): number => {
    if (tin && opts.faceColor) {
      const [x, y] = toLattice([lon, lat]);
      for (const f of facesNear(x - 1e-6, y - 1e-6, x + 1e-6, y + 1e-6)) {
        const w1 = ((x - f.c[0][0]) * (f.c[2][1] - f.c[0][1]) - (f.c[2][0] - f.c[0][0]) * (y - f.c[0][1])) / f.det;
        const w2 = ((f.c[1][0] - f.c[0][0]) * (y - f.c[0][1]) - (x - f.c[0][0]) * (f.c[1][1] - f.c[0][1])) / f.det;
        if (w1 < -1e-9 || w2 < -1e-9 || w1 + w2 > 1 + 1e-9) continue;
        const rgb = imageryOf(f);
        if (rgb) return snowy(colourOf(rgb));
        break;
      }
    }
    return snowy(TUNNEL_EARTH);
  };

  /** a segment of a drawn road or railway, ENU metres, with its half width */
  interface Over { a: [number, number]; b: [number, number]; half: number; path: boolean }
  /** distance from point p to segment ab, metres */
  const segDist = (p: [number, number], a: [number, number], b: [number, number]): number => {
    const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2)) : 0;
    return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dz * t);
  };
  /** whether p lies inside the ENU ring */
  const inRing = (p: [number, number], ring: [number, number][]): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i], [xj, zj] = ring[j];
      if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  };
  /** where segment pq crosses segment ab, as a fraction of pq; undefined when they do not cross */
  const crossAt = (p: [number, number], q: [number, number], a: [number, number], b: [number, number]): number | undefined => {
    const rx = q[0] - p[0], rz = q[1] - p[1], sx = b[0] - a[0], sz = b[1] - a[1];
    const den = rx * sz - rz * sx;
    if (Math.abs(den) < 1e-9) return undefined;
    const t = ((a[0] - p[0]) * sz - (a[1] - p[1]) * sx) / den;
    const u = ((a[0] - p[0]) * rz - (a[1] - p[1]) * rx) / den;
    return t > 0 && t < 1 && u >= 0 && u <= 1 ? t : undefined;
  };

  /** a triangle of the tunnel mouths and underpass canopies, drawn with the roads */
  const tri = (a: number[], b: number[], c: number[], n: number[], ramp: number): void => {
    for (const q of [a, b, c]) {
      roads.verts.push(q[0], q[1], q[2], n[0], n[1], n[2]);
      roads.ramps.push(ramp);
      roads.attrs!.push(0, 0, 0, 0, 0);
    }
  };
  const quad = (a: number[], b: number[], c: number[], d: number[], n: number[], ramp: number): void => {
    tri(a, b, c, n, ramp);
    tri(a, c, d, n, ramp);
  };

  /**
   * A pedestrian underpass's way in: a box over the stairs down, standing on the ground at the
   * mouth and running CANOPY.LENGTH along the way, its front a dark opening, a roof slab with eaves
   * on top. `points` start at the mouth and run into the tunnel. 'portal' (nothing built) where the
   * ground rises over the box within its length: a path into a hill or an embankment. 'none'
   * (nothing at all) where the box would stand on a carriageway or a railway of `over` (a mouth on
   * the road: the way just goes under it), or the mouth is in or at a mapped building of `sites`, or
   * the box runs into one (the entrance pavilion OSM has, or a building the underpass opens into).
   */
  const buildCanopy = (points: LonLat[], half: number, over: Over[], sites: () => Site[]): 'built' | 'portal' | 'none' => {
    const pe = points.map(([lon, lat]) => enu(lon, lat));
    let total = 0;
    for (let i = 1; i < pe.length; i++) total += Math.hypot(pe[i][0] - pe[i - 1][0], pe[i][1] - pe[i - 1][1]);
    if (total < 1) return 'portal';
    // the box's axis: from the mouth toward the point CANOPY.LENGTH along the way (straight)
    const len = Math.min(CANOPY.LENGTH, total);
    let [ex, ez] = pe[1], walked = 0;
    for (let i = 1; i < pe.length; i++) {
      const d = Math.hypot(pe[i][0] - pe[i - 1][0], pe[i][1] - pe[i - 1][1]);
      if (walked + d >= len) { const t = d > 0 ? (len - walked) / d : 0; ex = pe[i - 1][0] + (pe[i][0] - pe[i - 1][0]) * t; ez = pe[i - 1][1] + (pe[i][1] - pe[i - 1][1]) * t; break; }
      walked += d;
    }
    const [x0, z0] = pe[0];
    const tl = Math.hypot(ex - x0, ez - z0);
    if (tl < 1) return 'portal';
    const tx = (ex - x0) / tl, tz = (ez - z0) / tl, lx = -tz, lz = tx;
    const wi = Math.max(half + CANOPY.CLEARANCE, CANOPY.MIN_WIDTH / 2), wo = wi + 0.15;
    // the roof's footprint, a point a metre or so (and its edges, its middle line)
    const ue = wo + CANOPY.EAVE, foot: [number, number][] = [];
    for (let k = 0, n = Math.ceil(tl + 2 * CANOPY.EAVE); k <= n; k++) {
      const sk = -CANOPY.EAVE + ((tl + 2 * CANOPY.EAVE) * k) / n;
      for (const u of [-ue, 0, ue]) foot.push([x0 + tx * sk + lx * u, z0 + tz * sk + lz * u]);
    }
    if (over.some((r) => !r.path && foot.some((q) => segDist(q, r.a, r.b) < r.half))) return 'none';
    const mouth: [number, number] = [x0, z0];
    for (const site of sites()) {
      if (Math.abs(site.cx - x0) > site.reach + CANOPY.LENGTH + ue || Math.abs(site.cz - z0) > site.reach + CANOPY.LENGTH + ue) continue;
      if (inRing(mouth, site.ring) || site.ring.some((a, i) => segDist(mouth, a, site.ring[(i + 1) % site.ring.length]) < CANOPY.AT_BUILDING_M)) return 'none';
      if (foot.some((q) => inRing(q, site.ring))) return 'none';
    }
    const heightAt = (x: number, z: number): number => {
      const ll = enuToLatLon(center, x, -z, 0);
      return sampleHeight(ll.lon, ll.lat);
    };
    const corners = [[0, -wo], [0, wo], [tl, -wo], [tl, wo]].map(([s, u]) => heightAt(x0 + tx * s + lx * u, z0 + tz * s + lz * u));
    const ground0 = Math.max(heightAt(x0, z0), 0);
    // a hill or an embankment over the way: a tunnel proper
    if (Math.max(...corners) > ground0 + CANOPY.HEIGHT) return 'portal';
    const floor = Math.max(ground0, ...corners) + LINE_BIAS * biasScale;
    const below = floor - Math.min(...corners) + CANOPY.FOOT;
    /** a point `s` along the box, `u` to its left, `y` over the floor */
    const p = (s: number, u: number, y: number): number[] => [x0 + tx * s + lx * u, floor + y, z0 + tz * s + lz * u];
    const T = [tx, 0, tz], L = [lx, 0, lz], UP = [0, 1, 0];
    const neg = (v: number[]) => v.map((c) => -c);
    /** an axis-aligned box in the canopy's frame, all six faces */
    const box = (s0: number, s1: number, u0: number, u1: number, y0: number, y1: number, ramp: number, under = true): void => {
      quad(p(s0, u0, y1), p(s1, u0, y1), p(s1, u1, y1), p(s0, u1, y1), UP, ramp);
      if (under) quad(p(s0, u0, y0), p(s1, u0, y0), p(s1, u1, y0), p(s0, u1, y0), neg(UP), ramp);
      quad(p(s0, u0, y0), p(s1, u0, y0), p(s1, u0, y1), p(s0, u0, y1), neg(L), ramp);
      quad(p(s0, u1, y0), p(s1, u1, y0), p(s1, u1, y1), p(s0, u1, y1), L, ramp);
      quad(p(s0, u0, y0), p(s0, u1, y0), p(s0, u1, y1), p(s0, u0, y1), neg(T), ramp);
      quad(p(s1, u0, y0), p(s1, u1, y0), p(s1, u1, y1), p(s1, u0, y1), T, ramp);
    };
    const H = CANOPY.HEIGHT, top = H - CANOPY.LINTEL, r = CANOPY.RECESS;
    // the side walls, the back wall and the lintel over the opening
    box(0, tl, -wo, -wi, -below, H, CANOPY_WALL, false);
    box(0, tl, wi, wo, -below, H, CANOPY_WALL, false);
    box(tl - 0.15, tl, -wi, wi, -below, H, CANOPY_WALL, false);
    box(0, r, -wi, wi, top, H, CANOPY_WALL);
    // the opening: the dark of the stairs going down, a little way in
    quad(p(r, -wi, -below), p(r, wi, -below), p(r, wi, top), p(r, -wi, top), neg(T), TUNNEL_DARK);
    // the roof slab, its eaves past the walls
    const e = CANOPY.EAVE;
    box(-e, tl + e, -wo - e, wo + e, H, H + CANOPY.ROOF, CANOPY_ROOF);
    return 'built';
  };
  /** a building's outer ring in ENU metres, its centre and the radius about it, for buildCanopy */
  interface Site { ring: [number, number][]; cx: number; cz: number; reach: number }

  /**
   * A tunnel's mouth: a dark arched opening at the road, framed by a tube of the ground's colour
   * that runs on along the tunnel's line, level with the road at the mouth, until the hill buries
   * it. `points` start at the portal and run into the tunnel.
   */
  const buildPortal = (points: LonLat[], half: number, over: Over[], mouth?: TunnelMouth, pavement = RAMP.ASPHALT, opening = TUNNEL_OPENING_M): void => {
    const pe = points.map(([lon, lat]) => enu(lon, lat));
    const cum = [0];
    for (let i = 1; i < pe.length; i++) cum.push(cum[i - 1] + Math.hypot(pe[i][0] - pe[i - 1][0], pe[i][1] - pe[i - 1][1]));
    const total = cum[cum.length - 1];
    if (total < 1) return;
    const along = (s: number): [number, number] => {
      s = Math.max(0, Math.min(total, s));
      let i = 0;
      while (i < pe.length - 2 && cum[i + 1] < s) i++;
      const t = cum[i + 1] > cum[i] ? (s - cum[i]) / (cum[i + 1] - cum[i]) : 0;
      return [pe[i][0] + (pe[i + 1][0] - pe[i][0]) * t, pe[i][1] + (pe[i + 1][1] - pe[i][1]) * t];
    };
    /** position and sideways unit vector of the tube's cross-section at `s` metres in */
    const frame = (s: number) => {
      const [x, z] = along(s);
      const d = Math.max(0, s);
      const [ax, az] = along(d - PORTAL.STEP / 2), [bx, bz] = along(d + PORTAL.STEP / 2);
      const tl = Math.hypot(bx - ax, bz - az) || 1;
      const tx = (bx - ax) / tl, tz = (bz - az) / tl;
      return { x: x + Math.min(0, s) * tx, z: z + Math.min(0, s) * tz, tx, tz, lx: -tz, lz: tx };
    };
    type Frame = ReturnType<typeof frame>;

    const section = mouth ? ROAD_PORTAL : PORTAL;
    const spring = mouth ? section.SPRING * opening / TUNNEL_OPENING_M : section.SPRING;
    const wi = half + section.CLEARANCE, risei = mouth ? opening - spring : Math.min(PORTAL.RISE, wi * 0.6);
    const wo = wi + section.WALL, riseo = risei + section.WALL;
    const [lon0, lat0] = points[0];
    const floor = mouth ? Math.max(mouth.floor, 0) : Math.max(sampleHeight(lon0, lat0), 0) + LINE_BIAS * biasScale;
    const crown = floor + spring + riseo;
    const heightAt = (x: number, z: number): number => {
      const ll = enuToLatLon(center, x, -z, 0);
      return sampleHeight(ll.lon, ll.lat);
    };

    // a road or railway over the tunnel is its cover (an underpass under an embankment the DEM does
    // not have): the tube stops short of it instead of rising over it
    const reach = Math.min(mouth?.cut ? ROAD_PORTAL.CUT_REACH : PORTAL.MAX, total / 2);
    let length = reach;
    for (const r of over) {
      for (let i = 0; i + 1 < pe.length; i++) {
        const t = crossAt(pe[i], pe[i + 1], r.a, r.b);
        if (t !== undefined) length = Math.min(length, cum[i] + t * (cum[i + 1] - cum[i]) - r.half - section.WALL);
      }
    }
    /** a way over the tunnel stops the tube short */
    const covered = length < reach;
    // the mouth itself is under that road: the tunnel just goes in beneath it
    if (length < 2 && !mouth?.cut) return;
    if (mouth?.cut) length = Math.max(Math.min(2, reach), length);
    // rings every STEP until the hill covers the tube's crown and both its sides
    const front = mouth ? -ROAD_PORTAL.PROJECTION : 0;
    const rings: Frame[] = mouth ? [frame(front)] : [];
    let buried = false;
    for (let s = 0; ; s += PORTAL.STEP) {
      const f = frame(Math.min(s, length));
      rings.push(f);
      if (s >= length) break;
      if (s > 0 && [0, -wo, wo].every((u) => heightAt(f.x + f.lx * u, f.z + f.lz * u) >= crown)) { buried = true; break; }
    }
    // an underpass under ways on the flat (on an embankment the DEM does not have: the East London
    // line under Thameslink's): no hill takes the tube in, so none stands on open ground before them
    if (covered && !buried && !mouth?.cut) return;

    /** cross-section from the left foot up the wall, over the arch and down to the right foot */
    const profile = (w: number, rise: number): P2[] => {
      const p: P2[] = [[-w, -PORTAL.FOOT], [-w, spring]];
      for (let k = 1; k < PORTAL.SIDES; k++) {
        const a = Math.PI * (1 - k / PORTAL.SIDES);
        p.push([w * Math.cos(a), spring + rise * Math.sin(a)]);
      }
      p.push([w, spring], [w, -PORTAL.FOOT]);
      return p;
    };
    const inner = profile(wi, risei), outer = profile(wo, riseo);
    const at = (f: Frame, [u, y]: P2): number[] => [f.x + f.lx * u, floor + y, f.z + f.lz * u];
    /** a surface swept along the profile from ring a to ring b; `out` 1 faces away from the axis */
    const sweep = (prof: P2[], a: Frame, b: Frame, out: 1 | -1, ramp: number): void => {
      for (let j = 0; j + 1 < prof.length; j++) {
        const du = prof[j + 1][0] - prof[j][0], dy = prof[j + 1][1] - prof[j][1], len = Math.hypot(du, dy) || 1;
        const nu = (-dy / len) * out, ny = (du / len) * out;
        quad(at(a, prof[j]), at(b, prof[j]), at(b, prof[j + 1]), at(a, prof[j + 1]), [a.lx * nu, ny, a.lz * nu], ramp);
      }
    };
    /** the profile's area filled at a ring, facing along `sign` × the tunnel's direction */
    const cap = (prof: P2[], f: Frame, sign: 1 | -1, ramp: number): void => {
      const c = at(f, [0, spring]);
      for (let j = 0; j + 1 < prof.length; j++) tri(c, at(f, prof[j]), at(f, prof[j + 1]), [f.tx * sign, 0, f.tz * sign], ramp);
      tri(c, at(f, prof[prof.length - 1]), at(f, prof[0]), [f.tx * sign, 0, f.tz * sign], ramp);
    };

    const last = rings[rings.length - 1];
    const lastLl = enuToLatLon(center, last.x, -last.z, 0);
    // the hillside the tube runs into, not the road cut at the mouth
    const earth = mouth?.cut ? snowy(colour(155, 151, 141)) : groundColourAt(lastLl.lon, lastLl.lat);
    for (let i = 0; i + 1 < rings.length; i++) sweep(outer, rings[i], rings[i + 1], 1, earth);
    // the far end, in case the hill leaves it open
    cap(outer, last, 1, earth);
    // the mouth: the shell's cut end around the opening
    const m = rings[0];
    for (let j = 0; j + 1 < inner.length; j++) {
      quad(at(m, inner[j]), at(m, outer[j]), at(m, outer[j + 1]), at(m, inner[j + 1]), [-m.tx, 0, -m.tz], earth);
    }
    // the opening: a short dark reveal and the dark beyond it (the hill inside the tube stays hidden)
    let recessAt = Math.min(1.5, length / 2);
    if (mouth) {
      // Close the visible recess just before the terrain reaches the floor. The shell continues
      // through the slope behind it, while the road surface and terrain above stay continuous.
      for (let s = front + ROAD_PORTAL.REVEAL_STEP; s <= recessAt; s += ROAD_PORTAL.REVEAL_STEP) {
        const f = frame(s);
        const covered = [-half, -half / 2, 0, half / 2, half].some((u) =>
          heightAt(f.x + u * f.lx, f.z + u * f.lz) > floor + 0.15);
        if (!covered) continue;
        recessAt = s - ROAD_PORTAL.REVEAL_STEP / 2;
        break;
      }
    }
    const recess = frame(recessAt);
    sweep(inner, m, recess, -1, mouth ? TUNNEL_LINING : TUNNEL_DARK);
    cap(inner, recess, -1, TUNNEL_DARK);
    if (mouth && recessAt > 0) {
      const start = frame(0), roadY = 0.02;
      const ramp = pavingRamp(pavement, pavingSegment([start.x, start.z], [recess.x, recess.z]));
      quad(at(start, [-half, roadY]), at(recess, [-half, roadY]), at(recess, [half, roadY]), at(start, [half, roadY]), [0, 1, 0], ramp);
    }
  };

  /** every way end of a tunnel that no other tunnel way continues from, inside this tile */
  const buildPortals = (): void => {
    const tunnels = opts.data.lines.filter((l) => l.points.length >= 2 && isTunnel(l.tags));
    if (!tunnels.length) return;
    const key = (p: LonLat): string => `${p[0]},${p[1]}`;
    const urbanRail = (tags: OsmLine['tags']): boolean => tags.railway === 'subway' || tags.railway === 'tram';
    const parkingDrive = (tags: OsmLine['tags']) => tags.highway === 'service'
      && (tags.service === 'driveway' || tags.service === 'parking_aisle');
    const surfaceWays = new Set<string>();
    const family = (tags: OsmLine['tags']) => tags.railway ?? 'road';
    for (const l of opts.data.lines) {
      if ((!l.tags.highway && !l.tags.railway) || l.points.length < 2 || isTunnel(l.tags) || l.tags.location === 'underground') continue;
      const style = classifyLine(l.tags);
      if (!style || style.path) continue;
      for (const p of l.points) surfaceWays.add(`${family(l.tags)}|${key(p)}`);
    }
    const ends = new Map<string, number>();
    for (const l of tunnels) for (const e of [l.points[0], l.points[l.points.length - 1]]) ends.set(key(e), (ends.get(key(e)) ?? 0) + 1);
    const b = tileBounds(tile);
    const inTile = ([lon, lat]: LonLat): boolean => lon >= b.west && lon < b.east && lat >= b.south && lat < b.north;
    let over: Over[] | undefined;
    let sites: Site[] | undefined;
    interface PortalEnd {
      points: LonLat[];
      half: number;
      ramp: number;
      opening: number;
      group: string;
      mouth?: TunnelMouth;
    }
    const portals: PortalEnd[] = [];
    const siteList = (): Site[] => (sites ??= opts.data.buildings.flatMap((bd) => {
      const ring = bd.rings[0]?.map(([lon, lat]) => enu(lon, lat));
      if (!ring || ring.length < 3) return [];
      let cx = 0, cz = 0;
      for (const [x, z] of ring) { cx += x; cz += z; }
      cx /= ring.length; cz /= ring.length;
      return [{ ring, cx, cz, reach: Math.max(...ring.map(([x, z]) => Math.hypot(x - cx, z - cz))) }];
    }));
    for (const l of tunnels) {
      const style = classifyLine(l.tags);
      if (!style) continue;
      const first = l.points[0], lastPt = l.points[l.points.length - 1];
      // A driveway can end inside a garage, as metro tracks can end inside a station.
      const needsApproach = urbanRail(l.tags) || parkingDrive(l.tags) || l.tags.location === 'underground';
      const atMouth = (p: LonLat) => ends.get(key(p)) === 1
        && (inTile(p) || opts.roads?.tunnels?.mouths.has(key(p)))
        && (!needsApproach || surfaceWays.has(`${family(l.tags)}|${key(p)}`));
      const atFirst = atMouth(first), atLast = atMouth(lastPt);
      if (!atFirst && !atLast) continue;
      over ??= opts.data.lines.flatMap((r) => {
        if ((!r.tags.highway && !r.tags.railway) || isTunnel(r.tags)) return [];
        const rs = classifyLine(r.tags);
        if (!rs) return [];
        const pts = r.points.map(([lon, lat]) => enu(lon, lat));
        return pts.slice(1).map((b, i) => ({ a: pts[i], b, half: rs.width / 2, path: !!rs.path }));
      });
      // a footway's underpass: a canopy over the stairs, unless a hill or an embankment covers it
      // (a portal), or the mouth is on a road or at a mapped building (nothing)
      const canopy = CANOPY.KINDS.has(l.tags.highway ?? '');
      const mouth = (pts: LonLat[]): void => {
        if (canopy && !inTile(pts[0])) return;
        const c = canopy ? buildCanopy(pts, style.width / 2, over!, siteList) : 'portal';
        if (c === 'portal') portals.push({
          points: pts, half: style.width / 2, ramp: style.ramp, opening: parkingDrive(l.tags) ? 2.5 : TUNNEL_OPENING_M,
          group: `${family(l.tags)}|${l.tags.layer ?? ''}`, mouth: opts.roads?.tunnels?.mouths.get(key(pts[0])),
        });
      };
      if (atFirst) mouth(l.points);
      if (atLast) mouth([...l.points].reverse());
    }
    // Adjacent parallel tubes at the same level can share one excavated entrance.
    portals.sort((a, b) => a.points[0][0] - b.points[0][0] || a.points[0][1] - b.points[0][1]);
    const axes = portals.map(({ points }) => {
      const [x, z] = enu(...points[0]);
      const [nx, nz] = enu(...points[1]);
      const d = Math.hypot(nx - x, nz - z) || 1;
      return { x, z, dx: (nx - x) / d, dz: (nz - z) / d };
    });
    const used = new Set<number>();
    for (const [i, portal] of portals.entries()) {
      if (used.has(i)) continue;
      const { x, z, dx, dz } = axes[i];
      let lo = -portal.half, hi = portal.half, front = 0;
      let members = 1, floor = portal.mouth?.floor ?? 0, cut = portal.mouth?.cut ?? false;
      if (portal.mouth) {
        const neighbours = [];
        for (let j = i + 1; j < portals.length; j++) {
          const other = portals[j];
          if (used.has(j) || !other.mouth || portal.group !== other.group || Math.abs(portal.mouth.floor - other.mouth.floor) > 0.75) continue;
          const a = axes[j], ex = a.x - x, ez = a.z - z;
          const along = ex * dx + ez * dz, across = -ex * dz + ez * dx;
          if (dx * a.dx + dz * a.dz < 0.94 || Math.abs(along) > 5) continue;
          neighbours.push({ j, along, lo: across - other.half, hi: across + other.half, mouth: other.mouth });
        }
        const margin = 2 * (ROAD_PORTAL.CLEARANCE + ROAD_PORTAL.WALL);
        let previous: number;
        do {
          previous = members;
          for (const other of neighbours) {
            if (used.has(other.j) || other.hi + margin < lo || other.lo - margin > hi) continue;
            used.add(other.j);
            members++;
            lo = Math.min(lo, other.lo);
            hi = Math.max(hi, other.hi);
            front = Math.min(front, other.along);
            floor = Math.min(floor, other.mouth.floor);
            cut ||= other.mouth.cut;
          }
        } while (members > previous);
      }
      if (members === 1) {
        if (inTile(portal.points[0])) buildPortal(portal.points, portal.half, over!, portal.mouth, portal.ramp, portal.opening);
        continue;
      }
      const middle = (lo + hi) / 2;
      const move = (p: LonLat, along: number): LonLat => {
        const [px, pz] = enu(...p);
        const ll = enuToLatLon(center, px - middle * dz + along * dx, -(pz + middle * dx + along * dz), 0);
        return [ll.lon, ll.lat];
      };
      const points = portal.points.map((p, k) => move(p, k === 0 ? front : 0));
      if (inTile(points[0])) buildPortal(points, (hi - lo) / 2, over!, { floor, cut }, portal.ramp, portal.opening);
    }
  };

  /**
   * What carries the lifted ways (bridge-mesher.ts). With the cover, the slab and the ribbon
   * use the same limits where the road goes back onto the ground.
   */
  const buildBridges = (): PackedMesh & { deckHeight?: DeckHeightSampler; beacons?: Float32Array } => {
    if (!levels || !tin || !raisedWays.length) return { vertices: new Float32Array(0), ramps: new Uint32Array(0) };
    const g = tin.grid;
    const latticeAt = (x: number, z: number): P2 => {
      const ll = enuToLatLon(center, x, -z, 0);
      return toLattice([ll.lon, ll.lat]);
    };
    const groundAt = (x: number, z: number): number => {
      const ll = enuToLatLon(center, x, -z, 0);
      return Math.max(sampleHeight(ll.lon, ll.lat), 0);
    };
    // every drawn road and railway: no pier stands on one
    const others = opts.data.lines.flatMap((l) => {
      if ((!l.tags.highway && !l.tags.railway) || isTunnel(l.tags)) return [];
      const style = classifyLine(l.tags);
      if (!style) return [];
      const p = l.points.map(([lon, lat]) => enu(lon, lat));
      return p.slice(1).map((b, i) => ({ a: p[i], b, reach: style.width / 2 + 1, tags: l.tags }));
    });
    /** a lifted path (a footbridge, its ramp or steps): a structure, its decks met in mitres at its bends and nodes */
    const structure = (line: OsmLine): boolean => !!line.tags.highway && PATH_STRUCTURE.has(line.tags.highway);
    const deckRuns = new Map<OsmLine, [number, number][]>();
    if (coverLift) for (const w of raisedWays) {
      const { runs } = liftedRuns(w.line, w.line.points.map(([lon, lat]) => enu(lon, lat)), coverLift);
      deckRuns.set(w.line, runs);
      const cuts = runs.flat();
      const pts: typeof w.pts = [w.pts[0]];
      let next = 0;
      for (let i = 1; i < w.pts.length; i++) {
        const a = w.pts[i - 1], b = w.pts[i];
        for (; next < cuts.length && cuts[next] < b.d - 1e-6; next++) {
          const d = cuts[next];
          if (d <= a.d + 1e-6) continue;
          const t = (d - a.d) / (b.d - a.d);
          const lerp = (p: P2, q: P2): P2 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
          pts.push({ d, e: lerp(a.e, b.e), c: lerp(a.c, b.c) });
        }
        pts.push(b);
      }
      w.pts = pts;
    }
    const liftsOf = new Map<(typeof raisedWays)[number], number[]>();
    for (const w of raisedWays) liftsOf.set(w, w.pts.map((p) => levels.liftAt(w.line, p.d)));
    /** whether the stretch from vertex i to j of a way has a body (buildBridges' own rule below) */
    const built = (w: (typeof raisedWays)[number], i: number, j: number): boolean => {
      const runs = deckRuns.get(w.line);
      if (runs) {
        const d = (w.pts[i].d + w.pts[j].d) / 2;
        return runs.some(([from, to]) => d >= from && d <= to);
      }
      const l = liftsOf.get(w)!;
      return l[i] >= DECK_MIN_LIFT_M || l[j] >= DECK_MIN_LIFT_M;
    };
    // the structures' vertices by place (mm): where they meet
    const nodeKey = (e: [number, number]): string => `${Math.round(e[0] * 1000)},${Math.round(e[1] * 1000)}`;
    const atNode = new Map<string, Array<{ w: (typeof raisedWays)[number]; i: number }>>();
    for (const w of raisedWays) {
      if (!structure(w.line) && !isBridge(w.line.tags)) continue;
      // A sampling point can fall on another road without being an OSM node.
      w.pts.forEach((p, i) => {
        if (!p.mapped) return;
        const k = nodeKey(p.e), list = atNode.get(k);
        if (list) list.push({ w, i });
        else atNode.set(k, [{ w, i }]);
      });
    }
    interface Edges { l: [number, number]; r: [number, number]; li: [number, number]; ri: [number, number]; legs: number }
    const joints = new Map<string, Map<string, Edges>>();
    /** the deck's edges at vertex i of structure w, of its stretch towards vertex j (deckJoint of every stretch built there) */
    const edgesAt = (w: (typeof raisedWays)[number], i: number, j: number): Edges | undefined => {
      const key = nodeKey(w.pts[i].e);
      let joint = joints.get(key);
      if (!joint) {
        joints.set(key, (joint = new Map()));
        const legs: JointLeg[] = [], ids: string[] = [];
        (atNode.get(key) ?? []).forEach(({ w: o, i: oi }, n) => {
          for (const oj of [oi - 1, oi + 1]) {
            if (oj < 0 || oj >= o.pts.length || !built(o, oi, oj)) continue;
            const dx = o.pts[oj].e[0] - o.pts[oi].e[0], dz = o.pts[oj].e[1] - o.pts[oi].e[1], len = Math.hypot(dx, dz);
            if (len < 1e-6) continue;
            legs.push({ dir: [dx / len, dz / len], half: halfOf(o, o.pts[oi].d), length: len });
            ids.push(`${n}:${oj > oi ? 1 : 0}`);
          }
        });
        const outer = deckJoint(w.pts[i].e, legs), inner = deckJoint(w.pts[i].e, legs, PARAPET_THICK_M);
        (atNode.get(key) ?? []).forEach(({ w: o, i: oi }, n) => {
          for (const fwd of [0, 1]) {
            const q = ids.indexOf(`${n}:${fwd}`);
            if (q < 0) continue;
            // a stretch back along the way: its left is the way's right
            const e: Edges = fwd
              ? { l: outer[q].l, r: outer[q].r, li: inner[q].l, ri: inner[q].r, legs: legs.length }
              : { l: outer[q].r, r: outer[q].l, li: inner[q].r, ri: inner[q].l, legs: legs.length };
            joint!.set(`${raisedWays.indexOf(o)}:${oi}:${fwd}`, e);
          }
        });
      }
      return joint.get(`${raisedWays.indexOf(w)}:${i}:${j > i ? 1 : 0}`);
    };
    /** a way's deck's half width `d` metres along it: its road's as drawn */
    const halfOf = (w: (typeof raisedWays)[number], d: number): number => {
      const hs = w.halves;
      // A mapped carriageway width excludes its parapets.
      const extra = isBridge(w.line.tags) && w.line.tags.highway && !structure(w.line) && !isTimberBridge(w.line.tags, outlineOf(w.line)?.tags) ? PARAPET_THICK_M : 0;
      if (!hs) return w.half + extra;
      let k = 1;
      while (k < hs.d.length - 1 && hs.d[k] < d) k++;
      const d0 = hs.d[k - 1], d1 = hs.d[k], t = d1 > d0 ? Math.max(0, Math.min(1, (d - d0) / (d1 - d0))) : 0;
      return hs.h[k - 1] + (hs.h[k] - hs.h[k - 1]) * t + extra;
    };
    interface DeckSpan {
      a: P2; dx: number; dz: number; lengthSq: number;
      halfA: number; halfB: number; yA: number; yB: number; level: boolean;
    }
    const barrierDecks = new Map<number, DeckSpan[]>();
    for (const { tags } of opts.data.lines) {
      if (!tags.barrier) continue;
      const layer = roadLayer(tags);
      if (layer > 0 && !barrierDecks.has(layer)) barrierDecks.set(layer, []);
    }
    interface Raw { e: [number, number]; d: number; lift: number; edges?: Edges }
    const runs: DeckRun[] = [];
    for (const w of raisedWays) {
      const path = structure(w.line);
      const bridge = isBridge(w.line.tags) || path;
      const group = opts.roads?.deckGroups?.get(w.line);
      const outline = isBridge(w.line.tags) ? outlineOf(w.line) : undefined;
      const lifts = liftsOf.get(w)!;
      const layer = roadLayer(w.line.tags), level = levelDeck(w.line), bias = w.bias * biasScale;
      const supports = barrierDecks.get(layer);
      const blocked: NonNullable<DeckRun['blocked']> = (x, z, joined) => others.some((o) => {
        if (o.tags === w.line.tags || joined?.has(o.tags)) return false;
        const dx = o.b[0] - o.a[0], dz = o.b[1] - o.a[1], l2 = dx * dx + dz * dz;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - o.a[0]) * dx + (z - o.a[1]) * dz) / l2)) : 0;
        return Math.hypot(x - o.a[0] - dx * t, z - o.a[1] - dz * t) < o.reach;
      });
      let cur: Raw[] = [];
      let overhangFrom = 0;
      const flush = (overhangTo = 0): void => {
        if (cur.length >= 2) {
          const raw = cur;
          const stations = raw.map((p, i): DeckStation => {
            const a = raw[Math.max(0, i - 1)].e, b = raw[Math.min(raw.length - 1, i + 1)].e;
            const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
            // left of the way's direction (x east, z south)
            const nx = (b[1] - a[1]) / l, nz = -(b[0] - a[0]) / l;
            const [x, z] = p.e, ground = groundAt(x, z), half = halfOf(w, p.d);
            const base = level ? groundAlong(w.line, p.d) : ground;
            const cut = (i === 0 && overhangFrom > 0) || (i === raw.length - 1 && overhangTo > 0);
            const clearance = cover && !path && !cut && p.lift >= JUNCTION_LIFT_M ? DECK_OVER_PATH_M : 0;
            return {
              d: p.d, x, z, y: base + bias + p.lift + clearance, ground,
              groundL: groundAt(x + nx * half, z + nz * half), groundR: groundAt(x - nx * half, z - nz * half),
              nx, nz, half,
              ...(p.edges ? { l: p.edges.l, r: p.edges.r, li: p.edges.li, ri: p.edges.ri } : {}),
            };
          });
          const joined: [boolean, boolean] = [(raw[0].edges?.legs ?? 0) >= 2, (raw.at(-1)!.edges?.legs ?? 0) >= 2];
          if (bridge) for (const k of [0, 1] as const) {
            if (joined[k] || (k ? overhangTo : overhangFrom) > 0) continue;
            if (path && cover && !group && trimPathLanding(stations, k, w.line, cover, toLattice, latticeAt, groundAt)) {
              if (stations.length < 2) { cur = []; return; }
              continue;
            }
            const s = k ? stations.at(-1)! : stations[0];
            const inside = k ? s.d < w.pts.at(-1)!.d - 1e-5 : s.d > 1e-5;
            const dir = inside ? undefined : k ? w.ends?.end : w.ends?.start;
            if (dir) {
              // Use the same bisector as the ground ribbon on the other bank.
              const sign = k ? -1 : 1;
              const [e] = deckJoint([s.x, s.z], [
                { dir: [-s.nz * sign, s.nx * sign], half: s.half }, { dir, half: s.half },
              ]);
              s.l = k ? e.r : e.l;
              s.r = k ? e.l : e.r;
              const inset = 1 - Math.min(0.4, PARAPET_THICK_M / s.half);
              const inner = ([x, z]: P2): P2 => [s.x + (x - s.x) * inset, s.z + (z - s.z) * inset];
              s.li = inner(s.l);
              s.ri = inner(s.r);
            }
            const node = k ? w.line.points.at(-1)! : w.line.points[0];
            const arms = path && !inside ? groundArms.get(node.join(',')) ?? 0 : 0;
            if (cover && opts.roads && (inside || dir || arms || deckLandings?.has(w.line)) && !group) {
              s.landing = 'ground';
              s.y = s.ground;
              if (arms >= 2) trimPathCorners(stations, k, node, cover, toLattice, latticeAt);
            }
          }
          const m = raw[raw.length >> 1].e, ll = enuToLatLon(center, m[0], -m[1], 0);
          runs.push({
            stations, bridge, blocked, joined, surface: w.surface, pavement: w.pavement, owner: w.line.tags, level, groundAt, layer, group, outline,
            cut: [overhangFrom > 0, overhangTo > 0], overhang: [overhangFrom, overhangTo],
            earth: groundColourAt(ll.lon, ll.lat),
            // Ramps and stairs at ground level stand on walls. Raised walkways use slabs.
            solid: path && !isBridge(w.line.tags) && roadLayer(w.line.tags) <= 0,
          });
        }
        cur = [];
      };
      for (let i = 0; i + 1 < w.pts.length; i++) {
        const a = w.pts[i], b = w.pts[i + 1];
        // from the vertex before the lift passes DECK_MIN_LIFT_M: no lifted stretch without a body
        if (!built(w, i, i + 1)) { flush(); continue; }
        if (supports) {
          // Keep the buffered ends too: a barrier segment owned here can cross a tile edge.
          const dx = b.e[0] - a.e[0], dz = b.e[1] - a.e[1], lengthSq = dx * dx + dz * dz;
          if (lengthSq > 0) supports.push({
            a: a.e, dx, dz, lengthSq, level,
            halfA: halfOf(w, a.d), halfB: halfOf(w, b.d),
            yA: lifts[i] + bias + (level ? groundAlong(w.line, a.d) : 0),
            yB: lifts[i + 1] + bias + (level ? groundAlong(w.line, b.d) : 0),
          });
        }
        // this tile's part of the segment (Liang–Barsky on the lattice square)
        let t0 = 0, t1 = 1, inside = true;
        const dx = b.c[0] - a.c[0], dy = b.c[1] - a.c[1];
        for (const [p, q] of [[-dx, a.c[0]], [dx, g - a.c[0]], [-dy, a.c[1]], [dy, g - a.c[1]]]) {
          if (p === 0) { if (q < 0) inside = false; continue; }
          const r = q / p;
          if (p < 0) t0 = Math.max(t0, r);
          else t1 = Math.min(t1, r);
        }
        if (!inside || t0 >= t1) { flush(); continue; }
        const at = (t: number): Raw => {
          const d = a.d + (b.d - a.d) * t;
          // Use the road ribbon's profile at a clipped station. Lift is relative to the ground at that station.
          const lift = level && t > 0 && t < 1 ? levels.liftAt(w.line, d) : lifts[i] + (lifts[i + 1] - lifts[i]) * t;
          return {
            e: [a.e[0] + (b.e[0] - a.e[0]) * t, a.e[1] + (b.e[1] - a.e[1]) * t], d, lift,
            // at a vertex of a structure: its edges as its joint there has them (cut by the tile: square)
            edges: !bridge ? undefined : t === 0 ? edgesAt(w, i, i + 1) : t === 1 ? edgesAt(w, i + 1, i) : undefined,
          };
        };
        const from = at(t0);
        const length = Math.hypot(b.e[0] - a.e[0], b.e[1] - a.e[1]);
        // more than two stretches meet at this vertex: each a run of its own, ended at the node
        if (t0 > 0 || (from.edges?.legs ?? 0) > 2) flush();
        if (!cur.length) { cur.push(from); overhangFrom = t0 * length; }
        const to = at(t1);
        cur.push(to);
        if (t1 < 1 || (to.edges?.legs ?? 0) > 2) flush((1 - t1) * length);
      }
      flush();
    }
    fitBridgeOutlines(runs, opts.data.areas, enu);
    const bounds = tileBounds(tile);
    let locate: ReturnType<typeof latticeLocator> | undefined;
    const cableStayed = buildCableStayedBridge(runs, opts.data.areas, enu, groundAt, (x, z) => {
      const [u, v] = latticeAt(x, z);
      const face = (locate ??= latticeLocator(tin, g))(u, v)?.tri;
      const shape = cover?.shapes[cover.locate(u, v)];
      return isWaterCover(shape?.kind) || (face !== undefined && (isSeaFace(tin, face) || !!tin.standingWater?.[face]));
    }, (x, z) => {
      const { lon, lat } = enuToLatLon(center, x, -z, 0);
      return lon >= bounds.west && lon < bounds.east && lat > bounds.south && lat <= bounds.north;
    });
    const slab = buildDecks(runs, (a, b, c, owner) => deckClearance.add(a, b, c, owner));
    const mesh = cableStayed ? joinMeshes([slab, cableStayed]) : slab;
    if (cableStayed && slab.attrs) {
      // The cable-stayed structure follows the slab and has no fence attributes.
      mesh.attrs = new Float32Array(mesh.ramps.length * WINDOW_ATTR_FLOATS);
      mesh.attrs.set(slab.attrs);
    }
    const deckHeight: DeckHeightSampler = (x, z, layer, ground) => {
      let best = Infinity, height: number | undefined;
      for (const s of barrierDecks.get(layer) ?? []) {
        const px = x - s.a[0], pz = z - s.a[1];
        const t = Math.max(0, Math.min(1, (px * s.dx + pz * s.dz) / s.lengthSq));
        const distSq = (px - t * s.dx) ** 2 + (pz - t * s.dz) ** 2;
        const reach = s.halfA + (s.halfB - s.halfA) * t + BARRIER_DECK_MARGIN_M;
        if (distSq <= reach * reach && distSq < best) {
          best = distSq;
          height = s.yA + (s.yB - s.yA) * t + (s.level ? 0 : ground);
        }
      }
      return height;
    };
    return { ...mesh, ...(barrierDecks.size && { deckHeight }), beacons: cableStayed?.beacons };
  };

  const railGroundHidden: LeftOut = (si, _lifts, f) => {
    const base = tin!.groundCover?.[f] ?? si;
    const kind = base >= 0 ? cover!.shapes[base].kind : undefined;
    return isSeaFace(tin!, f) || !!tin!.standingWater?.[f] || isWaterCover(kind) || (kind !== undefined && roadSurface(kind));
  };
  /**
   * With the cover: the TIN's own faces of the carriageways and ballast (to `roads`, their
   * paint or track in the vertex attributes of the shape's segment under the face's centre) and of
   * the water (to `water`), on its vertices at their heights (water and below at 0 m), lifted by nothing
   */
  const buildCoverFaces = (): void => {
    if (!cover || !tin?.cover) return;
    const of = tin.cover, styles = opts.areaStyles ?? DEFAULT_AREA_STYLES;
    // on the terrain mesh's own vertices, bit for bit (latticeToWorld): no pinhole along a road's or the water's edge
    const world = latticeToWorld(tile, tin.grid);
    const at: (Vtx | undefined)[] = new Array(tin.vx.length);
    const vertex = (k: number): Vtx => {
      let p = at[k];
      if (!p) {
        const [x, z] = world(tin.vx[k], tin.vy[k]);
        p = at[k] = { x, z, y: Math.max(0, tin.vh[k]) };
      }
      return p;
    };
    const rampOf = new Map<number, number>();
    tin.tris.forEach((t, f) => {
      const si = of[f];
      if (si < 0) return;
      const shape = cover.shapes[si];
      const base = tin.groundCover?.[f] ?? si;
      const onRailGround = isRailGround(shape);
      const x = (tin.vx[t.a] + tin.vx[t.b] + tin.vx[t.c]) / 3, y = (tin.vy[t.a] + tin.vy[t.b] + tin.vy[t.c]) / 3;
      // Match the terrain's sea verdict where a channel cap extends past its mouth.
      if (base !== si && base >= 0 && isWaterCover(cover.shapes[base].kind)) {
        const under = cover.shapes[base];
        const ramp = under.kind === 'water' && isSeaFace(tin, f) ? RAMP.SEA
          : under.flowAt?.(x, y) ?? coverRamp(under, styles, undefined);
        emitTri(vertex(t.a), vertex(t.b), vertex(t.c), ramp, water);
      }
      const out = isWaterCover(shape.kind) ? water : !onRailGround && FACE_KINDS.has(shape.kind) ? roads : undefined;
      if (!out) return;
      let ramp = rampOf.get(si);
      // these kinds take no imagery colour
      if (ramp === undefined) rampOf.set(si, ramp = coverRamp(shape, styles, undefined));
      const attr = shape.attr && shape.attr.segs[shape.attr.segAt(x, y)];
      const material = shape.kind === 'water' && isSeaFace(tin, f) ? RAMP.SEA
        : shape.flowAt?.(x, y) ?? pavingRamp(ramp, shape.pavingAt?.(x, y));
      emitTri(vertex(t.a), vertex(t.b), vertex(t.c), material, out, attr);
    });
  };

  buildCoverFaces();

  /**
   * With the cover: the junctions' traffic lights in this tile (ground-cover signals), each a post
   * on the ground facing its traffic, two or three dark lenses on its face; which are lit is the cycle's (traffic-signals.ts), drawn over them each frame from
   * the light's row in `signals`
   */
  const placeSignals = (): void => {
    if (!cover || !tin) return;
    const world = latticeToWorld(tile, tin.grid), g = tin.grid;
    for (const s of cover.signals) {
      // the neighbour tile's post
      if (s.at[0] < 0 || s.at[1] < 0 || s.at[0] >= g || s.at[1] >= g) continue;
      const [x, z] = world(s.at[0], s.at[1]);
      // the head faces along `facing`: the lattice's x east and y south, as x and z
      const [fx, fz] = world(s.at[0] + s.facing[0] * 1e-3, s.at[1] + s.facing[1] * 1e-3), yaw = Math.atan2(fz - z, fx - x);
      const ll = enuToLatLon(center, x, -z, 0), y0 = Math.max(sampleHeight(ll.lon, ll.lat), 0);
      pushInstance(lampPosts, x, y0, z, s.pedestrian ? WALK_SCALE : 1, LAMP_RAMP, INSTANCE.SIGNAL, yaw);
      signals.push(x, y0, z, yaw, s.cycle, s.start, s.green, Number(s.duty), Number(s.pedestrian));
      // the lenses unlit: squares on the face, a hair in front of it
      for (const lens of [LENS.RED, LENS.YELLOW, LENS.GREEN]) {
        if (s.pedestrian && lens === LENS.YELLOW) continue;
        const [a, b, c, d] = lensCorners(x, y0 + lensY(lens, s.pedestrian), z, yaw, LENS_OUT.DARK, s.pedestrian);
        // both windings: whatever the side drawn
        emitTri(a, b, c, LENS_RGB.DARK);
        emitTri(a, c, d, LENS_RGB.DARK);
        emitTri(a, c, b, LENS_RGB.DARK);
        emitTri(a, d, c, LENS_RGB.DARK);
      }
    }
  };
  placeSignals();
  /**
   * With the cover: the road signs in this tile (ground-cover signs), a row each in `signs`: its
   * foot on the ground, the way it faces, its kind. No faces here: only the signs near the camera
   * are drawn, from their rows (road-signs signFaces)
   */
  const placeSigns = (): void => {
    if (!cover || !tin) return;
    const world = latticeToWorld(tile, tin.grid), g = tin.grid;
    for (const s of cover.signs) {
      // the neighbour tile's post
      if (s.at[0] < 0 || s.at[1] < 0 || s.at[0] >= g || s.at[1] >= g) continue;
      const [x, z] = world(s.at[0], s.at[1]);
      const [fx, fz] = world(s.at[0] + s.facing[0] * 1e-3, s.at[1] + s.facing[1] * 1e-3), yaw = Math.atan2(fz - z, fx - x);
      const ll = enuToLatLon(center, x, -z, 0), y0 = Math.max(sampleHeight(ll.lon, ll.lat), 0);
      // The ground cover omits the lifted part of the road. Reject posts
      // intersecting the slab even where its underside is below ground.
      if (deckClearance.blocks([x, y0, z], [x, y0 + SIGN_SHAPE.HEIGHT, z], SIGN_SHAPE.POLE_HALF, -Infinity, {})) continue;
      signs.push(x, y0, z, yaw, SIGN_KINDS.indexOf(s.kind));
    }
  };

  /**
   * The cars of a road (traffic.ts): the whole way cut by the terrain faces under it, like its
   * ribbon, so every tile it crosses gives the same distances along it and the same lattice of cars.
   */
  const traffic = new TrafficBuilder();
  // A T or cross junction can be an interior vertex of either way. Split only at
  // shared traffic nodes, never at an incidental crossing of two terrain cuts.
  const trafficNodes = new Map<string, boolean>();
  if (tin && opts.detail === 'full') for (const line of opts.data.lines) {
    if (!trafficFlow(line.tags)) continue;
    for (const [lon, lat] of line.points) {
      const key = `${lon},${lat}`;
      trafficNodes.set(key, trafficNodes.has(key));
    }
  }
  const buildTraffic = (line: OsmLine): void => {
    if (!tin || opts.detail !== 'full') return;
    const flow = trafficFlow(line.tags);
    const look = flow && lineLook(line);
    if (!flow || !look || !look.road || look.iceRoad) return;
    const pts = line.points.map((ll) => ({ c: toLattice(ll), e: enu(ll[0], ll[1]), ll }))
      .filter((p, i, a) => i === 0 || p.c[0] !== a[i - 1].c[0] || p.c[1] !== a[i - 1].c[1]);
    if (pts.length < 2) return;
    const g = tin.grid;
    // with the cover a road is the terrain's own faces; without it a ribbon `bias` over them
    const bias = cover ? 0 : look.bias;
    const lifted = !!levels && levels.maxLift(line) >= LIFT_EPS_M, level = lifted && levelDeck(line);
    const sections: number[][] = [];
    let pieces: number[] = [];
    let d = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const p = pts[i].c, q = pts[i + 1].c;
      const len = Math.hypot(pts[i + 1].e[0] - pts[i].e[0], pts[i + 1].e[1] - pts[i].e[1]);
      const x0 = Math.min(p[0], q[0]), x1 = Math.max(p[0], q[0]), y0 = Math.min(p[1], q[1]), y1 = Math.max(p[1], q[1]);
      if (len > 1e-6 && x1 >= 0 && x0 <= g && y1 >= 0 && y0 <= g) {
        const d0 = d;
        /** the road's surface under the way's point t of this segment, on face f: the face, or the deck lifted over it */
        const at = (f: (typeof faces)[number], t: number): { x: number; y: number; z: number; d: number } => {
          const v = onFace(f, p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, bias);
          const dAt = d0 + t * len;
          const up = lifted ? levels!.liftAt(line, dAt) : 0;
          const lift = level ? up + groundAlong(line, dAt) - groundUnder(v) : up;
          const clearance = cover && lift >= JUNCTION_LIFT_M ? DECK_OVER_PATH_M : 0;
          return { x: v.x, y: v.y + lift + clearance, z: v.z, d: dAt };
        };
        const cuts: { t0: number; t1: number; f: (typeof faces)[number] }[] = [];
        for (const f of facesNear(x0 - 1e-6, y0 - 1e-6, x1 + 1e-6, y1 + 1e-6)) {
          const t = segmentInTriangle(p, q, f.c);
          if (t && (t[1] - t[0]) * len > 0.01) cuts.push({ t0: t[0], t1: t[1], f });
        }
        cuts.sort((a, b) => a.t0 - b.t0);
        for (const { t0, t1, f } of cuts) {
          // on a lifted way (a bridge, its approaches) the lift bends between the vertices: short pieces there
          const n = lifted ? Math.max(1, Math.ceil(((t1 - t0) * len) / LIFT_STEP_M)) : 1;
          let a = at(f, t0);
          for (let k = 1; k <= n; k++) {
            const b = at(f, t0 + ((t1 - t0) * k) / n);
            pieces.push(a.x, a.y, a.z, a.d, b.x, b.y, b.z, b.d);
            a = b;
          }
        }
      }
      d += len;
      const [lon, lat] = pts[i + 1].ll;
      if (pieces.length && (i + 2 === pts.length || trafficNodes.get(`${lon},${lat}`))) {
        sections.push(pieces);
        pieces = [];
      }
    }
    const oneway = isOnewayRoad(line.tags);
    const lanes = trafficLanes((look.marks & ROAD_MARK.LANES) || (oneway ? 1 : 2), oneway, line.tags.oneway === '-1', look.half * 2);
    const seed = waySeed(line.points[0][0], line.points[0][1]);
    const stops = cover?.stops.get(line);
    for (const section of sections) {
      const gates = stops?.filter(stop => stop.d >= section[3] && stop.d <= section[section.length - 1]);
      traffic.addWay(section, d, flow, lanes, seed, look.lit ? LIT_ROAD_GLOW : UNLIT_ROAD_GLOW, gates);
    }
  };

  for (const area of data.areas) buildArea(area);
  if (!tin) for (const line of data.lines) buildLine(line);
  if (tin) for (const area of opts.data.areas) if (area.tags.leisure === 'pitch') buildPitch(area);
  if (tin) for (const line of opts.data.lines) buildRibbon(line);
  if (tin && opts.detail === 'full') for (const line of opts.data.lines) paintAeroway(line);
  paintApronRoads();
  buildLooseShapes();
  flushLoose();
  for (const line of opts.data.lines) buildTraffic(line);
  for (const p of data.points) buildPoint(p);
  buildPortals();
  const { deckHeight, beacons, ...bridges } = buildBridges();
  placeSigns();
  if (tin) for (const line of data.lines) buildLine(line);
  const trackHeight: RailHeight = (line, [lon, lat], d) => {
    const lift = levels?.liftAt(line, d) ?? 0;
    const bias = cover ? (lift >= JUNCTION_LIFT_M ? DECK_OVER_PATH_M : 0) : tin && !line.tags.highway ? RAIL_BIAS : LINE_BIAS;
    return groundY(lon, lat, bias) + lift;
  };
  const railInfrastructure = opts.detail === 'full'
    ? buildRailInfrastructure(tile, opts.data.lines, opts.data.points, trackHeight, ([lon, lat]) => groundY(lon, lat, 0), deckClearance.blocks, roadUnderPost)
    : undefined;
  const railSites = opts.detail === 'full' ? buildRailSites(tile, opts.data, sampleHeight, trackHeight) : undefined;

  let buildings: PackedMesh | undefined;
  if (opts.buildings !== false && data.buildings.length) {
    // the roads a garage's doors face: road-net isCarriageway (that module imports this one)
    const roads = opts.data.lines.filter((l) => {
      const style = l.tags.highway ? classifyLine(l.tags) : undefined;
      return !!style && !style.path && !style.rail;
    }).map((l) => l.points);
    buildings = buildBuildingMesh({ tile, buildings: data.buildings, nearbyBuildings: opts.data.buildings, sampleHeight, points: data.points, roads, coveredRoads: opts.data.lines, ...hangarTargets(opts.data.areas, opts.data.lines) });
  }

  const finish = (out: Out, tail?: PackedMesh) => {
    const prefix = prefixes.get(out);
    const parts = prefix?.parts ?? [];
    if (out.ramps.length || !parts.length) parts.push(packMesh(out));
    if (tail) parts.push(tail);
    const mesh = joinMeshes(parts);
    let levels = prefix?.levels ?? new Float32Array(0);
    if (prefix && levels.length < mesh.ramps.length) {
      levels = new Float32Array(mesh.ramps.length);
      levels.set(prefix.levels);
    }
    let cropRows = prefix?.cropRows;
    if (cropRows && cropRows.length < mesh.ramps.length * CROP_ROWS_SIZE) {
      const padded = new Float32Array(mesh.ramps.length * CROP_ROWS_SIZE);
      padded.set(cropRows);
      cropRows = padded;
    }
    let vegetation = prefix?.vegetation;
    if (vegetation && vegetation.length < mesh.ramps.length) {
      const padded = new Uint32Array(mesh.ramps.length);
      padded.set(vegetation);
      vegetation = padded;
    }
    return { ...mesh, levels, cropRows, vegetation, vertexCount: mesh.ramps.length };
  };
  const ground = finish(main, buildings), ribbons = finish(roads), lakes = finish(water);
  // All 24 exact integer bits are occupied. Use the sign after packing junction and fork flags.
  if (opts.data.roadRules?.markingColor === 'yellow') {
    const attrs = ribbons.attrs!;
    for (let i = 0; i < attrs.length; i += WINDOW_ATTR_FLOATS) {
      if (attrs[i + 2] <= ROAD_EDGE) attrs[i + 4] = -attrs[i + 4];
    }
  }
  return {
    vertices: ground.vertices,
    ramps: ground.ramps,
    cropRows: ground.cropRows,
    vegetation: ground.vegetation,
    cropEdges: ground.cropRows && cover && tin && cropEdges(tile, tin.grid, cover),
    vertexCount: ground.vertexCount,
    railGround: new Float32Array(railGround.verts),
    roads: { vertices: ribbons.vertices, ramps: ribbons.ramps, vertexCount: ribbons.vertexCount },
    roadAttrs: ribbons.attrs!,
    water: { vertices: lakes.vertices, ramps: lakes.ramps, vertexCount: lakes.vertexCount },
    bridges: { ...bridges, vertexCount: bridges.ramps.length },
    bridgeBeacons: beacons ?? new Float32Array(0),
    deckHeight,
    railInfrastructure,
    railSites,
    roadLines: new Float32Array(roadLines),
    pitchLines: new Float32Array(pitchLines),
    lamps: new Float32Array(lamps.concat(illuminationLamps)),
    lampPosts: new Float32Array(lampPosts),
    signals: new Float32Array(signals),
    signs: new Float32Array(signs),
    depthLevels: ground.levels,
    roadDepthLevels: ribbons.levels,
    waterDepthLevels: lakes.levels,
    traffic: traffic.result(),
  };
}
