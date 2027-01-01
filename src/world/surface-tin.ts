/**
 * The surface of a tile built under its roads (roads first, then the land): the base belt TIN with
 * the roads' bed outlines and the edges of every ground cover (ground-cover.ts) as fixed edges and
 * the lattice nodes of the roads' pull bands as vertices, every vertex's height then replaced by the
 * pulled ground (road-pull.ts); each face then takes the cover under its centre. One function for
 * every builder of a tile's surface: the terrain mesh, the OSM drape and the collision ground.
 */
import { SHORE_REACH_M } from './shore-distance';
import { waterRows } from './water-rows';
import { fitGorges } from './gorges';
import { gradeWaterPad, riverHeight } from './standing-water';
import type { Pad } from './aerodrome';
import type { Pt } from './contours';
import { RUSSKY, russkyDeckFloor } from './cable-stayed-sites';
import { EARTH_R, gridLatLon, latLonToEnu, tileBounds, tileCenter, tileLattice, tileSizeMeters, type Tile } from './geodesy';
import { COVER_RANK, isRailGround, type CoverKind, type GroundCover } from './ground-cover';
import type { LonLat, OsmArea, OsmLine } from './osm-types';
import type { P2 } from './ribbon-shapes';
import { fetchRoadDem, gradeRaisedCrossings, roadWindow, solveRoadHeights } from './road-heights';
import { signedOutlineDistance } from './level-outline';
import { SHARED_DECK, SHARED_WALKWAY_GAP_M } from './bridge-mesher';
import { bridgeOutlineAtEnds } from './bridge-outlines';
import { buildRoadLevels, crossingFractions, FORK_GRADE_MAX, LIFT_GRADE, PATH_GRADE } from './road-levels';
import { buildRoadNet, hasCoveredBed, isUrbanPath, type NetWay, type RoadNet } from './road-net';
import { lowerTunnelApproaches } from './road-tunnels';
import { BANK_M, BED_MARGIN_M, BED_PLAN_TOL_M, DECK_CLEAR_M, bridgeCrossings, roadPullOf, snapBorder, type ChannelGrade, type RoadPull, type RoadSurface } from './road-pull';
import { buildTerrainTin, type SurfacePlan, type TerrainTin, type TinOptions } from './terrain-tin';
import { classifyLine, roadLayer, roadPriority, tieBreak } from './way-styles';

export type { RoadSurface } from './road-pull';

/**
 * the most vertices a tile's surface may have: over it the youngest covers' edges go first, a park
 * before a road, and a road's or a river's bed outline with it
 */
export const MAX_SURFACE_VERTS = 30000;
/**
 * the vertices the covers' lines make where they cross the isolines, the beds alone and each other,
 * per point of theirs: −3 to +2 % on the real tiles measured (Innsbruck 14/8710/5744, Fethiye
 * 14/9517/6397 and round it, Dalaman), up to 50 % on a random town's crossings off the nodes
 */
const CROSSINGS = 0.05;
/** a bed outline's point is put on a cover edge but within this of a point of it, metres (profileOnto) */
const PROFILE_GAP_M = 0.5;
/** over the budget, the next build takes this share of the room the last one's crossings leave (the rest cross more) */
const RETRY_ROOM = 0.97;
/** the base relief's fixed edges get a vertex this often where they run through a pull band, metres */
const BAND_EDGE_STEP_M = 12;
/** at most this many band points a tile (about the lattice nodes it had: 65²) */
const MAX_BAND_POINTS = 4500;
const WET_BAND_POINTS = 3000;
const BANK_RESERVE = 1000;
/** the zoom with the roads (chunks.ts DETAIL_Z) */
const ROADS_Z = 14;
/** the covers drawn along a way: dropped from the surface, the way's ribbon lies over it (SurfaceTin.loose) */
const RIBBON_KINDS: ReadonlySet<CoverKind> = new Set<CoverKind>(['runway', 'ballast', 'carriageway', 'shoulder', 'path']);
/** a water face with a corner under a road's cover, raised this much or more off the river's level, is the road's bank (the ground's), metres */
const BANK_STEP_M = 0.5;
/** a vertex this close to a road's cover is under it (its edge thinned by 2 cm, its vertices snapped by 3), metres */
const COVER_SNAP_M = 0.06;
/** the covers of a road: under them a river gives way (RoadPull.surface) */
const ROAD_COVERS: ReadonlySet<CoverKind> = new Set<CoverKind>(['carriageway', 'shoulder', 'path']);

export interface SurfaceOptions extends TinOptions {
  roads?: RoadSurface;
  /** the tile's ground covers: every edge of them a fixed edge while the vertices last, each face its cover */
  cover?: GroundCover;
  /** the vertex budget, MAX_SURFACE_VERTS unless given (tests: a tile over it without thousands of ways) */
  maxSurfaceVerts?: number;
  /** filled with how the surface was built (tests, measurements) */
  stats?: SurfaceStats;
}

/** how a surface was built */
export interface SurfaceStats {
  /** the triangulations of the surface: the first, and one more each time it came out over the budget */
  builds: number;
  /** the relief's vertices, the extra points, and the points of the picked units' lines */
  relief: number;
  points: number;
  lines: number;
  /** the units (a way's or an area's covers with its bed, a bed alone) and how many of them went in */
  units: number;
  picked: number;
}

export interface SurfaceTin extends TerrainTin {
  /** ways whose edges the vertex budget left out (roads, paths, railways, runways): their ribbons lie on the ground as ever */
  loose?: Set<OsmLine>;
  /**
   * With `cover`: per face, the index of its cover in `cover.shapes` (the senior shape under its
   * centre, a dropped ribbon passed over), or −1 (the bare ground)
   */
  cover?: Int32Array;
  /** The visible surface below the rail mask and sleepers, in the same order as cover. */
  groundCover?: Int32Array;
  /**
   * The areas and waters whose edges the vertex budget left out (indices into `cover.shapes`, the
   * senior first; a pitch's paint, a helipad's square and a river's water among them): a face is
   * one's only where it lies wholly in it, so the mesh draws the rest of each over the faces it
   * covers (osm-mesher), as it draws the ribbons of `loose`
   */
  looseShapes?: number[];
  /** with `looseShapes`: whether a face is on a road's bank (the ground's, whatever water lies over it) */
  bank?: (face: number) => boolean;
}

/**
 * What goes into the surface or out of it together: a way's or an area's covers (a pitch with its
 * paint; a way's outermost edge is its bed's), or a bed alone (no covers: roads only, or none here)
 */
interface Unit {
  /** its fixed lines (lattice, inside the tile) and their vertices (distinct points), once `settle` has run */
  lines: Pt[][];
  count: number;
  /** fills `lines` and `count` where its shapes' edges are yet to be cut by their seniors (coverUnits): the units picked only */
  settle?: () => void;
  /** its shapes (indices into cover.shapes) */
  shapes: number[];
  /** the way it is drawn along when it is left out: a ribbon kind's source or a bed's way */
  way?: OsmLine;
  /** its place: budgetRank, roadPriority, tieBreak of its senior shape (ground-cover.ts), then that shape's index */
  rank: number;
  prio: number;
  tie: number;
  first: number;
}

/**
 * A detailed (z14) tile's relief follows its lattice within this many metres, and its border line
 * too: its roads and rivers lie on the true relief (raw DEM), and a coarser one let them show
 * through it in trenches 10–16 m deep (14/9515/6394, where the belts left four vertices)
 */
export const Z14_RELIEF_TOL_M = 5;
/**
 * A detailed (z14) tile's isolines: every 25 m, simplified to a tenth of a cell (3 m), not moved
 * uphill (TinOptions.inscribed), and never simplified looser for the budget (thicker belts instead).
 * With the 150 m belts, simplified to a cell and more and moved uphill, an isoline lay 20 m under the
 * ground beside the relief's nodes at their own height: needles a metre wide and hundreds of metres
 * long down every slope (14/9514/6399, 14/9516/6398); and those nodes, 2000 on a hill tile, stood on
 * the lattice, its squares read in the faces. Now the isolines carry the relief: under 300 nodes there.
 */
export const Z14_BELT_STEP_M = 25;
export const Z14_EPS_CELLS = 0.1;
/** a z14 tile's isoline vertex budget (the surface's: MAX_SURFACE_VERTS) */
export const Z14_RELIEF_VERTS = 20000;
/** the relief options of a detailed (z14) tile */
export const Z14_RELIEF: Readonly<TinOptions> = {
  borderTol: Z14_RELIEF_TOL_M, reliefTol: Z14_RELIEF_TOL_M, step: Z14_BELT_STEP_M, eps: Z14_EPS_CELLS, epsMax: Z14_EPS_CELLS,
  inscribed: false, maxVerts: Z14_RELIEF_VERTS,
};

/** Share each solved profile with its own ribbon, including off-centre reaches
 * where the ribbon extends beyond the polygon on one bank. */
function gradeChannels(tile: Tile, grid: number, pads: readonly Pad[], pull: RoadPull) {
  const lattice = tileLattice(tile, grid);
  const channels = new Map<NetWay, Pad[]>();
  const gradedPads = pads.map(p => {
    if (!p.profile) return p;
    const ways = new Set<NetWay>();
    const graded = gradeWaterPad(p, pt => {
      const hit = pull.channelLevel(...lattice(pt));
      if (hit) ways.add(hit.way);
      return hit?.h;
    });
    for (const way of ways) {
      const list = channels.get(way) ?? [];
      list.push(graded);
      channels.set(way, list);
    }
    return graded;
  });
  const channel: ChannelGrade = (way, x, y) => {
    const pads = channels.get(way);
    if (!pads) return;
    const { lon, lat } = gridLatLon(tile, x, y, grid);
    for (const pad of pads) {
      const [e, n] = latLonToEnu(pad.origin, lat, lon, 0);
      const h = riverHeight(pad.profile!, e, n, way.half + 0.5);
      if (Number.isFinite(h)) return h;
    }
  };
  return { pads: gradedPads, channel };
}

export function buildSurfaceTin(tile: Tile, grid: number, heights: Float32Array, opts: SurfaceOptions = {}): SurfaceTin {
  const { roads, cover, maxSurfaceVerts = MAX_SURFACE_VERTS, stats, ...given } = opts;
  // the options given override the z14 relief's, but those left undefined (a mesher passing on its own)
  const set = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) as TinOptions;
  const tinOpts: TinOptions = tile.z === ROADS_Z ? { ...Z14_RELIEF, shelfReachM: SHORE_REACH_M, ...set } : given;
  if (cover?.mappedLand) tinOpts.mappedLand = true;
  const gorge = roads?.gorge?.(grid, heights);
  const pull = roads && roads.net.ways.length ? roadPullOf(tile, grid, roads, !!cover) : undefined;
  const finish = (surface: SurfaceTin) => tile.z === ROADS_Z && (cover || opts.coast?.length || opts.pads?.some(p => p.water))
    ? waterRows(surface, cover, tileSizeMeters(tile) / grid, maxSurfaceVerts) : surface;
  if (!pull && !cover) return finish(buildTerrainTin(tile, grid, heights, tinOpts));
  const graded = pull && tinOpts.pads?.some(p => p.profile) ? gradeChannels(tile, grid, tinOpts.pads, pull) : undefined;
  if (graded) tinOpts.pads = graded.pads;
  // where the covers' edges cross the tile border, whether kept or not: the neighbour has them too
  const coverBorder: Pt[] = [];
  if (tile.z === ROADS_Z && cover) {
    // Both tiles need an interior sample where a channel crosses their
    // shared edge. Otherwise the two bank vertices paint a line across it.
    const project = tileLattice(tile, grid);
    for (const s of cover.shapes) {
      if (s.kind === 'water' && 'points' in s.source) clipToTile(s.source.points.map(project), grid, coverBorder);
    }
  }
  const units = cover
    ? coverUnits(cover, grid, coverBorder, pull, grid / tileSizeMeters(tile))
    : bedUnits(pull!.beds, pull!.banks, pull!.ways, grid, coverBorder);
  /**
   * whether a road's cover (carriageway, shoulder, path) holds lattice point (x, y), or within
   * COVER_SNAP_M of it: a vertex of its edge, thinned and snapped, may lie a hair outside it
   */
  const snap = (COVER_SNAP_M * grid) / tileSizeMeters(tile);
  const roadAt = cover ? (x: number, y: number): boolean => [[0, 0], [snap, 0], [-snap, 0], [0, snap], [0, -snap]].some(([dx, dy]) => {
    const si = cover.locate(x + dx, y + dy);
    return si >= 0 && ROAD_COVERS.has(cover.shapes[si].kind);
  }) : undefined;
  const raisedBanks: number[] = [];
  let picked = 0;
  const tin = buildTerrainTin(tile, grid, heights, {
    ...tinOpts,
    // planned on the relief once it is built (one relief build, however many surface builds)
    surface: (relief): SurfacePlan => {
      // Trade discretionary sampling along road slopes for the shelf and bank
      // ridges before dropping any more road or water outlines.
      const wet = tile.z === ROADS_Z && cover?.shapes.some(s => s.kind === 'water');
      const points: Pt[] = [...relief.shelf];
      if (pull) {
        // the fall from a road to the relief: points on rows along the roads in their bands (not the
        // lattice: that made the bands square), and on the border the lattice nodes the roads pull
        // (the neighbour has the same) and where the outlines and rows cross it
        points.push(...pull.bandPoints(wet ? WET_BAND_POINTS : MAX_BAND_POINTS), ...pull.landingPoints, ...pull.portalPoints);
        for (let k = 0; k <= grid; k++) {
          for (const [i, j] of [[k, 0], [k, grid], [0, k], [grid, k]]) if (pull.weight(i, j) > 0) points.push({ x: i, y: j });
        }
        points.push(...pull.borderPoints);
        // and along the relief's fixed edges (isolines, coast) through the bands: an edge there is
        // straight between vertices far apart while the pulled ground under it is not
        const step = BAND_EDGE_STEP_M / (tileSizeMeters(tile) / grid);
        for (const [u, v] of relief.constraints) {
          const ax = relief.vx[u], ay = relief.vy[u], bx = relief.vx[v], by = relief.vy[v];
          if ((ax === bx && (ax === 0 || ax === grid)) || (ay === by && (ay === 0 || ay === grid))) continue; // the border: shared points only
          const n = Math.floor(Math.hypot(bx - ax, by - ay) / step);
          for (let k = 1; k < n; k++) {
            const x = ax + ((bx - ax) * k) / n, y = ay + ((by - ay) * k) / n;
            if (pull.weight(x, y) > 0) points.push({ x, y });
          }
        }
      }
      if (gorge) points.push(...gorge.points);
      points.push(...coverBorder);
      // the outlines while the vertices last: their distinct points and CROSSINGS more for where
      // they cross the isolines, the beds and each other (one build, mostly); over the budget, again
      // with as many more as that build made
      const base = relief.vx.length + points.length;
      let room = (maxSurfaceVerts - base) / (1 + CROSSINGS);
      let attempt = 0, used = 0;
      const pick = () => {
        picked = 0;
        used = 0;
        for (; picked < units.length; picked++) {
          const u = units[picked];
          u.settle?.();
          if (used + u.count > room) break;
          used += u.count;
        }
        // Only reserve extra bank rows when the outlines already overflow.
        // A tile whose entire cover fits should keep all of it.
        if (wet && picked < units.length) {
          const reserve = BANK_RESERVE * Math.min(1, maxSurfaceVerts / MAX_SURFACE_VERTS);
          while (picked > 0 && used > room - reserve) {
            const last = units[picked - 1];
            // Even the junctions can fill a dense tile. Keep room for the
            // channel centre row or the shore shader sees only bank vertices.
            const minor = pull?.banks.length && last.rank === COVER_RANK.carriageway && last.prio <= JUNCTION_BUDGET_PRIO;
            if (last.rank < PATH_BUDGET_RANK && !minor) break;
            used -= units[--picked].count;
          }
        }
        if (stats) Object.assign(stats, { builds: attempt + 1, relief: relief.vx.length, points: points.length, lines: used, units: units.length, picked });
        return units.slice(0, picked).flatMap((u) => u.lines);
      };
      return {
        extraPoints: points,
        reshape: (x, y, h, channelVertex) => {
          // The mapped polygon can extend under the pavement, even beyond the
          // centreline ribbon. Keep its profile everywhere except on the road.
          if (!pull || (channelVertex !== undefined && !roadAt?.(x, y))) return h;
          const base = gorge ? gorge.height(x, y, h, pull, roadAt, graded?.channel) : pull.surface(x, y, h, roadAt, graded?.channel);
          const grade = cover?.junctionGradeAt(x, y);
          const level = grade ? base + grade.weight * (pull.junctionHeight(x, y, grade.lines, base) - base) : base;
          if (channelVertex !== undefined && level > h + BANK_STEP_M) raisedBanks.push(channelVertex);
          return level;
        },
        next: (vertices) => {
          if (vertices === undefined) return pick();
          if (vertices <= maxSurfaceVerts || picked === 0 || ++attempt >= 6) return undefined;
          const made = used > 0 ? Math.max(1, (vertices - base) / used) : 1;
          room = Math.min(room - 16, ((maxSurfaceVerts - base) / made) * RETRY_ROOM);
          return pick();
        },
      };
    },
  });
  // the units the budget left out: a way drawn as a ribbon (a road, path, railway or runway, or a bed
  // without a shape) is drawn over the ground as before; an area or water still colours the faces
  // that lie in it, the rest of it drawn over the faces by the mesh (looseShapes)
  const loose = new Set<OsmLine>();
  for (const u of units.slice(picked)) if (u.way) loose.add(u.way);
  const out: SurfaceTin = loose.size ? { ...tin, loose } : tin;
  if (!cover) return finish(out);
  // each face the senior cover under its centre: all its edges are the faces' (but a dropped unit's),
  // so the centre tells. A dropped ribbon's shapes are passed over: its faces take the junior cover
  // under them (a park the road crosses), −1 only on the bare ground, and its ribbon lies over them.
  // A dropped area's or water's edge is no edge of the faces: one takes it only when its corners lie
  // in it too (a small pool under a big face goes, rather than painting the face), else the next under it
  const dropped = new Uint8Array(cover.shapes.length);
  for (const u of units.slice(picked)) for (const si of u.shapes) dropped[si] = RIBBON_KINDS.has(cover.shapes[si].kind) && !cover.shapes[si].junction ? 1 : 2;
  cover.shapes.forEach((s, si) => { if (isOverlay(s)) dropped[si] = 2; });
  let passed: number[] = [];
  const skip = (si: number) => dropped[si] === 1 || passed.includes(si);
  const holds = (si: number, x: number, y: number) => cover.locate(x, y, (sj) => sj !== si) === si;
  const faces = new Int32Array(tin.tris.length);
  const railGround = cover.shapes.map(isRailGround);
  const groundCover = railGround.some(Boolean) ? new Int32Array(tin.tris.length) : undefined;
  const skipRailGround = (si: number): boolean => railGround[si] || skip(si);
  /** per vertex: 0 not asked, 1 under a road's cover over a river's water, its ground the land's (RoadPull.surface) BANK_STEP_M or more off the water's, 2 not */
  const roadV = new Uint8Array(tin.vx.length);
  for (const v of raisedBanks) roadV[v] = 1;
  const underRoad = (v: number): boolean => {
    if (!roadV[v]) {
      const x = tin.vx[v], y = tin.vy[v];
      // on a river's water (its level, whatever the relief under it) and raised off it
      const water = pull?.surface(x, y, 0) ?? NaN;
      roadV[v] = water === pull?.surface(x, y, 1000) && Math.abs(tin.vh[v] - water) > BANK_STEP_M && roadAt!(x, y) ? 1 : 2;
    }
    return roadV[v] === 1;
  };
  const looseShapes: number[] = [];
  dropped.forEach((d, si) => { if (d === 2) looseShapes.push(si); });
  const centre = (t: { a: number; b: number; c: number }): [number, number] => [(tin.vx[t.a] + tin.vx[t.b] + tin.vx[t.c]) / 3, (tin.vy[t.a] + tin.vy[t.b] + tin.vy[t.c]) / 3];
  // a road's bank (between its cover's edge and the water row BANK_M beyond it, or from a corner
  // under a road's cover over a river, at the land's height, down to the water) is the ground's
  const onBank = (t: { a: number; b: number; c: number }, x: number, y: number): boolean => !!pull?.bank(x, y) || [t.a, t.b, t.c].some(underRoad);
  const findCover = (t: { a: number; b: number; c: number }, x: number, y: number, omit: (si: number) => boolean): number => {
    passed = [];
    let si = cover.locate(x, y, omit);
    while (si >= 0 && dropped[si] === 2 && ![t.a, t.b, t.c].every((v) => holds(si, tin.vx[v], tin.vy[v]))) {
      passed.push(si);
      si = cover.locate(x, y, omit);
    }
    return si >= 0 && cover.shapes[si].kind === 'water' && onBank(t, x, y) ? -1 : si;
  };
  tin.tris.forEach((t, f) => {
    const [x, y] = centre(t);
    const si = faces[f] = findCover(t, x, y, skip);
    // A dry bank must also lose the underlying polygon's water material.
    if (tin.standingWater?.[f] && (si < 0 ? onBank(t, x, y) : ROAD_COVERS.has(cover.shapes[si].kind))) tin.standingWater[f] = 0;
    if (groundCover) groundCover[f] = railGround[si] ? findCover(t, x, y, skipRailGround) : si;
  });
  if (!looseShapes.length) return finish({ ...out, cover: faces, groundCover });
  // a dropped water is drawn over the faces: not over a road's bank, whatever that face's cover (asked of the few faces it reaches)
  return finish({ ...out, cover: faces, groundCover, looseShapes, bank: (f) => onBank(tin.tris[f], ...centre(tin.tris[f])) });
}

/**
 * each road's or river's bed outline alone, the senior first (as road-pull lays them), a road's
 * bank with it (cut to the tile, where it crosses the border into `border`)
 */
function bedUnits(beds: ReadonlyArray<{ way: number; edges: Pt[][] }>, banks: ReadonlyArray<{ way: number; lines: Pt[][] }>, ways: ReadonlyArray<NetWay>, grid: number, border: Pt[]): Unit[] {
  const units = beds.map((b, i): Unit => ({ lines: [...b.edges], count: 0, shapes: [], way: ways[b.way].line, rank: 0, prio: 0, tie: 0, first: i }));
  const byWay = new Map(beds.map((b, i) => [b.way, units[i]]));
  for (const b of banks) {
    let u = byWay.get(b.way);
    if (!u) {
      u = { lines: [], count: 0, shapes: [], way: ways[b.way].line, rank: 0, prio: 0, tie: 0, first: units.length };
      byWay.set(b.way, u);
      units.push(u);
    }
    for (const line of b.lines) u.lines.push(...clipToTile(line.map((p): P2 => [p.x, p.y]), grid, border));
  }
  for (const u of units) u.count = u.lines.reduce((s, e) => s + e.length, 0);
  return units;
}

/**
 * The covers by source (a way's or an area's shapes together, a pitch with its paint), the senior
 * first; a bed of a way without a shape here on its own, ranked as its way's carriageway or water.
 * A way's covers have no bed outline: their outermost edge (the shoulder's, the carriageway's, the
 * water's) is its bed's edge, the pull giving every vertex its height (BED_MARGIN_M only kept a
 * ribbon's bias off the bed's fall); the bed outline's points move onto that edge (profileOnto), so
 * it bends with the road's height as the bed's did. A way the budget drops goes as before: its unit,
 * and so its edges, out; its ribbon lies over the pulled ground. Their edges cut to the tile; where they cross its border into `border`. A shape's edge inside a senior shape is left out
 * (it parts faces of that one cover): a senior whose unit comes no later, so it is in the surface
 * whenever this one is.
 */
function coverUnits(
  cover: GroundCover, grid: number, border: Pt[], pull: RoadPull | undefined, latticePerMetre: number,
): Unit[] {
  const { beds = [], banks = [], ways = [], bankPaths } = pull ?? {};
  const units: Unit[] = [];
  /** each covered way's bed outline: its points go onto the way's own edges when it is picked */
  const profiles = new Map<Unit, Pt[][]>();
  /** each covered way's bank (cut to the tile): its lines once it is picked */
  const shores = new Map<Unit, Pt[][]>();
  const bySource = new Map<object, Unit>();
  /** an area's transition belt is a unit of its own (after every area's: the first the budget drops) */
  const belts = new Map<object, object>();
  cover.shapes.forEach((s, si) => {
    let key: object = s.source;
    if (s.kind === 'belt') {
      if (!belts.has(s.source)) belts.set(s.source, {});
      key = belts.get(s.source)!;
    }
    // a junction's shoulders are no edges of the surface: drawn over its faces (overlay: looseShapes)
    if (isOverlay(s)) return;
    // a junction's surface is a unit of its own, after every road but the service roads and tracks:
    // over the budget it goes before them, drawn over the faces (looseShapes)
    if (s.junction) key = s.junction;
    let u = bySource.get(key);
    if (!u) {
      const road = s.kind === 'carriageway' || s.kind === 'shoulder';
      // a road's unit is a carriageway's, though only its shoulder reaches the tile (its carriageway trimmed to a junction past the border)
      u = { lines: [], count: 0, shapes: [], rank: budgetRank(s.kind === 'shoulder' ? 'carriageway' : s.kind), prio: s.junction ? JUNCTION_BUDGET_PRIO : s.prio, tie: road ? tieBreak((s.source as OsmLine).points[0]) : 0, first: si };
      // A dropped water outline lets the town drape cover the channel.
      if (banks.length && s.kind === 'water') {
        u.rank = COVER_RANK.carriageway;
        u.prio = WATER_BUDGET_PRIO;
      }
      bySource.set(key, u);
      units.push(u);
    }
    u.shapes.push(si);
    if (RIBBON_KINDS.has(s.kind) && !s.junction) u.way = s.source as OsmLine;
  });
  // Keep both sides of underpasses, and the paths supporting the bank and
  // footbridge landings. A loose path would drape down the slope into the water.
  for (const w of ways) {
    const underpass = w.line.underpassApproach || hasCoveredBed(w);
    if (!underpass && !bankPaths?.has(w.line)) continue;
    const unit = bySource.get(w.line);
    if (unit && (underpass || unit.rank === PATH_BUDGET_RANK)) {
      unit.rank = COVER_RANK.carriageway;
      unit.prio = underpass ? Number.MAX_SAFE_INTEGER : BANK_BUDGET_PRIO;
    }
  }
  units.sort(byPlace);
  /** each shape's unit's place */
  const place = new Int32Array(cover.shapes.length).fill(0x7fffffff);
  units.forEach((u, i) => { for (const si of u.shapes) place[si] = i; });
  /** each unit's edges inside the tile (every one's border points now), cut by the seniors when it is picked */
  const pending = units.map(() => [] as { si: number; piece: P2[] }[]);
  const railGround = cover.shapes.map(isRailGround);
  cover.shapes.forEach((s, si) => {
    if (isOverlay(s)) return;
    for (const line of s.outline) for (const piece of clipToTile(line, grid, border)) pending[place[si]].push({ si, piece: piece.map((p): P2 => [p.x, p.y]) });
  });
  units.forEach((u, i) => {
    u.settle = () => {
      u.settle = undefined;
      for (const { si, piece } of pending[i]) {
        // The base material's boundaries continue through the rail mask.
        for (const part of cover.outside(piece, si, (sj) => place[sj] <= place[si] && (railGround[si] || !railGround[sj]))) {
          u.lines.push(part.map(([x, y]) => ({ x, y })));
        }
      }
      const bed = profiles.get(u);
      if (bed) profileOnto(u.lines, bed, (BED_MARGIN_M + BED_PLAN_TOL_M + 0.1 + (u.way ? classifyLine(u.way.tags)?.shoulder ?? 0 : 0)) * latticePerMetre, PROFILE_GAP_M * latticePerMetre);
      // the bank where its bed meets the water, whole: a senior cover over it may be a bridge's,
      // which holds no ground at its height (road-pull), the bank's step under it
      for (const line of shores.get(u) ?? []) u.lines.push(line);
      u.count = distinctPoints(u.lines, grid);
    };
  });
  beds.forEach((b, i) => {
    const line = ways[b.way].line;
    // a way with covers: their edge is the bed's, its points the bed's
    const own = bySource.get(line);
    if (own) {
      profiles.set(own, [...(profiles.get(own) ?? []), ...b.edges]);
      // Keep the underpass boundaries even where an upper approach covers them in plan.
      if (hasCoveredBed(ways[b.way])) own.lines.push(...b.edges);
      return;
    }
    const road = !ways[b.way].water;
    const u: Unit = {
      lines: b.edges, count: 0, shapes: [], way: line, rank: budgetRank(road ? 'carriageway' : 'water'),
      prio: road ? roadPriority(line.tags, classifyLine(line.tags)?.width ?? 0) : 0, tie: road ? tieBreak(line.points[0]) : 0, first: cover.shapes.length + i,
    };
    bySource.set(line, u);
    units.push(u);
  });
  // a road's bank goes with its covers, or with its bed alone (a bank without either: on its own, as a bed)
  banks.forEach((b, i) => {
    const line = ways[b.way].line;
    const pieces = b.lines.flatMap((l) => clipToTile(l.map((p): P2 => [p.x, p.y]), grid, border));
    if (!pieces.length) return;
    let u = bySource.get(line);
    if (!u) {
      u = {
        lines: [], count: 0, shapes: [], way: line, rank: COVER_RANK.carriageway, prio: roadPriority(line.tags, classifyLine(line.tags)?.width ?? 0),
        tie: tieBreak(line.points[0]), first: cover.shapes.length + beds.length + i,
      };
      bySource.set(line, u);
      units.push(u);
    }
    if (u.settle) shores.set(u, [...(shores.get(u) ?? []), ...pieces]);
    else u.lines.push(...pieces);
  });
  // the vertices a unit brings: its lines' points, each once (a cut's ends are its sides' points)
  for (const u of units) if (!u.settle) u.count = distinctPoints(u.lines, grid);
  return units.sort(byPlace);
}

/**
 * Every point of a bed outline `bed` onto each of `lines` passing within `reach` of it (lattice), at
 * its nearest point there, unless that is within `gap` of a point of the line: the bed's points are
 * where its height along the road bends (road-pull simplifies it in height too), and so the sides
 * of the asphalt and of the shoulder bend with it on their side, across from each other (a way's
 * edges have only their plan's points: long faces across a straight road missed its rise between)
 */
function profileOnto(lines: Pt[][], bed: ReadonlyArray<ReadonlyArray<Pt>>, reach: number, gap: number): void {
  /** per line, the points to put in each segment: segment index, fraction, point */
  const adds = lines.map(() => [] as { k: number; t: number; p: Pt }[]);
  for (const l of bed) for (const q of l) {
    lines.forEach((line, li) => {
      let best = reach, at = -1, tt = 0;
      for (let k = 1; k < line.length; k++) {
        const a = line[k - 1], b = line[k], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
        if (l2 === 0) continue;
        const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2));
        const d = Math.hypot(q.x - a.x - dx * t, q.y - a.y - dy * t);
        if (d < best) { best = d; at = k; tt = t; }
      }
      if (at < 0) return;
      const a = line[at - 1], b = line[at], len = Math.hypot(b.x - a.x, b.y - a.y);
      if (tt * len <= gap || (1 - tt) * len <= gap) return;
      adds[li].push({ k: at, t: tt, p: { x: a.x + (b.x - a.x) * tt, y: a.y + (b.y - a.y) * tt } });
    });
  }
  lines.forEach((line, li) => {
    if (!adds[li].length) return;
    const by = adds[li].sort((p, q) => p.k - q.k || p.t - q.t);
    const out: Pt[] = [line[0]];
    let j = 0;
    for (let k = 1; k < line.length; k++) {
      for (let last = -Infinity; j < by.length && by[j].k === k; j++) {
        // two bed points onto one place: one
        if (by[j].t - last > 1e-9) out.push(by[j].p);
        last = by[j].t;
      }
      out.push(line[k]);
    }
    lines[li] = out;
  });
}

/** the distinct points of `lines` (to a rare collision of two in one key: an estimate) */
function distinctPoints(lines: ReadonlyArray<ReadonlyArray<Pt>>, grid: number): number {
  const seen = new Set<number>();
  // Border points are already reserved in the surface plan, even for dropped units.
  for (const l of lines) for (const p of l) {
    if (p.x > 0 && p.x < grid && p.y > 0 && p.y < grid) seen.add(p.x * 4099 + p.y);
  }
  return seen.size;
}

/**
 * A unit's rank in the budget: its cover's (COVER_RANK), but the water's before the paths'. A path
 * left out lies over the ground as a ribbon, as before; a water left out leaves the ground under it
 * the DEM's, its water drawn over that tilted, and a bridge's deck over a bank (14/9517/6398, where
 * every river and canal went). Where they overlap the path still lies over the water.
 */
/** a junction's shoulders: never in the surface, drawn over its faces (they would take the budget of whole roads) */
const isOverlay = (s: GroundCover['shapes'][number]): boolean => !!s.overlay;
/** a junction's surface's place in the budget among the carriageways: a priority above a service road's, below a living street's */
const JUNCTION_BUDGET_PRIO = 1.95;
// On tiles with road banks, keep water and its bank edges between living streets and junctions.
const WATER_BUDGET_PRIO = 2;
const BANK_BUDGET_PRIO = 1.99;
// Preserve track geometry in dense tiles even though the road surface covers the ballast.
const budgetRank = (k: CoverKind): number => (k === 'ballast' ? 2 : k === 'water' ? 4.5 : k === 'path' ? PATH_BUDGET_RANK : COVER_RANK[k]);
/** a path in the budget after the shoulders and the water, though it lies over a shoulder (COVER_RANK): a dense town's paths go before its rivers */
const PATH_BUDGET_RANK = 5;
/** the senior unit first: by rank (budgetRank), priority, tie and first shape (a bed alone after every shape) */
const byPlace = (a: Unit, b: Unit): number => a.rank - b.rank || b.prio - a.prio || a.tie - b.tie || a.first - b.first;

/**
 * The pieces of lattice polyline `line` inside the tile, each ending where it reaches the border,
 * exactly on it (snapped as the road beds are: the neighbour cuts its own the same); a stretch along
 * the border is no piece (the border is an edge already). Every point of it on the border into `border`.
 */
function clipToTile(line: ReadonlyArray<P2>, grid: number, border: Pt[]): Pt[][] {
  const pieces: Pt[][] = [];
  let cur: Pt[] = [];
  const flush = () => {
    if (cur.length >= 2) pieces.push(cur);
    cur = [];
  };
  const onBorder = (p: Pt) => p.x === 0 || p.x === grid || p.y === 0 || p.y === grid;
  for (let k = 1; k < line.length; k++) {
    const [ax, ay] = line[k - 1], [bx, by] = line[k];
    // wholly outside the tile
    if ((ax < 0 && bx < 0) || (ax > grid && bx > grid) || (ay < 0 && by < 0) || (ay > grid && by > grid)) {
      flush();
      continue;
    }
    const ts = [0, 1];
    for (const [pa, pb] of [[ax, bx], [ay, by]]) {
      if (pa === pb) continue;
      for (const edge of [0, grid]) {
        const t = (edge - pa) / (pb - pa);
        if (t > 0 && t < 1) ts.push(t);
      }
    }
    ts.sort((p, q) => p - q);
    for (let c = 1; c < ts.length; c++) {
      const p = snapBorder({ x: ax + (bx - ax) * ts[c - 1], y: ay + (by - ay) * ts[c - 1] }, grid);
      const q = snapBorder({ x: ax + (bx - ax) * ts[c], y: ay + (by - ay) * ts[c] }, grid);
      if (p.x === q.x && p.y === q.y) continue;
      const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      const inside = mx >= 0 && mx <= grid && my >= 0 && my <= grid;
      for (const r of [p, q]) if (inside && onBorder(r)) border.push(r);
      // outside, or along the border
      if (!inside || (p.x === q.x && (p.x === 0 || p.x === grid)) || (p.y === q.y && (p.y === 0 || p.y === grid))) {
        flush();
        continue;
      }
      if (!cur.length) cur.push(p);
      cur.push(q);
      // a piece ends on the border: its end is a shared border vertex, never a split of the border's edge
      if (onBorder(q)) flush();
    }
  }
  flush();
  return pieces;
}

/**
 * The roads of a z14 tile with their heights: the network, its raw DEM (on the pads round an
 * aerodrome), the heights by the window along it, and the lifts of bridges over what they cross.
 * Undefined below z14 or without roads. Throws what demHeights throws (RetryableError).
 */
export async function fetchRoadSurface(
  tile: Tile,
  data: { lines: OsmLine[]; areas: OsmArea[] },
  pads: ReadonlyArray<Pad>,
): Promise<RoadSurface | undefined> {
  if (tile.z !== ROADS_Z) return undefined;
  let net = buildRoadNet(data.lines);
  if (!net.ways.length) return undefined;
  let dem = await fetchRoadDem(net, pads);
  const gorge = fitGorges(tile, data.lines, net, dem);
  if (gorge?.shifted) {
    // Re-sample the corrected centreline on the already decoded DEM tiles.
    net = buildRoadNet(data.lines);
    dem = await fetchRoadDem(net, pads);
  }
  return roadSurfaceOf(tile, data, net, dem, gorge);
}

/**
 * The heights of a tile's network from its raw DEM: the window along it, water down in its channel
 * (WATER_DEPTH_M), and the lifts of bridges over what they cross between the two surfaces
 */
export function roadSurfaceOf(tile: Tile, data: { lines: OsmLine[]; areas: OsmArea[] }, net: RoadNet, dem: ArrayLike<number>,
  gorge?: ReturnType<typeof fitGorges>): RoadSurface {
  const h = solveRoadHeights(net, dem, roadWindow(tileCenter(tile).lat));
  if (gorge) dem = gorge.grade(net, dem, h);
  net.samples.forEach((s, i) => (h[i] -= net.ways[s.way].depth));
  // H along each way by metres from its start
  const wayOf = new Map<OsmLine, number>();
  net.ways.forEach((w, k) => wayOf.set(w.line, k));
  const heightAt = (line: OsmLine, d: number): number => {
    const k = wayOf.get(line);
    if (k === undefined) return NaN;
    const w = net.ways[k];
    let i = w.first;
    const last = w.first + w.count - 1;
    while (i < last && net.samples[i + 1].d < d) i++;
    if (i >= last) return h[last];
    const a = net.samples[i], b = net.samples[i + 1];
    const t = b.d > a.d ? Math.max(0, Math.min(1, (d - a.d) / (b.d - a.d))) : 0;
    return h[i] + (h[i + 1] - h[i]) * t;
  };
  // the plane of the network's metres (road-net.ts metresBetween)
  const c = tileCenter(tile);
  const ky = (EARTH_R * Math.PI) / 180, kx = ky * Math.cos((c.lat * Math.PI) / 180);
  const over = bridgeCrossings(net, data.lines);
  const levels = buildRoadLevels(data.lines, data.areas, ([lon, lat]) => [(lon - c.lon) * kx, -(lat - c.lat) * ky], {
    height: heightAt,
    waterSpan(line, from, to) {
      const k = wayOf.get(line);
      if (k !== undefined) over[k].push([from - BANK_M, to + BANK_M]);
    },
  });
  const lift = Float64Array.from(net.samples, (s) => levels.liftAt(net.ways[s.way].line, s.d));
  const z = Float64Array.from(net.samples, (_, i) => h[i] + lift[i]);
  for (const w of net.ways) {
    if (!w.bridge || w.tunnel || w.line.tags.name !== RUSSKY.name) continue;
    for (let i = w.first; i < w.first + w.count; i++) {
      const { lon, lat } = net.samples[i];
      const raise = Math.max(0, russkyDeckFloor(lon, lat) - z[i]);
      z[i] += raise;
      lift[i] += raise;
    }
  }
  const b = tileBounds(tile);
  const deckGroups = straightBridges(net, z, lift, (lon, lat) => lon >= b.west && lon < b.east && lat > b.south && lat <= b.north, data.areas);
  const tunnels = lowerTunnelApproaches(net, z, dem);
  const gradedPaths = gradeRaisedCrossings(net, z, lift);
  return { net, z, dem, ...(gorge && { gorge: gorge.surface }), over, lift, deckGroups, gradedPaths, ...(tunnels ? { tunnels } : {}) };
}

/**
 * Every bridge's deck straight from end to end (a bridge mapped as several ways: from the first's
 * start to the last's end): its upper hull, with the approaches graded to meet any raised ends.
 * Its height followed the relief under it, a
 * river's banks smoothed into its water: Westminster Bridge sagged 3 m from the west bank to its
 * middle, under the Thames as drawn. Bridges side by side (BRIDGE_SIDE_M) are one deck, the hull
 * of all their heights along the longest of them: Waterloo Bridge's pavements stood 5 m over its
 * carriageways, each straightened on its own. Where one crosses the tile's edge (`inTile`) it is
 * straight up to a band round the crossing whose heights the neighbour tile finds alike
 * (BRIDGE_REACH_M): the two tiles' decks meet there. `lift` takes what the deck rises by.
 */
/** a bridge's deck sagging less than this under the straight line between what holds it highest is left as it is, m */
export const BRIDGE_SAG_M = 0.5;
/**
 * bridges of one kind side by side, most of one within this of the other, are one deck
 * with one profile (a bridge's carriageways, cycleways and pavements, each mapped as its own way:
 * Waterloo Bridge), m
 */
export const BRIDGE_SIDE_M = 10;
/** A mapped deck can enclose both carriageways even across a wide median. */
const MAPPED_DECK_SIDE_M = 30;
/**
 * where a bridge crosses its tile's edge its height is the upper hull of its heights within this
 * along it: what the neighbour tile sees of it too (OSM reaches ROAD_WINDOW_M and more past a
 * tile's edge), so the two decks meet there, m
 */
export const BRIDGE_REACH_M = 80;
export function straightBridges(net: RoadNet, z: Float64Array, lift: Float64Array, inTile?: (lon: number, lat: number) => boolean, areas: readonly OsmArea[] = []): Map<OsmLine, OsmLine> {
  const deckGroups = new Map<OsmLine, OsmLine>();
  const outlineAtEnds = bridgeOutlineAtEnds(areas);
  const outlines = areas.filter(({ tags }) => tags.man_made === 'bridge' && tags.name);
  const mappedNames = new Set(outlines.map(({ tags }) => tags.name));
  const key = (p: LonLat) => `${p[0]},${p[1]}`;
  const kind = ({ line: { tags } }: NetWay) => tags.highway ? 'road' : tags.railway === 'tram' ? 'tram' : 'rail';
  const layer = ({ line: { tags } }: NetWay) => roadLayer(tags);
  const deck = (w: RoadNet['ways'][number]) => w.bridge && !w.approach && !w.tunnel && !w.water && w.count >= 2 && w.line.tags.highway !== 'steps';
  const ends = new Map<string, number[]>();
  net.ways.forEach((w, k) => {
    if (!deck(w)) return;
    for (const p of [w.line.points[0], w.line.points[w.line.points.length - 1]]) {
      const list = ends.get(key(p));
      if (list) list.push(k);
      else ends.set(key(p), [k]);
    }
  });
  /** Follow the named carriageway through a junction with a slip road. */
  const onFrom = (k: number, at: LonLat): number | undefined => {
    const here = ends.get(key(at)) ?? [];
    const w = net.ways[k], tags = w.line.tags;
    if (here.length > 2 && (!mappedNames.has(tags.name) || !tags.highway || tags.highway.endsWith('_link'))) return undefined;
    const others = here.filter((o) => o !== k && kind(net.ways[o]) === kind(w)
      && (here.length === 2 || (net.ways[o].line.tags.name === tags.name && net.ways[o].line.tags.highway === tags.highway)));
    return others.length === 1 ? others[0] : undefined;
  };
  if (!net.samples.length) return deckGroups;
  // metres in a plane round the first sample
  const lat0 = net.samples[0].lat, lon0 = net.samples[0].lon;
  const ky = (EARTH_R * Math.PI) / 180, kx = ky * Math.cos((lat0 * Math.PI) / 180);
  const xy = (i: number): [number, number] => [(net.samples[i].lon - lon0) * kx, (net.samples[i].lat - lat0) * ky];
  /** a bridge mapped as ways end to end: its samples in order along it (a joint's once), its ways */
  interface Chain { ways: number[]; idx: number[]; kind: string; layer: number; path: boolean; half: number; pts: [number, number][]; cum: number[]; box: [number, number, number, number]; outline?: OsmArea; attached?: OsmArea }
  const chains: Chain[] = [];
  const done = new Set<number>();
  net.ways.forEach((w0, k0) => {
    if (!deck(w0) || done.has(k0)) return;
    // back to the first way of the bridge, then along it to the last
    let start = k0, from = w0.line.points[0];
    const seen = new Set([k0]);
    for (;;) {
      const o = onFrom(start, from);
      if (o === undefined || seen.has(o)) break;
      seen.add(o);
      const pts = net.ways[o].line.points;
      from = key(pts[0]) === key(from) ? pts[pts.length - 1] : pts[0];
      start = o;
    }
    const idx: number[] = [], ways: number[] = [];
    let cur: number | undefined = start, node = from;
    while (cur !== undefined && !done.has(cur)) {
      done.add(cur);
      ways.push(cur);
      const w = net.ways[cur], rev = key(w.line.points[0]) !== key(node);
      for (let n = 0; n < w.count; n++) {
        if (idx.length && n === 0) continue; // the joint: the way before has it
        idx.push(rev ? w.first + w.count - 1 - n : w.first + n);
      }
      node = rev ? w.line.points[0] : w.line.points[w.line.points.length - 1];
      cur = onFrom(cur, node);
    }
    const attached = outlineAtEnds(from, node);
    const pts = idx.map(xy), cum = [0];
    for (let n = 1; n < pts.length; n++) cum.push(cum[n - 1] + Math.hypot(pts[n][0] - pts[n - 1][0], pts[n][1] - pts[n - 1][1]));
    const box: Chain['box'] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of pts) box.splice(0, 4, Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y));
    const half = Math.max(...ways.map((k) => net.ways[k].half));
    const path = isUrbanPath(w0.line.tags);
    const outline = kind(w0) === 'road' && !path ? outlines.find(({ tags, rings }) => tags.name === w0.line.tags.name
      && (tags.layer === undefined || roadLayer(tags) === layer(w0))
      && idx.some((i) => signedOutlineDistance(rings, net.samples[i].lon, net.samples[i].lat) <= 0)) : undefined;
    chains.push({ ways, idx, kind: kind(w0), layer: layer(w0), path, half, pts, cum, box, outline, attached });
  });
  /** where point p lies along chain c: metres along it (past its ends along its end stretches) and off it */
  const project = (c: Chain, p: [number, number]) => {
    let best = { s: 0, e: Infinity, segment: 0, t: 0 };
    const last = c.pts.length - 2;
    for (let n = 0; n <= last; n++) {
      const a = c.pts[n], b = c.pts[n + 1], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      if (l2 < 1e-12) continue;
      let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2;
      t = Math.min(n === last ? Infinity : 1, Math.max(n === 0 ? -Infinity : 0, t));
      const e = Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
      if (e < best.e) best = { s: c.cum[n] + t * Math.sqrt(l2), e, segment: n, t: Math.max(0, Math.min(1, t)) };
    }
    return best;
  };
  // the chains of one bridge side by side (its carriageways, cycleways and pavements, each mapped as
  // ways of its own; a carriageway's forks): one deck, one profile
  const parent = chains.map((_, n) => n);
  const root = (n: number): number => (parent[n] === n ? n : (parent[n] = root(parent[n])));
  /** whether most of chain b lies beside chain a */
  const beside = (a: Chain, b: Chain, reach: number, sameOutline: boolean): boolean => {
    let near = 0, close = sameOutline;
    for (const [i, p] of b.pts.entries()) {
      const { s, e, segment: j, t } = project(a, p);
      if (e <= reach && s >= -BRIDGE_SIDE_M && s <= a.cum[a.cum.length - 1] + BRIDGE_SIDE_M) {
        near++;
        // The layer orders crossings. Parallel decks can share a profile
        // when their actual elevations agree somewhere along the overlap.
        if (!close) {
          const h = z[a.idx[j]] + t * (z[a.idx[j + 1]] - z[a.idx[j]]);
          close = Math.abs(h - z[b.idx[i]]) <= SHARED_DECK.RISE_M;
        }
      }
    }
    return close && near >= b.pts.length / 2;
  };
  const crosses = (a: Chain, b: Chain): boolean => {
    for (let i = 1; i < a.pts.length; i++) {
      for (let j = 1; j < b.pts.length; j++) {
        const hit = crossingFractions(a.pts[i - 1], a.pts[i], b.pts[j - 1], b.pts[j]);
        if (hit && i - 1 + hit[0] > 0 && i - 1 + hit[0] < a.pts.length - 1 &&
          j - 1 + hit[1] > 0 && j - 1 + hit[1] < b.pts.length - 1) return true;
      }
    }
    return false;
  };
  for (let m = 0; m < chains.length; m++) {
    for (let n = m + 1; n < chains.length; n++) {
      const a = chains[m], b = chains[n];
      const sameAttachedOutline = a.attached !== undefined && a.attached === b.attached;
      if (root(m) === root(n)) continue;
      const tramOnRoad = (a.kind === 'tram' && b.kind === 'road' && !b.path)
        || (b.kind === 'tram' && a.kind === 'road' && !a.path);
      if (a.kind !== b.kind && !tramOnRoad) continue;
      const mixed = a.path !== b.path || tramOnRoad;
      const sameOutline = sameAttachedOutline || (a.outline !== undefined && a.outline === b.outline);
      const reach = sameOutline ? MAPPED_DECK_SIDE_M : mixed ? Math.max(BRIDGE_SIDE_M, a.half + b.half + SHARED_WALKWAY_GAP_M) : BRIDGE_SIDE_M;
      if (a.box[0] > b.box[2] + reach || b.box[0] > a.box[2] + reach || a.box[1] > b.box[3] + reach || b.box[1] > a.box[3] + reach) continue;
      const [ax, ay] = a.pts[0], [bx, by] = b.pts[0], [ae, an] = a.pts.at(-1)!, [be, bn] = b.pts.at(-1)!;
      const parallel = Math.abs((ae - ax) * (be - bx) + (an - ay) * (bn - by));
      if (parallel < Math.cos(Math.PI / 6) * Math.hypot(ae - ax, an - ay) * Math.hypot(be - bx, bn - by)) continue;
      const [from, to] = [project(a, b.pts[0]).s, project(a, b.pts.at(-1)!).s].sort((x, y) => x - y);
      const overlap = Math.min(a.cum.at(-1)!, to) - Math.max(0, from);
      if (overlap < 0.5 * Math.min(a.cum.at(-1)!, b.cum.at(-1)!)) continue;
      if (!beside(a, b, reach, sameOutline) && !beside(b, a, reach, sameOutline)) continue;
      // A shallow crossing can look parallel over most of its length.
      if (!sameAttachedOutline && a.layer !== b.layer && crosses(a, b)) continue;
      parent[root(n)] = root(m);
    }
  }
  const groups = new Map<number, Chain[]>();
  chains.forEach((c, n) => {
    const g = groups.get(root(n));
    if (g) g.push(c);
    else groups.set(root(n), [c]);
  });
  const sharedWalks = new Set<OsmLine>();
  const rampDecks = new Set<number>();
  for (const group of groups.values()) {
    // Use the carriageway as the reference for a shared sidewalk or street tram.
    const longest = group.reduce((a, b) => b.cum.at(-1)! > a.cum.at(-1)! ? b : a);
    const road = group.filter((c) => c.kind === 'road' && !c.path).sort((a, b) => b.cum.at(-1)! - a.cum.at(-1)!)[0];
    const main = (longest.path || longest.kind === 'tram') && road && road.cum.at(-1)! >= 0.8 * longest.cum.at(-1)! ? road : longest;
    if (main.pts.length < 2) continue;
    if (group.length > 1) {
      const id = net.ways[(road ?? main).ways[0]].line;
      for (const c of group) for (const k of c.ways) {
        deckGroups.set(net.ways[k].line, id);
        if (road && c.path) sharedWalks.add(net.ways[k].line);
      }
    }
    const samples: number[] = [];
    for (const c of group) for (const k of c.ways) for (let i = net.ways[k].first; i < net.ways[k].first + net.ways[k].count; i++) samples.push(i);
    if (samples.length < 3) continue;
    const along = new Map<number, number>();
    for (const i of samples) along.set(i, project(main, xy(i)).s);
    // its heights in order along it
    const order = [...samples].sort((a, b) => along.get(a)! - along.get(b)!);
    const sd = order.map((i) => along.get(i)!), sz = order.map((i) => z[i]);
    /** the upper hull of points (d, h) in order of d, evaluated along d */
    const hullOf = (pd: number[], ph: number[]): ((d: number) => number) => {
      const hd: number[] = [], hh: number[] = [];
      for (let n = 0; n < pd.length; n++) {
        const d = pd[n];
        let hz = ph[n];
        // at the place of the last: the higher of the two, the hull checked again under it
        if (hd.length && d - hd[hd.length - 1] < 1e-6) {
          hz = Math.max(hz, hh.pop()!);
          hd.pop();
        }
        while (hd.length >= 2 && (hh[hh.length - 1] - hh[hh.length - 2]) * (d - hd[hd.length - 2]) <= (hz - hh[hh.length - 2]) * (hd[hd.length - 1] - hd[hd.length - 2])) {
          hd.pop();
          hh.pop();
        }
        hd.push(d);
        hh.push(hz);
      }
      return (d) => {
        if (hd.length < 2) return hh[0] ?? -Infinity;
        let j = 0;
        while (j + 2 < hd.length && hd[j + 1] < d) j++;
        const t = hd[j + 1] > hd[j] ? Math.max(0, Math.min(1, (d - hd[j]) / (hd[j + 1] - hd[j]))) : 0;
        return hh[j] + (hh[j + 1] - hh[j]) * t;
      };
    };
    // where it crosses the tile's edge: the neighbour tile builds it too, from OSM reaching only so
    // far past that edge. There (a band round the crossings) its height is the upper hull of what
    // lies within BRIDGE_REACH_M, which both tiles see alike; between the bands and its ends the
    // upper hull of its heights there and the bands' ends
    const crossed: number[] = [];
    if (inTile) {
      for (const c of group) {
        for (const k of c.ways) {
          const w = net.ways[k];
          for (let i = w.first; i + 1 < w.first + w.count; i++) {
            const a = net.samples[i], b = net.samples[i + 1];
            if (inTile(a.lon, a.lat) !== inTile(b.lon, b.lat)) crossed.push((along.get(i)! + along.get(i + 1)!) / 2);
          }
        }
      }
    }
    crossed.sort((a, b) => a - b);
    const first = sd[0], last = sd[sd.length - 1];
    const bands: [number, number][] = [];
    for (const x of crossed) {
      const lo = Math.max(first, x - BRIDGE_SIDE_M), hi = Math.min(last, x + BRIDGE_SIDE_M), b = bands[bands.length - 1];
      if (b && lo <= b[1]) b[1] = Math.max(b[1], hi);
      else bands.push([lo, hi]);
    }
    /** the upper hull of the heights within BRIDGE_REACH_M of d, at d */
    const local = (d: number): number => {
      let best = -Infinity, lo = 0;
      while (lo < sd.length && sd[lo] < d - BRIDGE_REACH_M) lo++;
      for (let i = lo; i < sd.length && sd[i] <= d; i++) {
        if (d - sd[i] < 1e-6) best = Math.max(best, sz[i]);
        for (let j = i + 1; j < sd.length && sd[j] <= d + BRIDGE_REACH_M; j++) {
          if (sd[j] < d) continue;
          if (sd[j] - sd[i] < 1e-6) best = Math.max(best, sz[i], sz[j]);
          else best = Math.max(best, sz[i] + ((sz[j] - sz[i]) * (d - sd[i])) / (sd[j] - sd[i]));
        }
      }
      return best;
    };
    const bandOf = (d: number) => bands.findIndex(([lo, hi]) => d >= lo - 1e-6 && d <= hi + 1e-6);
    // the stretches between the bands and its ends, each its own hull from band to band
    const edges = [first, ...bands.flat(), last];
    const stretches: Array<{ lo: number; hi: number; at: (d: number) => number }> = [];
    for (let n = 0; n + 1 < edges.length; n += 2) {
      const lo = edges[n], hi = edges[n + 1];
      const pd: number[] = [], ph: number[] = [];
      if (n > 0) { pd.push(lo); ph.push(local(lo)); }
      for (let m = 0; m < sd.length; m++) if (sd[m] > lo + (n > 0 ? 1e-6 : -1e-6) && sd[m] < hi - (n + 2 < edges.length ? 1e-6 : -1e-6)) { pd.push(sd[m]); ph.push(sz[m]); }
      if (n + 2 < edges.length) { pd.push(hi); ph.push(local(hi)); }
      stretches.push({ lo, hi, at: hullOf(pd, ph) });
    }
    const target = (d: number): number => (bandOf(d) >= 0 ? local(d) : (stretches.find((st) => d >= st.lo - 1e-6 && d <= st.hi + 1e-6) ?? stretches[0]).at(d));
    // one that sags less than BRIDGE_SAG_M is straight enough as it is (where its cover meets its
    // deck stays put); one that crosses the tile's edge is always straightened, as the neighbour does
    if (group.length === 1 && !bands.length && !samples.some((i) => target(along.get(i)!) - z[i] > BRIDGE_SAG_M)) continue;
    // A parallel sidewalk can extend a few metres past the carriageway or
    // follow a diverging slip road. Do not fit a near-vertical last hull edge.
    const profile = sd.map(target);
    // A standalone footbridge can climb from the ground along the deck itself.
    // Forcing a road grade back from its crest would put the entire excess
    // rise into the last segment at the landing.
    if (main.path && group.length === 1 && (lift[order[0]] < DECK_CLEAR_M || lift[order.at(-1)!] < DECK_CLEAR_M)) {
      for (const k of main.ways) rampDecks.add(k);
    }
    if (road) {
      for (let i = 1; i < sd.length; i++) profile[i] = Math.max(profile[i], profile[i - 1] - LIFT_GRADE * (sd[i] - sd[i - 1]));
      for (let i = sd.length - 2; i >= 0; i--) profile[i] = Math.max(profile[i], profile[i + 1] - LIFT_GRADE * (sd[i + 1] - sd[i]));
    }
    order.forEach((i, n) => {
      const up = profile[n] - z[i];
      if (up > 0) {
        z[i] += up;
        lift[i] += up;
      }
    });
  }

  // A hull can raise an interior junction as well as an endpoint. Carry the
  // highest deck through the node and bound the absolute grade along every
  // branch, even when a short approach is split into several OSM ways.
  const queue: number[] = [];
  for (const w of net.ways) if (deck(w)) {
    for (let i = w.first; i < w.first + w.count; i++) {
      queue.push(i);
      if (!sharedWalks.has(w.line)) continue;
      for (const [j, distance] of net.next[i]) {
        const other = net.ways[net.samples[j].way];
        if (!distance && other.approach && other.line.tags.highway !== 'steps') sharedWalks.add(other.line);
      }
    }
  }
  const path = (w: NetWay) => w.approach || isUrbanPath(w.line.tags);
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q], s = net.samples[i], w = net.ways[s.way];
    for (const [j, distance] of net.next[i]) {
      const other = net.ways[net.samples[j].way];
      if (other.tunnel || other.water || kind(w) !== kind(other) || !!path(w) !== !!path(other)) continue;
      // An interior crossing can be grade-separated. Endpoints are connections.
      if (!distance && deck(w) && deck(other) && layer(w) !== layer(other) &&
        i > w.first && i < w.first + w.count - 1 && j > other.first && j < other.first + other.count - 1) continue;
      // Grounded footbridge ends and stairs retain their own steep ramps.
      const elevated = deck(other) && lift[j] >= DECK_CLEAR_M && lift[i] >= DECK_CLEAR_M;
      const grade = path(other) && !sharedWalks.has(other.line) && !elevated ? PATH_GRADE
        : rampDecks.has(net.samples[j].way) ? FORK_GRADE_MAX : LIFT_GRADE;
      const h = z[i] - grade * distance;
      if (!(h > z[j] + 1e-8)) continue;
      lift[j] += h - z[j];
      z[j] = h;
      queue.push(j);
    }
  }
  return deckGroups;
}
