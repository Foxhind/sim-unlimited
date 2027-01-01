import { groundVertexTransitions } from './ground-vertices';
import { GLOW_LEVEL_MASK, GLOW_SHIFT, isMaterial, MATERIAL_FLAG, PAYLOAD_MASK, RAMP, rampGlowLevel, rgbOf, snowy, withGlow, type RGB } from '../engine/palette';
import { SHADOW_TERRAIN_TOL_M, thinFaces } from './far-lod';
import { weld } from './weld';
import { CROP_ROWS_SIZE, writeCropRows, type CropRows } from './crop-rows';
import { cropEdges } from './crop-edges';
import { DEFAULT_AREA_STYLES, isLiveAreaRamp, type AreaStyles } from './area-styles';
import { coverRamp, isWaterCover, type CoverShape, type GroundCover } from './ground-cover';
import type { FaceColor } from './landsat';
import { encodeSlopeAspect, latticeSlopeAspect, sampleAspectLattice, terrainSlopes, type TerrainSlopes, type TileBorders } from './terrain-source';
import { isSeaFace, latticeLocator, type TerrainTin, type TinOptions } from './terrain-tin';
import { buildSurfaceTin, type RoadSurface, type SurfaceTin } from './surface-tin';
import type { Tri } from './contours';
import { gridLatLon, latLonToEnu, tileCenter, tileSizeMeters, type Tile } from './geodesy';
import { DETAIL_Z } from './chunks';
import { GRASS_GROUND, VEGETATION, type Vegetation } from '../engine/grass';
import { drapeEdges, surfaceEdges, sandy, type GroundEdgeSurface } from './ground-transitions';
import { pavingRamp } from './surface-materials';
import { isBridge, landZone, TOWN_ZONES, waterwayWidth } from './way-styles';
import { waterDistanceBaker } from './water-vertices';
import { ShoreSegments } from './shore-distance';

/** Keep newly formed edges short so interpolating the shader's curvature drop remains accurate. */
const SHADOW_TERRAIN_MAX_EDGE_M = 160;

export interface TerrainMeshData {
  vertices: Float32Array; // interleaved pos.xyz + normal.xyz
  /** face colour per vertex (palette.ts: RGB or a material ramp, glow and snow bits) */
  ramps: Uint32Array;
  vertexCount: number;
  /** per vertex: metres to the coarser neighbour's border line, and the edge bits it applies to (TerrainTin.coarse) */
  morph?: Float32Array;
  cropRows?: Float32Array;
  cropEdges?: Float32Array<ArrayBuffer>;
  groundEdges?: Uint32Array<ArrayBuffer>;
  /** Temporary bank and current segments. Only the baked attributes go into TerrainTileBuffers. */
  waterEdges?: Uint32Array<ArrayBuffer>;
  vegetation?: Uint32Array;
  /** Four signed normalized bytes per vertex: snow aspect and the smooth DEM normal in tile space. */
  slopeAspect?: Int8Array;
  /** First corner of each ground triangle that supports detailed vegetation. */
  grassCorners?: number[];
  /**
   * With `cover`, the vertices in the order: the ground and the covers other than the below, the
   * skirts, the roads and rails, the water. The first `nearCount` are the ground and the
   * skirts (what is drawn near), the first `farCount` also the roads and rails (far); the
   * water faces are never drawn. Without `cover`: both are `vertexCount`. (Optional: the OSM and
   * building meshes share this shape and have no such split.)
   */
  nearCount?: number;
  farCount?: number;
  /**
   * With `cover`, after all of the above: the far ring's faces, `lodCount` vertices from `lodFirst`
   * — the ground, the roads, rails and runways thinned (far-lod.ts), and the skirts again. Drawn
   * beyond the roads' radius in place of the first `farCount`.
   */
  lodFirst?: number;
  lodCount?: number;
  /** The shadow faces as references to corners of the full mesh. */
  shadowCorners?: Uint32Array;
}

export interface TerrainTileBuffers {
  vertices: ArrayBuffer;
  ramps: ArrayBuffer;
  /** The triangle list into the welded vertices; absent for an older, unwelded mesh. */
  index?: ArrayBuffer;
  morph?: ArrayBuffer;
  cropRows?: ArrayBuffer;
  cropEdges?: ArrayBuffer;
  transitions?: ArrayBuffer;
  dunes?: boolean;
  waterDistances?: ArrayBuffer;
  vegetation?: ArrayBuffer;
  /** Interleaved SNORM8 aspect and normal.xyz, as in TerrainMeshData. */
  slopeAspect?: ArrayBuffer;
  /** Index run after the visible terrain and before the optional shadow faces. */
  grassCount?: number;
  nearCount?: number;
  farCount?: number;
  lodFirst?: number;
  lodCount?: number;
  /** The shadow faces are the last run of the index. */
  shadowCount?: number;
}

export interface TerrainMeshOptions {
  tile: Tile;
  /** work lattice resolution: contours are traced on (grid+1)² nodes */
  grid: number;
  /** (grid+1)² elevations, row-major north→south */
  heights: Float32Array;
  /** (grid+1)² smooth DEM slope aspect values (`2 * n_y * n_z` in `[-1, 1]`), row-major north→south */
  aspect?: Float32Array;
  slopes?: TerrainSlopes;
  skirtDepth?: number;
  /** belt height in meters (default: beltStepForZoom) */
  step?: number;
  /** land face colour from imagery (lattice coords of the corners) instead of height/slope rules */
  faceColor?: FaceColor;
  /** colour boundaries as fixed TIN edges (see TinOptions.colourLines) */
  colourLines?: TinOptions['colourLines'];
  /** contour simplification tolerance in lattice cells (default 2) */
  epsCells?: number;
  /** full-resolution edge profiles (see TileBorders) */
  borders?: TileBorders;
  /** OSM coastline ways (see TinOptions.coast) */
  coast?: TinOptions['coast'];
  /** aerodrome pads (see TinOptions.pads) */
  pads?: TinOptions['pads'];
  /** the tile's roads with their heights: the surface is built under them (surface-tin.ts) */
  roads?: RoadSurface;
  /** the tile's ground covers: each face is coloured by its cover (coverRamp), the surface is built along them */
  cover?: GroundCover;
  /** the area filters (default DEFAULT_AREA_STYLES) */
  areaStyles?: AreaStyles;
  /** Leave area filters to the editor's shader. */
  liveAreaColours?: boolean;
  /** the night glow level of each face of the surface TIN (night-glow.ts glowLevels), taken into the face's colour */
  glow?: (tin: SurfaceTin) => Uint8Array;
  /**
   * the surface already built from these same inputs (the OSM worker's, buildSurfaceTin with the
   * heights, borders, coast, pads, roads and cover above and no step, eps or colour lines): read, not built again
   */
  surface?: SurfaceTin;
  /** Optional inspector output in surface triangle order, before sorting into draw ranges. */
  faceRamps?: Uint32Array;
}

function faceRamp(avgH: number, ny: number): number {
  if (avgH > 2200 && ny > 0.6) return RAMP.SNOW;
  if (ny < 0.75 || avgH > 2600) return RAMP.ROCK;
  if (avgH < 3) return RAMP.SAND;
  if (avgH > 250 && avgH < 1600) return RAMP.FOREST;
  return RAMP.GRASS;
}

// Filtered imagery replaces the material ID with RGB. Keep the OSM beach identity for edge shading.
function sandCover(shape: CoverShape): boolean {
  const { natural, surface } = shape.source.tags;
  return shape.kind === 'area' && (natural === 'beach' || natural === 'sand' || surface === 'sand');
}

// Independently simplified beach and coastline paths can leave a thin strip of
// unclassified land at sea level. Only fill triangles bounded by those two paths.
export function fillBeachGaps(tris: readonly Tri[], faces: GroundEdgeSurface[], x: number[], h: number[], z: number[]): void {
  if (!faces.some(f => f.sand && !f.water)) return;
  const sea = new Uint8Array(x.length), beach = new Int32Array(x.length).fill(-1);
  for (let i = 0; i < tris.length; i++) {
    const f = faces[i], { a, b, c } = tris[i];
    if ((f.ramp & (MATERIAL_FLAG | PAYLOAD_MASK)) === RAMP.SEA) sea[a] = sea[b] = sea[c] = 1;
    else if (f.sand && !f.water && sandy(f)) beach[a] = beach[b] = beach[c] = i;
  }
  for (let i = 0; i < tris.length; i++) {
    const f = faces[i];
    if (f.shape >= 0 || f.water) continue;
    const { a, b, c } = tris[i];
    if (!(sea[a] || sea[b] || sea[c]) || Math.max(h[a], h[b], h[c]) > 0.5) continue;
    if ((!sea[a] && beach[a] < 0) || (!sea[b] && beach[b] < 0) || (!sea[c] && beach[c] < 0)) continue;
    const source = Math.max(beach[a], beach[b], beach[c]);
    if (source < 0) continue;
    const dx = x[b] - x[a], dz = z[b] - z[a], ex = x[c] - x[a], ez = z[c] - z[a];
    // Twice the area divided by the length of the shore or beach edge is the gap width.
    const base = (sea[a] && sea[b]) || (beach[a] >= 0 && beach[b] >= 0) ? Math.hypot(dx, dz)
      : (sea[a] && sea[c]) || (beach[a] >= 0 && beach[c] >= 0) ? Math.hypot(ex, ez) : Math.hypot(dx - ex, dz - ez);
    if (Math.abs(dx * ez - dz * ex) > 5 * base) continue;
    f.ramp = faces[source].ramp;
    f.sand = true;
    f.plants = VEGETATION.none;
  }
}

function growsGrass(shape: CoverShape): boolean {
  const { kind, source: { tags } } = shape;
  if (kind === 'pitch' || kind === 'aeroArea') return tags.surface === 'grass';
  if (kind !== 'area' && kind !== 'belt' && kind !== 'zone') return false;
  if (tags.surface !== undefined) return tags.surface === 'grass';
  return tags.natural === 'grassland' || tags.natural === 'heath' || tags.natural === 'wetland' ||
    tags.landuse === 'meadow' || tags.landuse === 'grass' || tags.landuse === 'village_green' ||
    tags.landuse === 'recreation_ground' || tags.leisure === 'park' || tags.leisure === 'garden' ||
    tags.leisure === 'golf_course';
}

/** Undefined lets the underlying terrain determine the vegetation. */
export function vegetationCover(shape: CoverShape): Vegetation | undefined {
  if (growsGrass(shape)) return VEGETATION.grass;
  const { kind, source: { tags } } = shape;
  if (kind !== 'area' && kind !== 'belt' && kind !== 'zone') return VEGETATION.none;
  if (tags.surface !== undefined && tags.surface !== 'ground' && tags.surface !== 'grass') return VEGETATION.none;
  if (tags.landuse === 'farmland' || tags.landuse === 'allotments' || tags.landuse === 'vineyard') return VEGETATION.crop;
  if (tags.landuse === 'forest' || tags.landuse === 'orchard' || tags.natural === 'wood' || tags.natural === 'scrub') return VEGETATION.woodland;
  if (kind === 'belt') {
    const zone = landZone(tags);
    if (zone && TOWN_ZONES.has(zone)) return undefined;
  }
  return VEGETATION.none;
}

/** The same planting rules apply to a whole terrain face and a cover clipped to part of it. */
export function faceVegetation(cover: Vegetation | undefined, ny: number, groundRamp: number): Vegetation {
  const plants = cover ?? (greenGround(groundRamp) ? VEGETATION.grass : VEGETATION.none);
  return plants === VEGETATION.grass && ny < GRASS_GROUND.MIN_UP ? VEGETATION.none : plants;
}

function greenGround(ramp: number): boolean {
  if (isMaterial(ramp)) return (ramp & (MATERIAL_FLAG | PAYLOAD_MASK)) === RAMP.GRASS;
  const [r, g, b] = rgbOf(ramp);
  return g > r + GRASS_GROUND.GREEN_OVER_RED && g > b + GRASS_GROUND.GREEN_OVER_BLUE;
}

/**
 * Lattice coords → tile-centre world x/z of a point of the tile (bilinear inside the lattice cell).
 * The one projection of a TIN vertex for every mesh drawn on its faces: the terrain's own and the
 * OSM mesh's road and water faces stand on the same float32 positions, bit for bit (a vertex
 * projected on its own, gridLatLon → latLonToEnu, came out a float32 step off: pinholes along the
 * road edges)
 */
export function latticeToWorld(tile: Tile, grid: number): (gx: number, gy: number) => [number, number] {
  const center = tileCenter(tile);
  const side = grid + 1;
  const nx = new Float64Array(side * side);
  const nz = new Float64Array(side * side);
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const ll = gridLatLon(tile, i, j, grid);
      const [e, n] = latLonToEnu(center, ll.lat, ll.lon, 0);
      nx[j * side + i] = e;
      nz[j * side + i] = -n;
    }
  }
  return (gx, gy) => {
    // An unclipped pool outline may extend beyond the tile. Extrapolate the border cell.
    const i = Math.max(0, Math.min(grid - 1, Math.floor(gx)));
    const j = Math.max(0, Math.min(grid - 1, Math.floor(gy)));
    const tx = gx - i, ty = gy - j;
    const k00 = j * side + i, k10 = k00 + 1, k01 = k00 + side, k11 = k01 + 1;
    const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
    return [
      nx[k00] * w00 + nx[k10] * w10 + nx[k01] * w01 + nx[k11] * w11,
      nz[k00] * w00 + nz[k10] * w10 + nz[k01] * w01 + nz[k11] * w11,
    ];
  };
}

/** lattice coords → tile-centre world x/z of every TIN vertex (latticeToWorld) */
export function tinToWorld(tile: Tile, grid: number, vx: number[], vy: number[]) {
  const world = latticeToWorld(tile, grid);
  const wx: number[] = [];
  const wz: number[] = [];
  for (let k = 0; k < vx.length; k++) {
    const [x, z] = world(vx[k], vy[k]);
    wx.push(x);
    wz.push(z);
  }
  return { wx, wz, world };
}

/** upward unit normal of a TIN triangle */
function faceNormal(wx: number[], wy: number[], wz: number[], t: Tri): [number, number, number] {
  const e1x = wx[t.b] - wx[t.a], e1y = wy[t.b] - wy[t.a], e1z = wz[t.b] - wz[t.a];
  const e2x = wx[t.c] - wx[t.a], e2y = wy[t.c] - wy[t.a], e2z = wz[t.c] - wz[t.a];
  let ax = e1y * e2z - e1z * e2y;
  let ay = e1z * e2x - e1x * e2z;
  let az = e1x * e2y - e1y * e2x;
  const len = Math.hypot(ax, ay, az) || 1;
  ax /= len;
  ay /= len;
  az /= len;
  if (ay < 0) {
    ax = -ax;
    ay = -ay;
    az = -az;
  }
  return [ax, ay, az];
}

/** colour of a TIN face: sea, imagery colour, or height/slope rules; land (not water) takes snow */
export function terrainFaceRamp(tin: TerrainTin, ti: number, ny: number, faceColor?: FaceColor): number {
  const { vx, vy, vh } = tin;
  const t = tin.tris[ti];
  if (isSeaFace(tin, ti)) return RAMP.SEA;
  const ramp = faceColor
    ? faceColor(vx[t.a], vy[t.a], vx[t.b], vy[t.b], vx[t.c], vy[t.c])
    : faceRamp((vh[t.a] + vh[t.b] + vh[t.c]) / 3, ny);
  return ramp === RAMP.WATER ? ramp : snowy(ramp);
}

/**
 * Relief as simplified isoline belts: contours every `step` meters are traced
 * on the work lattice, simplified (Douglas–Peucker), joined with a simplified
 * tile border, and triangulated (Delaunay). Flat normals, one ramp per face.
 */
/**
 * A terrain mesh as it is cached and sent: its buffers, and the near and far vertex counts with a
 * cover (without one the whole mesh is drawn at any distance, as ever)
 */
export function terrainMeshBuffers(mesh: TerrainMeshData, covered: boolean,
  bake = mesh.waterEdges && waterDistanceBaker(mesh.waterEdges.buffer),
): TerrainTileBuffers & { index: ArrayBuffer } {
  // welded (weld.ts): the near and far counts, ranges of the triangle list, are the same of the index
  const vegetationStream = 2 + Number(!!mesh.morph) + Number(!!mesh.cropRows);
  const bands = groundVertexTransitions(mesh.groundEdges, mesh.vertices, mesh.ramps, false, mesh.vertexCount,
    covered ? mesh.nearCount : undefined, covered ? mesh.lodFirst : undefined);
  const w = weld(mesh.vertexCount, [
    { data: mesh.vertices, size: 6, normal: true },
    { data: mesh.ramps, size: 1 },
    ...(mesh.morph ? [{ data: mesh.morph, size: 2 }] : []),
    ...(mesh.cropRows ? [{ data: mesh.cropRows, size: CROP_ROWS_SIZE }] : []),
    ...(mesh.vegetation ? [{ data: mesh.vegetation, size: 1 }] : []),
    ...(bands ? [{ data: bands, size: 4 }] : []),
  ]);
  const grassCount = (mesh.grassCorners?.length ?? 0) * 3;
  const shadowCount = mesh.shadowCorners?.length ?? 0;
  let index = w.index;
  if (grassCount || shadowCount) {
    index = new Uint32Array(w.index.length + grassCount + shadowCount);
    index.set(w.index);
    let at = w.index.length;
    for (const corner of mesh.grassCorners ?? []) {
      index[at++] = w.index[corner];
      index[at++] = w.index[corner + 1];
      index[at++] = w.index[corner + 2];
    }
    for (const corner of mesh.shadowCorners ?? []) index[at++] = w.index[corner];
  }
  let slopeAspect: ArrayBuffer | undefined;
  if (mesh.slopeAspect) {
    const packed = new Uint32Array(w.unique);
    const source = new Uint32Array(mesh.slopeAspect.buffer, mesh.slopeAspect.byteOffset, mesh.vertexCount);
    for (let v = 0; v < mesh.vertexCount; v++) packed[w.index[v]] = source[v];
    slopeAspect = packed.buffer;
  }
  const buffers: TerrainTileBuffers & { index: ArrayBuffer } = {
    vertices: w.streams[0].buffer as ArrayBuffer,
    ramps: w.streams[1].buffer as ArrayBuffer,
    index: index.buffer as ArrayBuffer,
    morph: mesh.morph ? (w.streams[2].buffer as ArrayBuffer) : undefined,
    cropRows: mesh.cropRows ? (w.streams[mesh.morph ? 3 : 2].buffer as ArrayBuffer) : undefined,
    cropEdges: mesh.cropEdges?.buffer,
    transitions: bands && w.streams[w.streams.length - 1].buffer as ArrayBuffer,
    dunes: !!mesh.groundEdges?.[3],
    vegetation: mesh.vegetation ? Uint8Array.from(w.streams[vegetationStream]).buffer : undefined,
    slopeAspect,
    grassCount: grassCount || undefined,
    nearCount: covered ? mesh.nearCount : undefined,
    farCount: covered ? mesh.farCount : undefined,
    lodFirst: covered ? mesh.lodFirst : undefined,
    lodCount: covered ? mesh.lodCount : undefined,
    shadowCount: shadowCount || undefined,
  };
  if (bake) buffers.waterDistances = bake(buffers);
  return buffers;
}

// Draw order: terrain including aircraft pavement, roads and rails, water.
const GROUND = 0, ROAD = 1, WATER = 2;

function terrainSurface(opts: TerrainMeshOptions, surface: SurfaceTin) {
  const { tile, grid } = opts;
  const { vx, vy, vh, tris, sea } = surface;
  const { wx, wz, world } = tinToWorld(tile, grid, vx, vy);
  const vyH = vh.map((h) => Math.max(h, 0));

  const tin = { vx, vy, vh, tris, grid, sea };
  const levels = opts.glow?.(surface);
  const styles = opts.areaStyles ?? DEFAULT_AREA_STYLES;
  /** the imagery colour of a face (none: a material ramp, or no imagery), as osm-mesher's imageryOf */
  const imageryOf = (t: Tri): RGB | undefined => {
    if (!opts.faceColor) return undefined;
    const packed = opts.faceColor(vx[t.a], vy[t.a], vx[t.b], vy[t.b], vx[t.c], vy[t.c]);
    return isMaterial(packed) ? undefined : rgbOf(packed);
  };
  const hasGlacier = !!opts.cover?.shapes.some((s) => s.kind === 'glacier');
  const plantCovers = opts.cover?.shapes.map(vegetationCover);
  const channelWidths = opts.cover?.shapes.map(s => s.kind === 'water' && 'points' in s.source ? waterwayWidth(s.source.tags) : undefined);
  const faces: (GroundEdgeSurface & { n: [number, number, number]; group: number; crop?: CropRows; plants: Vegetation })[] = [];
  for (let ti = 0; ti < tris.length; ti++) {
    const t = tris[ti];
    const [ax, ay, az] = faceNormal(wx, vyH, wz, t);
    const groundRamp = surface.standingWater?.[ti] ? (surface.riverRamps?.[ti] || RAMP.WATER) : terrainFaceRamp(tin, ti, ay, opts.faceColor);
    let ramp = groundRamp;
    let group = GROUND;
    let crop: CropRows | undefined;
    const shape = (surface.groundCover ?? surface.cover)?.[ti] ?? -1;
    if (opts.cover && shape >= 0) {
      const s = opts.cover.shapes[shape];
      const { kind } = s;
      const causeway = kind === 'carriageway' || kind === 'ballast' || kind === 'runway';
      group = isWaterCover(kind) ? WATER : causeway && kind !== 'runway' && shape === surface.cover?.[ti] ? ROAD : GROUND;
      // the sea stays the sea, but for a road across it
      // a belt keeps the ground's own colour on a face without imagery (nothing to go halfway from)
      const imagery = imageryOf(t);
      const onGlacier = hasGlacier && (kind === 'piste' || ((kind === 'path' || kind === 'carriageway') && !!s.source.tags['piste:type']))
        && opts.cover.locate((vx[t.a] + vx[t.b] + vx[t.c]) / 3, (vy[t.a] + vy[t.b] + vy[t.c]) / 3, (i) => opts.cover!.shapes[i].kind !== 'glacier') >= 0;
      if ((!isSeaFace(tin, ti) || causeway) && (kind !== 'belt' || imagery)) {
        ramp = s.flowAt?.((vx[t.a] + vx[t.b] + vx[t.c]) / 3, (vy[t.a] + vy[t.b] + vy[t.c]) / 3)
          ?? coverRamp(s, styles, imagery, opts.liveAreaColours, onGlacier);
        if (!surface.standingWater?.[ti]) crop = s.cropRows;
      }
    }
    let plants: Vegetation = VEGETATION.none;
    if (group === GROUND && !surface.standingWater?.[ti] && !isSeaFace(tin, ti) && ramp !== RAMP.WATER) {
      const coverPlants = plantCovers?.[surface.cover?.[ti] ?? -1];
      plants = faceVegetation(coverPlants, ay, groundRamp);
    }
    if (levels && !isLiveAreaRamp(ramp)) ramp = withGlow(ramp, Math.max(rampGlowLevel(ramp), levels[ti]));
    const coverShape = opts.cover?.shapes[shape];
    const info = {
      n: [ax, ay, az] as [number, number, number], ramp, group, crop, shape, plants,
      bridge: coverShape && isBridge(coverShape.source.tags),
      channelWidth: channelWidths?.[shape],
      kind: coverShape?.kind, sand: coverShape && sandCover(coverShape),
      paving: coverShape?.pavingAt?.((vx[t.a] + vx[t.b] + vx[t.c]) / 3, (vy[t.a] + vy[t.b] + vy[t.c]) / 3),
      water: group === WATER || !!surface.standingWater?.[ti] || isSeaFace(tin, ti),
    };
    faces.push(info);
  }
  if (opts.cover && !opts.liveAreaColours && sea?.includes(1)) fillBeachGaps(tris, faces, wx, vyH, wz);
  if (opts.faceRamps) for (let i = 0; i < faces.length; i++) opts.faceRamps[i] = faces[i].ramp;
  const geometry = { wx, wz, vyH, faces };
  if (opts.liveAreaColours) return { ...geometry, groundEdges: undefined, waterEdges: undefined };
  const halfSide = tileSizeMeters(tile) * 0.503 + 2;
  const shore = faces.some(f => f.water) || opts.cover?.shapes.some(s => s.kind === 'water')
    ? new ShoreSegments(halfSide) : undefined;
  shore?.addBuffer(tile, opts.coast, opts.pads);
  if (!opts.cover) return {
    ...geometry, ...surfaceEdges(tris, faces, wx, wz, halfSide, undefined, shore, undefined, vyH),
  };
  const cover = opts.cover;
  function* poolRings() {
    for (const shape of cover.shapes) {
      if (shape.kind !== 'pool') continue;
      for (const ring of shape.outline) yield ring.map(([x, y]) => world(x, y));
    }
  }
  let drapes: ReturnType<typeof drapeEdges> | undefined;
  if (surface.loose?.size || surface.looseShapes?.length) {
    const loose = new Set(surface.looseShapes);
    const indices = cover.shapes.flatMap(({ source }, i) => loose.has(i) || ('points' in source && surface.loose?.has(source)) ? [i] : []);
    const locate = latticeLocator(surface, grid);
    const surfaceAt = (x: number, y: number, shape: number): GroundEdgeSurface | undefined => {
      const at = locate(x, y)?.tri;
      if (at === undefined) return;
      const face = faces[at];
      if (face.water || shape < 0) return face;
      const coverShape = cover.shapes[shape];
      const paving = coverShape.pavingAt?.(x, y);
      if (face.shape === shape) return paving ? { ...face, paving } : face;
      const ramp = coverShape.flowAt?.(x, y) ?? coverRamp(coverShape, styles, imageryOf(tris[at]));
      return { shape, kind: coverShape.kind, sand: sandCover(coverShape), ramp, water: isWaterCover(coverShape.kind),
        channelWidth: channelWidths?.[shape], plants: vegetationCover(coverShape) ?? face.plants, paving };
    };
    const heightAt = (x: number, y: number): number => {
      const hit = locate(x, y);
      if (!hit) return 0;
      const { a, b, c } = tris[hit.tri];
      return vyH[a] * hit.w[0] + vyH[b] * hit.w[1] + vyH[c] * hit.w[2];
    };
    drapes = drapeEdges(cover, indices, grid, tileSizeMeters(tile), world, surfaceAt, heightAt);
  }
  return {
    ...geometry, ...surfaceEdges(tris, faces, wx, wz, halfSide, drapes, shore, poolRings(), vyH),
  };
}

/** Reuse the OSM worker's TIN when only the terrain draw buffers are cached. */
export function terrainTransitionEdges(opts: TerrainMeshOptions & { surface: SurfaceTin }) {
  const { groundEdges, waterEdges } = terrainSurface(opts, opts.surface);
  return { groundEdges, waterEdges };
}

export function buildTerrainMesh(opts: TerrainMeshOptions): TerrainMeshData {
  const { tile, grid, heights } = opts;
  const skirt = opts.skirtDepth ?? Math.min(tileSizeMeters(tile) / 2, 2000);
  const side = grid + 1;
  if (heights.length !== side * side) throw new Error('heights grid size mismatch');
  const surface = opts.surface ?? buildSurfaceTin(tile, grid, heights, { step: opts.step, eps: opts.epsCells, borders: opts.borders, colourLines: opts.colourLines, coast: opts.coast, pads: opts.pads, roads: opts.roads, cover: opts.cover });
  const { vx, vy, tris, coarse } = surface;
  const slopes = opts.slopes ?? terrainSlopes(grid);
  let aspectGrid = opts.aspect;
  if (!opts.slopes || !aspectGrid) {
    const fallback = latticeSlopeAspect(tile, grid, heights, opts.slopes ? undefined : slopes);
    aspectGrid ??= fallback;
  }
  // Compute once per TIN point. Road cuts, colour splits and far LOD faces share the same lighting field.
  const vertexAspect = new Int8Array(vx.length * 4);
  for (let k = 0; k < vx.length; k++) {
    const gx = sampleAspectLattice(slopes.x, grid, vx[k], vy[k]);
    const gz = sampleAspectLattice(slopes.z, grid, vx[k], vy[k]);
    const ny = 1 / Math.sqrt(1 + gx * gx + gz * gz);
    vertexAspect[4 * k] = encodeSlopeAspect(sampleAspectLattice(aspectGrid, grid, vx[k], vy[k]));
    vertexAspect[4 * k + 1] = encodeSlopeAspect(-gx * ny);
    vertexAspect[4 * k + 2] = encodeSlopeAspect(ny);
    vertexAspect[4 * k + 3] = encodeSlopeAspect(-gz * ny);
  }
  const vertexWords = new Uint32Array(vertexAspect.buffer);

  const { wx, wz, vyH, faces, groundEdges, waterEdges } = terrainSurface(opts, surface);
  const grassDetail = tile.z === DETAIL_Z;
  const landTris = tris.length;
  // skirts: one quad per consecutive border-vertex pair
  const borders: number[][] = [[], [], [], []];
  const borderMask = new Uint8Array(vx.length);
  for (let k = 0; k < vx.length; k++) {
    if (vy[k] === 0) { borders[0].push(k); borderMask[k] |= 1; }
    if (vy[k] === grid) { borders[1].push(k); borderMask[k] |= 2; }
    if (vx[k] === 0) { borders[2].push(k); borderMask[k] |= 4; }
    if (vx[k] === grid) { borders[3].push(k); borderMask[k] |= 8; }
  }
  borders[0].sort((a, b) => vx[a] - vx[b]);
  borders[1].sort((a, b) => vx[a] - vx[b]);
  borders[2].sort((a, b) => vy[a] - vy[b]);
  borders[3].sort((a, b) => vy[a] - vy[b]);
  const skirtQuads = borders.reduce((s, b) => s + Math.max(0, b.length - 1), 0);

  // room for the far ring's faces too (no more of them than the land's, and the skirts again)
  const vertexCount = (landTris + skirtQuads * 2) * 3 * (opts.cover ? 2 : 1);
  const vertices = new Float32Array(vertexCount * 6);
  const ramps = new Uint32Array(vertexCount);
  const morph = coarse ? new Float32Array(vertexCount * 2) : undefined;
  const slopeAspect = new Int8Array(4 * vertexCount);
  const slopeWords = new Uint32Array(slopeAspect.buffer);
  let cropRows: Float32Array | undefined;
  let vegetation: Uint32Array | undefined;
  let fi = 0;
  let ri = 0;
  /** `k`: the TIN vertex this one stands on (a skirt's bottom moves with its top) */
  const pushV = (x: number, y: number, z: number, n: [number, number, number], ramp: number, k: number, rows?: CropRows, plants: Vegetation = VEGETATION.none) => {
    if (morph && coarse) {
      morph[ri * 2] = coarse.dh[k];
      morph[ri * 2 + 1] = coarse.edges[k];
    }
    vertices[fi++] = x;
    vertices[fi++] = y;
    vertices[fi++] = z;
    vertices[fi++] = n[0];
    vertices[fi++] = n[1];
    vertices[fi++] = n[2];
    if (rows) {
      cropRows ??= new Float32Array(vertexCount * CROP_ROWS_SIZE);
      writeCropRows(cropRows, ri * CROP_ROWS_SIZE, rows, vx[k], vy[k]);
    }
    if (plants !== VEGETATION.none) {
      vegetation ??= new Uint32Array(vertexCount);
      vegetation[ri] = plants;
    }
    slopeWords[ri] = vertexWords[k];
    ramps[ri++] = ramp;
  };

  const ekey = (u: number, v: number) => (u < v ? u * vx.length + v : v * vx.length + u);
  const edgeInfo = new Map<number, (typeof faces)[number]>();
  for (let ti = 0; ti < tris.length; ti++) {
    const t = tris[ti], info = faces[ti];
    if (borderMask[t.a] & borderMask[t.b]) edgeInfo.set(ekey(t.a, t.b), info);
    if (borderMask[t.b] & borderMask[t.c]) edgeInfo.set(ekey(t.b, t.c), info);
    if (borderMask[t.c] & borderMask[t.a]) edgeInfo.set(ekey(t.c, t.a), info);
  }
  const shadowCorner = new Uint32Array(vx.length);
  const grassCorners: number[] = [];
  const pushFaces = (group: number) => {
    for (let ti = 0; ti < tris.length; ti++) {
      const f = faces[ti];
      if (f.group !== group) continue;
      if (grassDetail && (f.plants !== VEGETATION.none || f.crop)) grassCorners.push(ri);
      const t = tris[ti];
      const ramp = pavingRamp(f.ramp, f.paving);
      for (const k of [t.a, t.b, t.c]) {
        if (group !== WATER) shadowCorner[k] = ri;
        pushV(wx[k], vyH[k], wz[k], f.n, ramp, k, f.crop, f.plants);
      }
    }
  };
  pushFaces(GROUND);

  const pushSkirts = () => {
  for (const line of borders) {
    for (let q = 0; q + 1 < line.length; q++) {
      const a = line[q], b = line[q + 1];
      const info = edgeInfo.get(ekey(a, b));
      const ramp = info ? pavingRamp(info.ramp, info.paving) : RAMP.GRASS;
      const n = info ? info.n : ([0, 1, 0] as [number, number, number]);
      const ya = vyH[a], yb = vyH[b];
      // colours are flat from the provoking (last) vertex: keep it on the top edge, or the skirt
      // takes the fog of a point `skirt` metres deeper and shows as a light line along the seam
      const quad: Array<[number, number, number, number]> = [
        [wx[b], yb - skirt, wz[b], b], [wx[a], ya, wz[a], a], [wx[b], yb, wz[b], b],
        [wx[a], ya - skirt, wz[a], a], [wx[b], yb - skirt, wz[b], b], [wx[a], ya, wz[a], a],
      ];
      for (const [x, y, z, k] of quad) pushV(x, y, z, n, ramp, k, undefined, info?.plants);
    }
  }
  };
  const skirtFirst = ri;
  pushSkirts();
  const nearCount = ri;
  pushFaces(ROAD);
  const farCount = ri;
  pushFaces(WATER);

  // The shadow shader uses only positions and stitching. Collapse across cover and road paint,
  // keeping the original skirts, water cutouts and faces moved by the neighbour's stitch.
  const shadowLocked = new Uint8Array(vx.length);
  const shadowFaces: number[] = [];
  for (let ti = 0; ti < tris.length; ti++) {
    const { a, b, c } = tris[ti];
    if (faces[ti].group === WATER) continue;
    if (coarse && (coarse.edges[a] || coarse.edges[b] || coarse.edges[c])) {
      shadowLocked[a] = shadowLocked[b] = shadowLocked[c] = 1;
    }
    shadowFaces.push(a, b, c);
  }
  const shadow = thinFaces({
    x: wx, y: vyH, z: wz, faces: shadowFaces,
    colour: new Uint8Array(shadowFaces.length / 3),
    locked: (v) => shadowLocked[v] === 1 || vx[v] === 0 || vx[v] === grid || vy[v] === 0 || vy[v] === grid,
  }, SHADOW_TERRAIN_TOL_M, SHADOW_TERRAIN_MAX_EDGE_M).faces;
  let shadowCorners: Uint32Array | undefined;
  if (shadow.length < shadowFaces.length) {
    shadowCorners = new Uint32Array(shadow.length + nearCount - skirtFirst);
    for (let i = 0; i < shadow.length; i++) shadowCorners[i] = shadowCorner[shadow[i]];
    for (let i = skirtFirst; i < nearCount; i++) shadowCorners[shadow.length + i - skirtFirst] = i;
  }

  if (!opts.cover) return {
    vertices: vertices.subarray(0, fi), ramps: ramps.subarray(0, ri), vertexCount: ri,
    morph: morph?.subarray(0, ri * 2), nearCount, farCount: ri, shadowCorners, grassCorners, vegetation: vegetation?.subarray(0, ri),
    slopeAspect: slopeAspect.subarray(0, 4 * ri),
    groundEdges, waterEdges,
  };

  // the far ring's faces: the ground's and the roads', thinned (far-lod.ts). A face's colour less its
  // night glow level is its patch (the glow goes face by face; each face left keeps its own); the
  // tile's border stays (the neighbours, the skirts, the stitching to a coarser one), and the
  // water's edge (the water is the OSM mesh's, drawn in full)
  const lodFirst = ri;
  {
    const locked = new Uint8Array(vx.length);
    for (let k = 0; k < vx.length; k++) if (vx[k] === 0 || vx[k] === grid || vy[k] === 0 || vy[k] === grid || (coarse && coarse.edges[k] !== 0)) locked[k] = 1;
    const land: number[] = [], lodFaces: number[] = [], colour: number[] = [];
    const patches = new Map<number, number>();
    for (let ti = 0; ti < tris.length; ti++) {
      const t = tris[ti], f = faces[ti];
      if (f.group === WATER) { locked[t.a] = locked[t.b] = locked[t.c] = 1; continue; }
      // Keep cuts at bends even when both sides have the same material.
      const ramp = pavingRamp(f.ramp, f.paving);
      const patchRamp = isLiveAreaRamp(ramp) ? ramp : (ramp & ~(GLOW_LEVEL_MASK << GLOW_SHIFT)) >>> 0;
      const patchGroup = f.crop ? 3 + f.shape : f.group;
      const key = patchRamp + (4 * patchGroup + f.plants) * 4294967296;
      let patch = patches.get(key);
      if (patch === undefined) patches.set(key, patch = patches.size);
      land.push(ti);
      lodFaces.push(t.a, t.b, t.c);
      colour.push(patch);
    }
    const thin = thinFaces({ x: wx, y: vyH, z: wz, locked: (v) => locked[v] === 1, faces: lodFaces, colour });
    for (let q = 0; q < thin.from.length; q++) {
      const t: Tri = { a: thin.faces[3 * q], b: thin.faces[3 * q + 1], c: thin.faces[3 * q + 2] };
      const n = faceNormal(wx, vyH, wz, t), f = faces[land[thin.from[q]]];
      const ramp = pavingRamp(f.ramp, f.paving);
      for (const k of [t.a, t.b, t.c]) pushV(wx[k], vyH[k], wz[k], n, ramp, k, f.crop, f.plants);
    }
    pushSkirts();
  }

  return {
    vertices: vertices.subarray(0, fi), ramps: ramps.subarray(0, ri), vertexCount: ri, morph: morph?.subarray(0, ri * 2),
    cropRows: cropRows?.subarray(0, ri * CROP_ROWS_SIZE), cropEdges: cropRows && cropEdges(tile, grid, opts.cover),
    groundEdges, waterEdges,
    nearCount, farCount, lodFirst, lodCount: ri - lodFirst, shadowCorners, grassCorners, vegetation: vegetation?.subarray(0, ri),
    slopeAspect: slopeAspect.subarray(0, 4 * ri),
  };
}
