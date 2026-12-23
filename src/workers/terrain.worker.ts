import { plantCover, type PlantSoundMaps } from '../world/sound-map';
import { RetryableError } from '../engine/queue';
import { getCachedMesh, getOsmRaw, putCachedMesh } from '../world/tile-cache';
import { partitionIndex, type DrawCells } from '../world/draw-cells';
import { groundEdgeTexture } from '../world/ground-transitions';
import { tileSizeMeters, type Tile } from '../world/geodesy';
import { buildTerrainMesh, terrainMeshBuffers, type TerrainTileBuffers } from '../world/terrain-mesher';
import { coarsePadInputs, osmRawKey, terrainMeshKey, type OsmTerrainSource } from '../world/osm-source';
import { loadTerrainInputs } from '../world/terrain-inputs';
import { isDefaultAreaStyles, LIVE_AREA_COLOUR_CACHE_SUFFIX, type AreaStyles } from '../world/area-styles';
import { isNeutralGrade, NEUTRAL_GRADE, type ColourGrade } from '../world/landsat-process';

export interface TileRequest {
  type: 'tile';
  id: number;
  tile: Tile;
  grid: number;
  /** For detailed tiles, the exact raw input used by the paired OSM mesh. */
  terrainSource?: OsmTerrainSource;
  /** Landsat colour correction (relief inspector); a graded mesh is neither read from nor written to the cache */
  grade?: ColourGrade;
  /** the area filters (area styles editor); not the defaults: the mesh is neither read from nor written to the cache */
  areaStyles?: AreaStyles;
  liveAreaColours?: boolean;
  drawLayout?: boolean;
}

export interface MeshResponse extends TerrainTileBuffers {
  cells?: DrawCells;
  plants?: PlantSoundMaps;
  type: 'mesh';
  id: number;
}

export interface ErrorResponse {
  type: 'error';
  id: number;
  retryable: boolean;
  message: string;
}

interface WorkerScope {
  onmessage: ((e: MessageEvent<TileRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const ctx = self as unknown as WorkerScope;

ctx.onmessage = async (e: MessageEvent<TileRequest>) => {
  const { id, tile, grid, liveAreaColours, terrainSource } = e.data;
  const grade = e.data.grade ?? NEUTRAL_GRADE;
  const areaStyles = e.data.areaStyles;
  const useCache = isNeutralGrade(grade) && (!areaStyles || isDefaultAreaStyles(areaStyles));
  try {
    // Detailed terrain shares the drape's raw input. Standalone and coarser requests
    // can still use locally cached OSM for pads and other ground features.
    const [raw, coarsePads] = await Promise.all([
      terrainSource !== undefined ? terrainSource
        : tile.z >= 12 ? getOsmRaw(osmRawKey(tile)).catch(() => undefined) : undefined,
      coarsePadInputs(tile),
    ]);
    const osmRaw = raw ?? undefined;
    // meshes flattened by our own tiles' aerodromes (M6) are kept apart from Overpass-flattened ones;
    // and a mesh is of the raw OSM that built it (its download time): once that has expired and was
    // fetched anew the OSM mesh is built from the new one, on a surface this mesh must share face for
    // face (a cached mesh of the old one left holes and overlaps along the roads and the water)
    const key = terrainMeshKey(tile, osmRaw) + (coarsePads?.cacheSuffix ?? '') + (liveAreaColours && osmRaw ? LIVE_AREA_COLOUR_CACHE_SUFFIX : '');
    const cached = useCache ? await getCachedMesh(key) : undefined;
    let res: MeshResponse;
    if (cached) {
      const { vertices, ramps, index, morph, cropRows, cropEdges, groundEdges, vegetation, slopeAspect, grassCount, nearCount, farCount, lodFirst, lodCount, shadowCount } = cached;
      res = { type: 'mesh', id, vertices, ramps, index, morph, cropRows, cropEdges, groundEdges, vegetation, slopeAspect, grassCount, nearCount, farCount, lodFirst, lodCount, shadowCount };
    } else {
      const inputs = await loadTerrainInputs(tile, grid, osmRaw, coarsePads);
      const mesh = buildTerrainMesh({ ...inputs, areaStyles, liveAreaColours });
      const buffers = terrainMeshBuffers(mesh, inputs.cover !== undefined);
      // A cache that cannot take it (the quota) fails no tile.
      if (useCache) await putCachedMesh({ key, ts: Date.now(), ...buffers }).catch((err) => console.warn(`[terrain] ${key} not cached: ${err}`));
      res = { type: 'mesh', id, ...buffers };
    }
    if (e.data.drawLayout) {
      if (res.groundEdges) res.groundEdges = groundEdgeTexture(res.groundEdges);
      if (res.index) {
        const shadow = res.index.byteLength / 4 - (res.shadowCount ?? 0);
        if (res.grassCount) {
          const planted = new Uint32Array(res.index, (shadow - res.grassCount) * 4, res.grassCount);
          res.plants = plantCover(tileSizeMeters(tile), res.vertices, planted, res.vegetation);
        }
        const cuts = [res.nearCount ?? 0, res.farCount ?? 0, res.lodFirst ?? 0, shadow - (res.grassCount ?? 0), shadow];
        res.cells = partitionIndex(res.vertices, res.index, tileSizeMeters(tile), cuts, res.morph);
      }
    }
    const { vertices, ramps, index, morph, cropRows, cropEdges, groundEdges, vegetation, slopeAspect, cells } = res;
    ctx.postMessage(res, [vertices, ramps, ...[index, morph, cropRows, cropEdges, groundEdges, vegetation, slopeAspect, cells?.buffer, res.plants?.grass?.buffer, res.plants?.woodland?.buffer].filter((b) => b !== undefined)]);
  } catch (err) {
    const res: ErrorResponse = {
      type: 'error',
      id,
      retryable: err instanceof RetryableError,
      message: err instanceof Error ? err.message : String(err),
    };
    ctx.postMessage(res);
  }
};
