import { RetryableError } from '../engine/queue';
import { decodeTerrarium, enuToLatLon, tileCenter, tileLattice, tileSizeMeters, type Tile } from './geodesy';

/**
 * Elevation comes from Mapterhorn's planet layer (https://mapterhorn.com/data-access/): Terrarium
 * in lossless WebP, 512 px, z0–z12 worldwide. Only the planet zooms are read; a tile above
 * DEM_MAX_Z takes its part of the z12 ancestor after scaling its relief.
 */
export const DEM_MAX_Z = 12;
export const MAPTERHORN_URL = (t: Tile) => `https://tiles.mapterhorn.com/${t.z}/${t.x}/${t.y}.webp`;
const MAPTERHORN_CACHE = 'mapterhorn-planet-v1';
export const MAPTERHORN_TILE_SIZE = 512;
const RELIEF_LIMIT_M = 100;
const RELIEF_SCALE = 0.1;
const RELIEF_EDGE_PIXELS = 24;
const RELIEF_BLOCK_PIXELS = 32;
// Neighbouring block means can differ by a canopy height even on a plain.
const FLAT_LOCAL_RANGE_M = 25;
const HILLY_LOCAL_RANGE_M = 40;

/** raw tiles live in the Cache API; responses are immutable DEM data */
async function fetchDemImage(tile: Tile): Promise<Blob | null> {
  const url = MAPTERHORN_URL(tile);
  const cache = await globalThis.caches?.open(MAPTERHORN_CACHE).catch(() => undefined);
  const hit = await cache?.match(url).then((res) => res?.blob()).catch(() => undefined);
  if (hit) return hit;
  const res = await fetch(url);
  // The planet archive omits tiles with no elevation coverage, such as open ocean.
  // https://github.com/mapterhorn/mapterhorn/discussions/284
  if (res.status === 404) return null;
  if (res.status === 429 || res.status === 504 || res.status === 503 || res.status === 502) {
    throw new RetryableError(0, `mapterhorn ${res.status}`);
  }
  if (!res.ok) throw new Error(`mapterhorn fetch failed: ${res.status}`);
  const image = await res.blob();
  await cache?.put(url, new Response(image)).catch(() => {});
  return image;
}

async function decodeElev(img: Blob): Promise<Float32Array> {
  const bitmap = await createImageBitmap(img, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  if (width !== height) throw new Error('DEM tile is not square');
  const elev = new Float32Array(width * height);
  for (let k = 0; k < elev.length; k++) elev[k] = decodeTerrarium(data[k * 4], data[k * 4 + 1], data[k * 4 + 2]);
  return elev;
}

/** Damp roughness on plains while preserving both steep banks and long slopes. */
function scaleRelief(heights: Float32Array): Float32Array {
  const size = Math.sqrt(heights.length);
  const blocks = Math.ceil(size / RELIEF_BLOCK_PIXELS);
  const means = new Float64Array(blocks * blocks);
  let low = Infinity, high = -Infinity, sum = 0;
  let blockLow = Infinity, blockHigh = -Infinity;
  for (let top = 0; top < size; top += RELIEF_BLOCK_PIXELS) {
    const bottom = Math.min(top + RELIEF_BLOCK_PIXELS, size);
    for (let left = 0; left < size; left += RELIEF_BLOCK_PIXELS) {
      const right = Math.min(left + RELIEF_BLOCK_PIXELS, size);
      let blockSum = 0;
      for (let y = top; y < bottom; y++) {
        for (let i = y * size + left; i < y * size + right; i++) {
          const height = heights[i];
          low = Math.min(low, height);
          high = Math.max(high, height);
          blockSum += height;
        }
      }
      const mean = blockSum / ((right - left) * (bottom - top));
      blockLow = Math.min(blockLow, mean);
      blockHigh = Math.max(blockHigh, mean);
      if (high - low >= RELIEF_LIMIT_M || blockHigh - blockLow >= 2 * HILLY_LOCAL_RANGE_M) return heights;
      means[(top / RELIEF_BLOCK_PIXELS) * blocks + left / RELIEF_BLOCK_PIXELS] = mean;
      sum += blockSum;
    }
  }
  if (low === high) return heights;
  // Distant extrema need twice the height span of a bank within one 2×2 neighbourhood.
  let range = (blockHigh - blockLow) / 2;
  for (let y = 1; y < blocks; y++) {
    for (let x = 1; x < blocks; x++) {
      const i = y * blocks + x;
      const nw = means[i - blocks - 1], ne = means[i - blocks], sw = means[i - 1], se = means[i];
      range = Math.max(range, Math.max(nw, ne, sw, se) - Math.min(nw, ne, sw, se));
      if (range >= HILLY_LOCAL_RANGE_M) return heights;
    }
  }
  const strength = Math.min(1, (HILLY_LOCAL_RANGE_M - range) / (HILLY_LOCAL_RANGE_M - FLAT_LOCAL_RANGE_M));
  const level = sum / heights.length;
  const last = size - 1;
  return heights.map((height, i) => {
    const x = i % size, y = Math.floor(i / size);
    const edge = Math.min(x, y, last - x, last - y);
    const blend = Math.min(1, edge / RELIEF_EDGE_PIXELS);
    return height + (level - height) * (1 - RELIEF_SCALE) * strength * blend * blend * (3 - 2 * blend);
  });
}

/**
 * The part of an ancestor's square raster that covers `t`, `t` being `dz` zooms below it: the
 * pixels themselves, not resampled (a 512 px z12 tile gives a z14 tile 128 px). Neighbouring
 * descendants get adjacent pixel blocks of the same raster, so their seams match.
 */
export function cropDem(elev: Float32Array, t: Tile, dz: number): Float32Array {
  const size = Math.round(Math.sqrt(elev.length));
  const k = 2 ** dz;
  const side = size / k;
  if (!Number.isInteger(side) || side < 1) throw new Error(`DEM tile of ${size} px cannot be split ${k} ways`);
  const x0 = (t.x % k) * side, y0 = (t.y % k) * side;
  const out = new Float32Array(side * side);
  for (let y = 0; y < side; y++) out.set(elev.subarray((y0 + y) * size + x0, (y0 + y) * size + x0 + side), y * side);
  return out;
}

/**
 * Heights of the four tile edges, one sample per lattice node (both tile corners included): the
 * edge rows of the lattice as sampleDem makes it, before anything edits the lattice (runway
 * flattening). The two neighbours of an edge — and the four tiles of a corner — get bit-identical
 * profiles.
 */
export interface TileBorders {
  /** top edge, west→east */
  n: Float32Array;
  /** bottom edge, west→east */
  s: Float32Array;
  /** left edge, north→south */
  w: Float32Array;
  /** right edge, north→south */
  e: Float32Array;
  /**
   * For the edges that lie on the parent tile's boundary (two of the four): the parent's profile
   * of its whole edge there. A coarser neighbour draws that line, so the mesh carries, per border
   * vertex, the way down or up to it (TerrainTin.coarse).
   */
  coarse?: { n?: Float32Array; s?: Float32Array; w?: Float32Array; e?: Float32Array };
}

/** DEM pixels read beyond each tile edge from the neighbouring tiles */
export const DEM_PAD = 8;
/** Half-width in DEM pixels of the symmetric box used to compute smooth slope aspect. */
export const ASPECT_RADIUS_PX = 3;

/** A tile's DEM with a margin of `pad` pixels from its eight neighbours: (size + 2·pad)² heights. */
export interface PaddedDem {
  size: number;
  pad: number;
  elev: Float32Array;
}

/**
 * `around`: the 3×3 block of tiles, row-major from the north-west (index 4 is the tile itself).
 * A missing neighbour (pole, failed download) repeats the tile's own edge pixels.
 */
export function padDem(size: number, around: ReadonlyArray<Float32Array | null>, pad = DEM_PAD): PaddedDem {
  const centre = around[4];
  if (!centre || centre.length !== size * size) throw new Error('DEM tile size mismatch');
  const w = size + 2 * pad;
  const elev = new Float32Array(w * w);
  const clamp = (v: number) => Math.max(0, Math.min(size - 1, v));
  for (let y = -pad; y < size + pad; y++) {
    const dy = y < 0 ? -1 : y >= size ? 1 : 0;
    for (let x = -pad; x < size + pad; x++) {
      const dx = x < 0 ? -1 : x >= size ? 1 : 0;
      const src = around[(dy + 1) * 3 + dx + 1];
      elev[(y + pad) * w + x + pad] = src && src.length === centre.length
        ? src[(y - dy * size) * size + (x - dx * size)]
        : centre[clamp(y) * size + clamp(x)];
    }
  }
  return { size, pad, elev };
}

/**
 * Lattice heights and edge profiles of a tile. Pixel k covers [k, k+1] of the tile's `size` units.
 * A node's height is the mean of the DEM over the lattice cell centred on it: the lattice cannot
 * carry anything finer, and point samples would alias DEM pixel noise (±15 m on flat z14 tiles)
 * into every vertex that takes its height from the lattice. The box of a node on an edge reaches
 * into the neighbour tile, so both tiles compute the same height for it — summed in raster order
 * with the same weights, bit for bit.
 *
 * The edge profiles are the lattice's own edge rows. The border of the mesh is therefore made of
 * the same samples as the surface next to it (a separate, finer profile bent the strip along
 * every seam: its heights and the lattice's differed by metres a few dozen metres apart).
 */
export function sampleDem(dem: PaddedDem, grid: number): { heights: Float32Array; borders: TileBorders } {
  const { size, pad, elev } = dem;
  const w = size + 2 * pad;
  const at = (x: number, y: number) => elev[(y + pad) * w + x + pad];
  /** half the side of the box, in pixels: half a lattice cell, within the margin */
  const r = Math.min(pad, size / grid / 2);
  /** length of pixel k inside [c - r, c + r] */
  const cover = (k: number, c: number) => Math.max(0, Math.min(k + 1, c + r) - Math.max(k, c - r));

  const side = grid + 1;
  const heights = new Float32Array(side * side);
  for (let j = 0; j < side; j++) {
    const cy = (j / grid) * size;
    const y0 = Math.floor(cy - r), y1 = Math.ceil(cy + r);
    for (let i = 0; i < side; i++) {
      const cx = (i / grid) * size;
      const x0 = Math.floor(cx - r), x1 = Math.ceil(cx + r);
      let sum = 0;
      for (let y = y0; y < y1; y++) {
        const wy = cover(y, cy);
        for (let x = x0; x < x1; x++) sum += at(x, y) * (wy * cover(x, cx));
      }
      heights[j * side + i] = sum / (4 * r * r);
    }
  }
  const borders: TileBorders = {
    n: Float32Array.from({ length: side }, (_, k) => heights[k]),
    s: Float32Array.from({ length: side }, (_, k) => heights[grid * side + k]),
    w: Float32Array.from({ length: side }, (_, k) => heights[k * side]),
    e: Float32Array.from({ length: side }, (_, k) => heights[k * side + grid]),
  };
  return { heights, borders };
}

/** Height derivatives in the tile's east and south directions, in metres per metre. */
export interface TerrainSlopes { x: Float32Array; z: Float32Array }

export function terrainSlopes(grid: number): TerrainSlopes {
  const count = (grid + 1) ** 2;
  return { x: new Float32Array(count), z: new Float32Array(count) };
}

/**
 * Smooth slope-aspect factor (`2 * n_y * n_z`, in `[-1, 1]`) on a `(grid+1)²` lattice from a
 * padded DEM. Uses symmetric half-boxes `[c - r, c]` vs `[c, c + r]` so values on shared tile
 * borders are summed in identical raster order from identical pixels on both sides.
 */
export function sampleDemAspect(dem: PaddedDem, grid: number, tileSizeM: number, slopes?: TerrainSlopes): Float32Array {
  const { size, pad, elev } = dem;
  const side = grid + 1;
  const aspect = new Float32Array(side * side);
  const r = Math.min(pad, ASPECT_RADIUS_PX);
  if (r <= 0 || tileSizeM <= 0) return aspect;
  const w = size + 2 * pad;
  const at = (x: number, y: number) => elev[(y + pad) * w + x + pad];
  const pixelM = tileSizeM / size;
  const denom = 2 * r * r * r * pixelM;

  for (let j = 0; j < side; j++) {
    const cy = (j / grid) * size;
    const y0 = Math.floor(cy - r), y1 = Math.ceil(cy + r);
    for (let i = 0; i < side; i++) {
      const cx = (i / grid) * size;
      const x0 = Math.floor(cx - r), x1 = Math.ceil(cx + r);
      let west = 0, east = 0, north = 0, south = 0;
      for (let y = y0; y < y1; y++) {
        const wyN = Math.max(0, Math.min(y + 1, cy) - Math.max(y, cy - r));
        const wyS = Math.max(0, Math.min(y + 1, cy + r) - Math.max(y, cy));
        const wy = wyN + wyS;
        for (let x = x0; x < x1; x++) {
          const wxW = Math.max(0, Math.min(x + 1, cx) - Math.max(x, cx - r));
          const wxE = Math.max(0, Math.min(x + 1, cx + r) - Math.max(x, cx));
          const h = at(x, y);
          west += h * wxW * wy;
          east += h * wxE * wy;
          const wx = wxW + wxE;
          north += h * wx * wyN;
          south += h * wx * wyS;
        }
      }
      const gx = (east - west) / denom;
      const gz = (south - north) / denom;
      if (slopes) {
        slopes.x[j * side + i] = gx;
        slopes.z[j * side + i] = gz;
      }
      aspect[j * side + i] = (-2 * gz) / (1 + gx * gx + gz * gz);
    }
  }
  return aspect;
}

/** Fallback slope-aspect lattice (`2 * n_y * n_z` in `[-1, 1]`) from central differences on `heights`. */
export function latticeSlopeAspect(tile: Tile, grid: number, heights: Float32Array, slopes?: TerrainSlopes): Float32Array {
  const side = grid + 1;
  const aspect = new Float32Array(side * side);
  const cellM = tileSizeMeters(tile) / grid;
  if (cellM <= 0) return aspect;
  for (let j = 0; j < side; j++) {
    const j0 = Math.max(0, j - 1), j1 = Math.min(grid, j + 1);
    const dyM = (j1 - j0) * cellM;
    for (let i = 0; i < side; i++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(grid, i + 1);
      const dxM = (i1 - i0) * cellM;
      const gx = dxM > 0 ? (heights[j * side + i1] - heights[j * side + i0]) / dxM : 0;
      const gz = dyM > 0 ? (heights[j1 * side + i] - heights[j0 * side + i]) / dyM : 0;
      if (slopes) {
        slopes.x[j * side + i] = gx;
        slopes.z[j * side + i] = gz;
      }
      aspect[j * side + i] = (-2 * gz) / (1 + gx * gx + gz * gz);
    }
  }
  return aspect;
}

/** Bilinearly sample a `(grid+1)²` aspect lattice at lattice coordinates `(gx, gy)`. */
export function sampleAspectLattice(aspect: Float32Array, grid: number, gx: number, gy: number): number {
  const side = grid + 1;
  const cx = Math.max(0, Math.min(grid, gx));
  const cy = Math.max(0, Math.min(grid, gy));
  const i = Math.min(grid - 1, Math.floor(cx));
  const j = Math.min(grid - 1, Math.floor(cy));
  const tx = cx - i, ty = cy - j;
  const k00 = j * side + i, k10 = k00 + 1, k01 = k00 + side, k11 = k01 + 1;
  return (aspect[k00] * (1 - tx) + aspect[k10] * tx) * (1 - ty) + (aspect[k01] * (1 - tx) + aspect[k11] * tx) * ty;
}

/** Quantize a slope-aspect value in `[-1, 1]` to signed normalized `Int8` (`[-127, 127]`). */
export function encodeSlopeAspect(v: number): number {
  return Math.round(Math.max(-1, Math.min(1, v)) * 127);
}

/** Sample smooth DEM slope aspect for each vertex of a tile-local `pos+normal` buffer (stride 6). */
export function verticesSlopeAspect(tile: Tile, grid: number, aspect: Float32Array, vertices: Float32Array): ArrayBuffer | undefined {
  const count = vertices.length / 6;
  if (count === 0) return undefined;
  const center = tileCenter(tile);
  const toLattice = tileLattice(tile, grid);
  const out = new Int8Array(count);
  for (let v = 0; v < count; v++) {
    const o = v * 6;
    const ll = enuToLatLon(center, vertices[o], -vertices[o + 2], 0);
    const [gx, gy] = toLattice([ll.lon, ll.lat]);
    out[v] = encodeSlopeAspect(sampleAspectLattice(aspect, grid, gx, gy));
  }
  return out.buffer;
}

/** Sample smooth DEM slope aspect for tree instances (`type < maxType`); non-trees receive `0`. */
export function instancesSlopeAspect(
  tile: Tile,
  grid: number,
  aspect: Float32Array,
  instances: Float32Array,
  stride: number,
  maxType: number,
): ArrayBuffer | undefined {
  const count = Math.floor(instances.length / stride);
  if (count === 0) return undefined;
  const center = tileCenter(tile);
  const toLattice = tileLattice(tile, grid);
  const out = new Int8Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    if (instances[o + 5] >= maxType) continue;
    const ll = enuToLatLon(center, instances[o], -instances[o + 2], 0);
    const [gx, gy] = toLattice([ll.lon, ll.lat]);
    out[i] = encodeSlopeAspect(sampleAspectLattice(aspect, grid, gx, gy));
  }
  return out.buffer;
}

/** decoded DEM tiles, most recent last: a tile is read again as the neighbour of up to eight others */
const ELEV_CACHE_MAX = 48;
const elevCache = new Map<string, Promise<Float32Array>>();

/**
 * Decoded heights of a tile (square, row-major from the north-west), any zoom: above DEM_MAX_Z,
 * the tile's part of its DEM_MAX_Z ancestor.
 */
export function demTileElev(t: Tile): Promise<Float32Array> {
  const key = `${t.z}/${t.x}/${t.y}`;
  let hit = elevCache.get(key);
  if (hit) elevCache.delete(key);
  else {
    const dz = t.z - DEM_MAX_Z;
    hit = dz > 0
      ? demTileElev({ z: DEM_MAX_Z, x: t.x >> dz, y: t.y >> dz }).then((elev) => cropDem(elev, t, dz))
      : fetchDemImage(t).then(async (image) => {
        if (!image) return new Float32Array(MAPTERHORN_TILE_SIZE ** 2);
        const elev = await decodeElev(image);
        return t.z === DEM_MAX_Z ? scaleRelief(elev) : elev;
      });
    hit.catch(() => { if (elevCache.get(key) === hit) elevCache.delete(key); });
  }
  elevCache.set(key, hit);
  if (elevCache.size > ELEV_CACHE_MAX) elevCache.delete(elevCache.keys().next().value!);
  return hit;
}

/**
 * Lattice heights and edge profiles of a tile, read together with a margin from its eight
 * neighbours so that seams are computed from the same pixels on both sides. A neighbour that does
 * not exist is replaced by the tile's own edge; one that is only temporarily unavailable fails the
 * tile as retryable (a seam built without it would not match the neighbour's).
 */
export async function loadTileDem(tile: Tile, grid: number): Promise<{ heights: Float32Array; borders: TileBorders; aspect?: Float32Array; slopes: TerrainSlopes }> {
  const slopes = terrainSlopes(grid);
  const own = await loadOwnDem(tile, grid, slopes);
  if (tile.z === 0) return { ...own, slopes };
  // the parent's view of the two edges on its boundary; without it the tile only loses the
  // stitching to a coarser neighbour (skirts still cover that seam)
  const parent = await loadOwnDem({ z: tile.z - 1, x: tile.x >> 1, y: tile.y >> 1 }, grid).catch((err) => {
    if (err instanceof RetryableError) throw err;
    return null;
  });
  if (parent) own.borders.coarse = parentEdges(tile, parent.borders);
  return { ...own, slopes };
}

/** the parent's profiles of the two edges of `tile` that lie on the parent's boundary */
export function parentEdges(tile: Tile, parent: TileBorders): NonNullable<TileBorders['coarse']> {
  return {
    ...(tile.y % 2 === 0 ? { n: parent.n } : { s: parent.s }),
    ...(tile.x % 2 === 0 ? { w: parent.w } : { e: parent.e }),
  };
}

async function loadOwnDem(tile: Tile, grid: number, slopes?: TerrainSlopes): Promise<{ heights: Float32Array; borders: TileBorders; aspect: Float32Array }> {
  const n = 2 ** tile.z;
  const around = await Promise.all(
    Array.from({ length: 9 }, (_, k) => {
      const t = { z: tile.z, x: (tile.x + (k % 3) - 1 + n) % n, y: tile.y + Math.floor(k / 3) - 1 };
      if (k === 4) return demTileElev(t);
      if (t.y < 0 || t.y >= n) return null;
      return demTileElev(t).catch((err) => {
        if (err instanceof RetryableError) throw err;
        return null;
      });
    }),
  );
  const centre = around[4]!;
  const padded = padDem(Math.round(Math.sqrt(centre.length)), around);
  const { heights, borders } = sampleDem(padded, grid);
  return { heights, borders, aspect: sampleDemAspect(padded, grid, tileSizeMeters(tile), slopes) };
}

/**
 * DEM heights at lon/lat points, bilinear over the DEM tiles of zoom `z` (pixel centres).
 * A point depends only on itself and `z`, never on which tile asks: every tile that fits the same
 * aerodrome pad gets the same numbers. Missing coverage is at sea level, a permanent download
 * failure leaves NaN, and a temporarily unavailable tile fails as retryable.
 */
export async function demHeights(points: ReadonlyArray<readonly [number, number]>, z: number): Promise<Float64Array> {
  const n = 2 ** z;
  const out = new Float64Array(points.length).fill(NaN);
  const byTile = new Map<string, { t: Tile; idx: number[] }>();
  const fxy = points.map(([lon, lat]) => {
    const sinLat = Math.sin((Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180);
    return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * n] as const;
  });
  fxy.forEach(([fx, fy], k) => {
    const t = { z, x: Math.min(n - 1, Math.max(0, Math.floor(fx))), y: Math.min(n - 1, Math.max(0, Math.floor(fy))) };
    const key = `${t.x}/${t.y}`;
    let g = byTile.get(key);
    if (!g) byTile.set(key, (g = { t, idx: [] }));
    g.idx.push(k);
  });
  for (const { t, idx } of byTile.values()) {
    const elev = await demTileElev(t).catch((err) => {
      if (err instanceof RetryableError) throw err;
      return null;
    });
    if (!elev) continue;
    const size = Math.round(Math.sqrt(elev.length));
    const at = (x: number, y: number) => elev[Math.max(0, Math.min(size - 1, y)) * size + Math.max(0, Math.min(size - 1, x))];
    for (const k of idx) {
      const px = (fxy[k][0] - t.x) * size - 0.5, py = (fxy[k][1] - t.y) * size - 0.5;
      const x0 = Math.floor(px), y0 = Math.floor(py), tx = px - x0, ty = py - y0;
      out[k] = (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
    }
  }
  return out;
}

export type HeightSampler = (lon: number, lat: number) => number;

/** Bilinear DEM sampler over a tile's Mercator extent, for draping OSM geometry. */
export async function demSampler(tile: Tile): Promise<HeightSampler> {
  const data = await demTileElev(tile);
  const size = Math.round(Math.sqrt(data.length));
  const n = 2 ** tile.z;
  const elev = (x: number, y: number): number =>
    data[Math.max(0, Math.min(size - 1, y)) * size + Math.max(0, Math.min(size - 1, x))];
  return (lon, lat) => {
    const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const sinLat = Math.sin((clamped * Math.PI) / 180);
    const merc = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
    const fx = (((lon + 180) / 360) * n - tile.x) * (size - 1);
    const fy = (merc * n - tile.y) * (size - 1);
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    return (
      elev(x0, y0) * (1 - tx) * (1 - ty) +
      elev(x0 + 1, y0) * tx * (1 - ty) +
      elev(x0, y0 + 1) * (1 - tx) * ty +
      elev(x0 + 1, y0 + 1) * tx * ty
    );
  };
}

/**
 * Bilinear sampler over a (grid+1)^2 height lattice covering the tile's Mercator extent.
 * Shared by terrain, drape, lights and physics so they all see the same (flattened) surface.
 */
export function latticeSampler(heights: Float32Array, tile: Tile, grid: number): HeightSampler {
  const n = 2 ** tile.z;
  const side = grid + 1;
  const at = (i: number, j: number): number =>
    heights[Math.max(0, Math.min(grid, j)) * side + Math.max(0, Math.min(grid, i))];
  return (lon, lat) => {
    const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const sinLat = Math.sin((clamped * Math.PI) / 180);
    const merc = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
    const fx = Math.max(0, Math.min(grid, (((lon + 180) / 360) * n - tile.x) * grid));
    const fy = Math.max(0, Math.min(grid, (merc * n - tile.y) * grid));
    const i0 = Math.min(grid - 1, Math.floor(fx));
    const j0 = Math.min(grid - 1, Math.floor(fy));
    const tx = fx - i0;
    const ty = fy - j0;
    return (
      at(i0, j0) * (1 - tx) * (1 - ty) +
      at(i0 + 1, j0) * tx * (1 - ty) +
      at(i0, j0 + 1) * (1 - tx) * ty +
      at(i0 + 1, j0 + 1) * tx * ty
    );
  };
}
