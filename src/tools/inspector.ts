/** Inspect the game surface of one tile or experiment with its DEM and Landsat imagery. */
import { DETAIL_Z, gridForZoom, MAX_Z, MIN_Z } from '../world/chunks';
import { gridLatLon, tileCenter, tileForLatLon, tileSizeMeters, type Tile } from '../world/geodesy';
import { PRESETS, SOURCE } from './presets';
import { loadTileDem, demTileElev, type TileBorders } from '../world/terrain-source';
import { beltStepForZoom, buildTerrainTin, EPS_START, isSeaFace, latticeLocator, type TerrainTin, type TinDebug } from '../world/terrain-tin';
import { parseMapLink } from '../ui/map-links';
import { buildLUT, isMaterial, LAND_PALETTE, LIT_STEPS, nearestLand, paletteAt, rampIndex, rgbOf, type RGB } from '../engine/palette';
import { fetchLandsatTile, landsatSource, type RgbaImage } from '../world/landsat';
import { cleanLabels, colourBoundaries, faceColorByMode, LANDSAT_TUNING, neighbourTiles, processLandsat, stitch3x3, type ColourLine, type ProcessedLandsat } from '../world/landsat-process';
import { buildSurfaceTin, Z14_RELIEF } from '../world/surface-tin';
import { loadTerrainInputs } from '../world/terrain-inputs';
import { buildTerrainMesh, type TerrainMeshData } from '../world/terrain-mesher';
import { coarsePadInputs, OsmSource, osmRawKey } from '../world/osm-source';
import { getOsmRaw } from '../world/tile-cache';
import type { OsmMeshResponse, OsmErrorResponse, OsmRequest } from '../workers/osm.worker';
import { InspectorMap, type MapGeometry } from './inspector-map';
import { FLOATS_PER_CORNER, Inspector3d, type InspectorMesh } from './inspector-3d';

// ---------- data ----------

interface Dem {
  w: number;
  h: number;
  elev: Float32Array;
  min: number;
  max: number;
}

interface Built {
  tin: TerrainTin;
  dbg: TinDebug;
  ms: number;
  mesh?: TerrainMeshData;
  ramps?: Uint32Array;
  /** TIN height (water clamped) at every DEM pixel */
  atPx: Float32Array;
  locate: (u: number, v: number) => { tri: number; h: number } | null;
  flat: Uint8Array;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const num = (id: string) => {
  const v = parseFloat($<HTMLInputElement>(id).value);
  return Number.isFinite(v) ? v : undefined;
};

let tile: Tile = { z: 12, x: 0, y: 0 };
let dem: Dem | null = null;
let lattice: Float32Array | null = null;
let borders: TileBorders | null = null;
let grid = 32;
let built: Built | null = null;
let demImg: HTMLCanvasElement | null = null;
let errImg: HTMLCanvasElement | null = null;
let profileLine: [[number, number], [number, number]] | null = null;
let pointer: [number, number] | null = null; // CSS pixels relative to the map
/** Landsat: stitched 3×3 mosaic around the imagery tile, its processing, and per-face land palette colours */
let lsMosaic: RgbaImage | null = null;
let lsProc: ProcessedLandsat | null = null;
let lsImgs: Record<'ls-raw' | 'ls-blur' | 'ls-quant', HTMLCanvasElement> | null = null;
let lsFace: Int16Array | null = null;
/** colour boundaries after cleanup and simplification (lattice coords) */
let lsLines: ColourLine[] = [];
/** point from a pasted map link, marked on the map while its tile (or a neighbour) is shown */
let pin: { lat: number; lon: number } | null = null;

let inputs: Awaited<ReturnType<typeof loadTerrainInputs>> | null = null;
let revision = 0;
const osmSource = new OsmSource();
const gameMode = () => $<HTMLSelectElement>('mode').value === 'game';
const daylight = buildLUT(paletteAt(60));
function displayRgb(ramp: number): RGB {
  if (!isMaterial(ramp)) return rgbOf(ramp);
  const i = rampIndex(ramp, LIT_STEPS - 1) * 4;
  return [daylight[i], daylight[i + 1], daylight[i + 2]];
}

/** lattice coords of a lon/lat in the current tile (may fall outside [0, grid]) */
function toUV(lat: number, lon: number): [number, number] {
  const n = 2 ** tile.z;
  const s = Math.sin((Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180);
  const merc = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  return [(((lon + 180) / 360) * n - tile.x) * grid, (merc * n - tile.y) * grid];
}
const pinUV = (): [number, number] | null => {
  if (!pin) return null;
  const [u, v] = toUV(pin.lat, pin.lon);
  return u >= 0 && v >= 0 && u <= grid && v <= grid ? [u, v] : null;
};

function demOf(elev: Float32Array): Dem {
  const size = Math.round(Math.sqrt(elev.length));
  let min = Infinity, max = -Infinity;
  for (const e of elev) {
    min = Math.min(min, e);
    max = Math.max(max, e);
  }
  return { w: size, h: size, elev, min, max };
}

/** DEM bilinear at lattice coords (same pixel mapping as sampleDem, clamped to the tile) */
function demAt(u: number, v: number): number {
  const d = dem!;
  const fx = Math.max(0, Math.min(d.w - 1, (u / grid) * d.w - 0.5));
  const fy = Math.max(0, Math.min(d.h - 1, (v / grid) * d.h - 0.5));
  const x0 = Math.min(d.w - 2, Math.floor(fx)), y0 = Math.min(d.h - 2, Math.floor(fy));
  const tx = fx - x0, ty = fy - y0;
  const e = (x: number, y: number) => d.elev[y * d.w + x];
  return e(x0, y0) * (1 - tx) * (1 - ty) + e(x0 + 1, y0) * tx * (1 - ty) + e(x0, y0 + 1) * (1 - tx) * ty + e(x0 + 1, y0 + 1) * tx * ty;
}

function latticeAt(u: number, v: number): number {
  const side = grid + 1;
  const fx = Math.max(0, Math.min(grid, u)), fy = Math.max(0, Math.min(grid, v));
  const i = Math.min(grid - 1, Math.floor(fx)), j = Math.min(grid - 1, Math.floor(fy));
  const tx = fx - i, ty = fy - j;
  const h = lattice!;
  return (
    h[j * side + i] * (1 - tx) * (1 - ty) + h[j * side + i + 1] * tx * (1 - ty) + h[(j + 1) * side + i] * (1 - tx) * ty + h[(j + 1) * side + i + 1] * tx * ty
  );
}

function bary(tin: TerrainTin, ti: number, u: number, v: number): [number, number, number] | null {
  const t = tin.tris[ti];
  const ax = tin.vx[t.a], ay = tin.vy[t.a];
  const d = (tin.vx[t.b] - ax) * (tin.vy[t.c] - ay) - (tin.vx[t.c] - ax) * (tin.vy[t.b] - ay);
  if (d === 0) return null;
  const w1 = ((u - ax) * (tin.vy[t.c] - ay) - (tin.vx[t.c] - ax) * (v - ay)) / d;
  const w2 = ((tin.vx[t.b] - ax) * (v - ay) - (u - ax) * (tin.vy[t.b] - ay)) / d;
  return [1 - w1 - w2, w1, w2];
}

function build(): void {
  if (!lattice || !dem) return;
  const dbg: TinDebug = {};
  const t0 = performance.now();
  const tin = inputs ? buildSurfaceTin(tile, grid, lattice, { ...inputs, debug: dbg }) : buildTerrainTin(tile, grid, lattice, {
    step: num('step'),
    eps: num('eps'),
    inscribed: $<HTMLInputElement>('inscribed').checked,
    borders: borders ?? undefined,
    debug: dbg,
    colour: lsProc && $<HTMLInputElement>('lsMesh').checked
      ? { label: lsProc.quantized.index, size: lsProc.quantized.image.width, maxDh: num('lsMaxDh') }
      : undefined,
    colourLines: lsProc && $<HTMLInputElement>('lsEdges').checked
      ? { lines: lsLines, maxVerts: num('lsMaxVerts') }
      : undefined,
  });
  const ramps = inputs ? new Uint32Array(tin.tris.length) : undefined;
  const mesh = inputs ? buildTerrainMesh({ ...inputs, surface: tin, faceRamps: ramps }) : undefined;
  const ms = performance.now() - t0;
  const hv = tin.vh.map((h) => Math.max(h, 0));
  const flat = new Uint8Array(tin.tris.length);
  // flat = all three corners at one height on land; flat water at 0 m is what the sea should be
  tin.tris.forEach((t, k) => (flat[k] = tin.vh[t.a] === tin.vh[t.b] && tin.vh[t.b] === tin.vh[t.c] && tin.vh[t.a] > 0 ? 1 : 0));

  // TIN raster at DEM pixel centres
  const d = dem;
  const atPx = new Float32Array(d.w * d.h).fill(NaN);
  const sx = d.w / grid, sy = d.h / grid;
  tin.tris.forEach((t, ti) => {
    const xs = [tin.vx[t.a], tin.vx[t.b], tin.vx[t.c]], ys = [tin.vy[t.a], tin.vy[t.b], tin.vy[t.c]];
    const x0 = Math.max(0, Math.floor(Math.min(...xs) * sx)), x1 = Math.min(d.w - 1, Math.ceil(Math.max(...xs) * sx));
    const y0 = Math.max(0, Math.floor(Math.min(...ys) * sy)), y1 = Math.min(d.h - 1, Math.ceil(Math.max(...ys) * sy));
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const w = bary(tin, ti, (px + 0.5) / sx, (py + 0.5) / sy);
        if (!w || w[0] < -1e-9 || w[1] < -1e-9 || w[2] < -1e-9) continue;
        atPx[py * d.w + px] = hv[t.a] * w[0] + hv[t.b] * w[1] + hv[t.c] * w[2];
      }
    }
  });

  const find = latticeLocator(tin, grid);
  const locate = (u: number, v: number) => {
    const hit = find(u, v);
    if (!hit) return null;
    const { tri, w } = hit;
    const t = tin.tris[tri];
    return { tri, h: hv[t.a] * w[0] + hv[t.b] * w[1] + hv[t.c] * w[2] };
  };

  built = { tin, dbg, ms, atPx, locate, flat, mesh, ramps };
  errImg = makeErrImage();
  colourFaces();
  renderStats();
  drawAll();
}

// ---------- colours ----------

const STOPS: Array<[number, [number, number, number]]> = [
  [0, [46, 94, 56]],
  [0.3, [110, 145, 62]],
  [0.55, [180, 165, 108]],
  [0.8, [140, 112, 86]],
  [1, [242, 242, 242]],
];
function hyps(h: number): [number, number, number] {
  if (h <= 0) return [44, 79, 124];
  const d = dem!;
  const t = Math.max(0, Math.min(1, (h - Math.max(d.min, 0)) / Math.max(1, d.max - Math.max(d.min, 0))));
  for (let k = 1; k < STOPS.length; k++) {
    if (t <= STOPS[k][0]) {
      const [t0, c0] = STOPS[k - 1], [t1, c1] = STOPS[k];
      const f = (t - t0) / (t1 - t0);
      return [0, 1, 2].map((i) => c0[i] + (c1[i] - c0[i]) * f) as [number, number, number];
    }
  }
  return STOPS[STOPS.length - 1][1];
}
const rgb = (c: RGB, k = 1) => `rgb(${(c[0] * k) | 0},${(c[1] * k) | 0},${(c[2] * k) | 0})`;
/** Lambert shade for a surface normal (nx, ny up, nz), light from the north-west */
function shade(nx: number, ny: number, nz: number): number {
  const l = [-0.5, 0.75, -0.43];
  const len = Math.hypot(nx, ny, nz) || 1;
  return 0.35 + 0.65 * Math.max(0, (nx * l[0] + ny * l[1] + nz * l[2]) / len);
}

function makeDemImage(): HTMLCanvasElement {
  const d = dem!;
  const c = document.createElement('canvas');
  c.width = d.w;
  c.height = d.h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(d.w, d.h);
  const pm = tileSizeMeters(tile) / d.w;
  const e = (x: number, y: number) => Math.max(0, d.elev[Math.max(0, Math.min(d.h - 1, y)) * d.w + Math.max(0, Math.min(d.w - 1, x))]);
  for (let y = 0; y < d.h; y++) {
    for (let x = 0; x < d.w; x++) {
      const dx = (e(x + 1, y) - e(x - 1, y)) / (2 * pm), dz = (e(x, y + 1) - e(x, y - 1)) / (2 * pm);
      const s = shade(-dx, 1, -dz);
      const col = hyps(d.elev[y * d.w + x]);
      const o = (y * d.w + x) * 4;
      img.data[o] = col[0] * s;
      img.data[o + 1] = col[1] * s;
      img.data[o + 2] = col[2] * s;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function makeErrImage(): HTMLCanvasElement {
  const d = dem!, b = built!;
  const c = document.createElement('canvas');
  c.width = d.w;
  c.height = d.h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(d.w, d.h);
  const scale = b.dbg.step ?? 50;
  for (let k = 0; k < d.w * d.h; k++) {
    const t = b.atPx[k];
    const o = k * 4;
    if (Number.isNaN(t)) {
      img.data[o + 3] = 0;
      continue;
    }
    const e = Math.max(-1, Math.min(1, (t - Math.max(0, d.elev[k])) / scale));
    // blue: TIN below the DEM, red: above
    img.data[o] = e > 0 ? 235 : 235 + e * 200;
    img.data[o + 1] = 235 - Math.abs(e) * 190;
    img.data[o + 2] = e < 0 ? 235 : 235 - e * 200;
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// ---------- stats ----------

function renderStats(): void {
  const b = built!, d = dem!, tin = b.tin;
  let se = 0, n = 0, maxE = 0, bias = 0;
  for (let k = 0; k < d.w * d.h; k++) {
    if (Number.isNaN(b.atPx[k])) continue;
    const e = b.atPx[k] - Math.max(0, d.elev[k]);
    se += e * e;
    bias += e;
    maxE = Math.max(maxE, Math.abs(e));
    n++;
  }
  let sl = 0, nl = 0, maxL = 0;
  for (let j = 0; j <= grid; j++) {
    for (let i = 0; i <= grid; i++) {
      const r = b.locate(i, j);
      if (!r) continue;
      const e = r.h - Math.max(0, lattice![j * (grid + 1) + i]);
      sl += e * e;
      maxL = Math.max(maxL, Math.abs(e));
      nl++;
    }
  }
  const rawPts = (b.dbg.raw ?? []).reduce((s, l) => s + l.pts.length, 0);
  const levels = new Set((b.dbg.raw ?? []).map((l) => l.level)).size;
  const flats = b.flat.reduce((s, v) => s + v, 0);
  const base = num('step');
  const f = (x: number) => x.toFixed(1);
  $('stats').innerHTML = [
    `DEM ${d.w}×${d.h} px, ${f(tileSizeMeters(tile) / d.w)} м/px`,
    `высоты ${f(d.min)} … ${f(d.max)} м`,
    `решётка ${grid}×${grid}, ${f(tileSizeMeters(tile) / grid)} м/ячейка`,
    ``,
    `шаг пояса ${b.dbg.step} м${b.dbg.step !== base ? ' (поднят бюджетом)' : ''}`,
    `eps ${f(b.dbg.eps ?? 0)} ячеек, уровней ${levels}`,
    ...(inputs && tile.z === DETAIL_Z ? [`допуск базового рельефа ${Z14_RELIEF.reliefTol} м, границы ${Z14_RELIEF.borderTol} м`] : []),
    `изолиний ${(b.dbg.raw ?? []).length}, сырых точек ${rawPts}`,
    `вершин ${tin.vx.length}, на границе ${b.dbg.borderVerts ?? 0}`,
    ...(b.dbg.inscribedMoved !== undefined
      ? [`внутрь грунта: сдвинуто вершин ${b.dbg.inscribedMoved}, возвращено ${b.dbg.inscribedReverted} (сдвиг пересекал соседей)`]
      : []),
    `треугольников ${tin.tris.length}, плоских ${flats}`,
    `рёбер-ограничений ${(b.dbg.constraints ?? []).length}` +
      (b.dbg.missing ? `, <span class="err">не вставлено ${b.dbg.missing}</span>` : ', все вставлены'),
    `сборка ${f(b.ms)} мс`,
    ``,
    `TIN − DEM: rms ${f(Math.sqrt(se / n))}, max ${f(maxE)}, смещение ${f(bias / n)} м`,
    `TIN − решётка: rms ${f(Math.sqrt(sl / nl))}, max ${f(maxL)} м`,
  ].join('\n');
}

// ---------- canvases ----------

function resizeCanvas(c: HTMLCanvasElement): number {
  const r = c.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return dpr;
}

function fitCanvas(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const dpr = resizeCanvas(c);
  const ctx = c.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

// map view: screen = (u * s + ox, v * s + oy), CSS pixels
const view = { s: 0, ox: 0, oy: 0 };
function fitView(): void {
  const r = $('map').getBoundingClientRect();
  view.s = (Math.min(r.width, r.height) * 0.92) / grid;
  view.ox = (r.width - grid * view.s) / 2;
  view.oy = (r.height - grid * view.s) / 2;
}
const toScr = (u: number, v: number): [number, number] => [u * view.s + view.ox, v * view.s + view.oy];
const toLat = (x: number, y: number): [number, number] => [(x - view.ox) / view.s, (y - view.oy) / view.s];
const layer = (name: string) => document.querySelector<HTMLInputElement>(`[data-layer=${name}]`)!.checked;

let mapView: InspectorMap | null = null;
let mapContextLost = false;
let mapMeshes: ReturnType<typeof prepareMap> | null = null;
let mapSource: Built | null = null;
let mapLines: ColourLine[] | null = null;
let mapFill = '';
let mapFaceColours: Int16Array | null = null;

function prepareMap(renderer: InspectorMap, b: Built) {
  const { tin, dbg, flat } = b;
  const { vx, vy, tris } = tin;
  const coords = new Float32Array(tris.length * 6);
  const flats: number[] = [];
  tris.forEach(({ a, b, c }, ti) => {
    const i = ti * 6;
    coords[i] = vx[a];
    coords[i + 1] = vy[a];
    coords[i + 2] = vx[b];
    coords[i + 3] = vy[b];
    coords[i + 4] = vx[c];
    coords[i + 5] = vy[c];
    if (flat[ti]) flats.push(vx[a], vy[a], vx[b], vy[b], vx[c], vy[c]);
  });
  const constraints: number[] = [], rim: number[] = [];
  const onRim = (q: number) => q === 0 || q === grid;
  for (const [a, b] of dbg.constraints ?? []) {
    const outer = (vx[a] === vx[b] && onRim(vx[a])) || (vy[a] === vy[b] && onRim(vy[a]));
    (outer ? rim : constraints).push(vx[a], vy[a], vx[b], vy[b]);
  }
  const latticePoints = new Float32Array(2 * (grid + 1) ** 2);
  let offset = 0;
  for (let j = 0; j <= grid; j++) for (let i = 0; i <= grid; i++) {
    latticePoints[offset++] = i;
    latticePoints[offset++] = j;
  }
  const borderVerts = dbg.borderVerts ?? 0;
  const vertices = new Float32Array(vx.length * 2);
  for (let k = 0; k < vx.length; k++) {
    vertices[k * 2] = vx[k];
    vertices[k * 2 + 1] = vy[k];
  }
  return {
    surface: renderer.geometry('triangles', coords),
    flat: renderer.geometry('triangles', new Float32Array(flats)),
    frame: renderer.geometry('lines', new Float32Array([0, 0, grid, 0, grid, 0, grid, grid, grid, grid, 0, grid, 0, grid, 0, 0])),
    lattice: renderer.geometry('points', latticePoints),
    raw: mapLineGeometry(renderer, dbg.raw ?? []),
    constraints: renderer.geometry('lines', new Float32Array(constraints)),
    rim: renderer.geometry('lines', new Float32Array(rim)),
    verts: renderer.geometry('points', vertices.subarray(borderVerts * 2)),
    border: renderer.geometry('points', vertices.subarray(0, borderVerts * 2)),
    landsat: mapLineGeometry(renderer, lsLines),
  };
}

function mapLineGeometry(renderer: InspectorMap, lines: Array<{ pts: Array<{ x: number; y: number }>; closed?: boolean }>): MapGeometry {
  const coords: number[] = [];
  for (const { pts, closed } of lines) {
    for (let i = 1; i < pts.length; i++) coords.push(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y);
    if (closed && pts.length > 1) coords.push(pts[pts.length - 1].x, pts[pts.length - 1].y, pts[0].x, pts[0].y);
  }
  return renderer.geometry('lines', new Float32Array(coords));
}

function mapTint(fill: string, b: Built): ((ti: number) => RGB) | null {
  if (fill === 'game' && b.ramps) return ti => displayRgb(b.ramps![ti]);
  if (fill === 'ls-faces' && lsFace) return ti => landsatColour(lsFace![ti]);
  if (fill !== 'tinshade' && fill !== 'belts') return null;
  const { vx, vy, vh, tris } = b.tin;
  const metres = tileSizeMeters(tile) / grid;
  const step = b.dbg.step ?? 50;
  const scale = ([r, g, b]: RGB, factor: number): RGB => [r * factor, g * factor, b * factor];
  return ti => {
    const { a, b, c } = tris[ti];
    const ha = Math.max(0, vh[a]), hb = Math.max(0, vh[b]), hc = Math.max(0, vh[c]);
    if (fill === 'belts') {
      const belt = Math.floor(Math.min(ha, hb, hc) / step + 1e-6);
      return scale(hyps((belt + 0.5) * step), belt % 2 ? 0.8 : 1.05);
    }
    const x1 = (vx[b] - vx[a]) * metres, y1 = hb - ha, z1 = (vy[b] - vy[a]) * metres;
    const x2 = (vx[c] - vx[a]) * metres, y2 = hc - ha, z2 = (vy[c] - vy[a]) * metres;
    let nx = y1 * z2 - z1 * y2, ny = z1 * x2 - x1 * z2, nz = x1 * y2 - y1 * x2;
    if (ny < 0) [nx, ny, nz] = [-nx, -ny, -nz];
    const light = shade(nx, ny, nz);
    return scale(hyps((ha + hb + hc) / 3), light);
  };
}

function drawMap(): void {
  if (mapContextLost) return;
  if (!mapView) {
    drawMapCanvas();
    return;
  }
  const dpr = resizeCanvas($<HTMLCanvasElement>('map'));
  const renderer = mapView;
  const fill = $<HTMLSelectElement>('fill').value;
  const image = fill === 'dem' ? demImg : fill === 'error' ? errImg
    : fill === 'ls-raw' || fill === 'ls-blur' || fill === 'ls-quant' ? lsImgs?.[fill] : null;
  renderer.begin(view, dpr, grid, built ? image ?? undefined : undefined);
  if (built !== mapSource) {
    if (mapMeshes) Object.values(mapMeshes).forEach(mesh => renderer.delete(mesh));
    mapMeshes = built ? prepareMap(renderer, built) : null;
    mapSource = built;
    mapFill = '';
    mapLines = lsLines;
  }
  if (!mapMeshes || !built) return;
  if (mapLines !== lsLines) {
    renderer.delete(mapMeshes.landsat);
    mapMeshes.landsat = mapLineGeometry(renderer, lsLines);
    mapLines = lsLines;
  }
  const shapes = mapMeshes;
  const landsat = fill === 'ls-faces' ? lsFace : null;
  const coloured = fill === 'tinshade' || fill === 'belts' || (fill === 'game' && built.ramps) || landsat;
  if (coloured) {
    if (fill !== mapFill || mapFaceColours !== landsat) {
      const tint = mapTint(fill, built)!;
      const colours = new Uint8ClampedArray(built.tin.tris.length * 9);
      for (let i = 0; i < built.tin.tris.length; i++) {
        const rgb = tint(i);
        for (let j = 0; j < 3; j++) colours.set(rgb, i * 9 + j * 3);
      }
      renderer.colourGeometry(shapes.surface, colours);
      mapFill = fill;
      mapFaceColours = landsat;
    }
    renderer.draw(shapes.surface, [0, 0, 0, -1]);
  }
  renderer.draw(shapes.frame, [58 / 255, 66 / 255, 80 / 255, 1]);
  if (layer('lattice')) renderer.draw(shapes.lattice, [1, 1, 1, 0.45], Math.max(1, Math.min(2.5, view.s / 8)));
  if (layer('flat')) renderer.draw(shapes.flat, [1, 77 / 255, 109 / 255, 0.45]);
  if (layer('raw')) renderer.draw(shapes.raw, [20 / 255, 20 / 255, 20 / 255, 0.55]);
  if (layer('edges')) renderer.draw(shapes.surface, [1, 1, 1, 0.55], 0.7, 'wire');
  if (layer('constraints')) {
    renderer.draw(shapes.constraints, [240 / 255, 181 / 255, 74 / 255, 1], 2);
    renderer.draw(shapes.rim, [79 / 255, 195 / 255, 217 / 255, 1], 2);
  }
  if (layer('verts')) {
    renderer.draw(shapes.verts, [240 / 255, 181 / 255, 74 / 255, 1], 5, 'circle');
    renderer.draw(shapes.border, [79 / 255, 195 / 255, 217 / 255, 1], 5, 'circle');
  }
  if (layer('lsLines')) renderer.draw(shapes.landsat, [1, 140 / 255, 26 / 255, 1], 1.5);
}

function initMap(canvas: HTMLCanvasElement): void {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) return;
  const restore = () => {
    mapView = new InspectorMap(gl);
    mapContextLost = false;
    mapMeshes = null;
    mapSource = null;
    redraw(drawMap);
  };
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    mapContextLost = true;
  });
  canvas.addEventListener('webglcontextrestored', restore);
  restore();
}

function drawMapCanvas(): void {
  const c = $<HTMLCanvasElement>('map');
  const ctx = fitCanvas(c);
  const r = c.getBoundingClientRect();
  ctx.fillStyle = '#0c0e12';
  ctx.fillRect(0, 0, r.width, r.height);
  if (!built || !dem) return;
  const { tin, dbg, flat } = built;
  const fill = $<HTMLSelectElement>('fill').value;
  const tri = (ti: number) => {
    const t = tin.tris[ti];
    ctx.beginPath();
    for (const k of [t.a, t.b, t.c]) ctx.lineTo(...toScr(tin.vx[k], tin.vy[k]));
    ctx.closePath();
  };
  const pxImage = (img: HTMLCanvasElement) => {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, ...toScr(0, 0), grid * view.s, grid * view.s);
  };

  if (fill === 'dem' && demImg) pxImage(demImg);
  if ((fill === 'ls-raw' || fill === 'ls-blur' || fill === 'ls-quant') && lsImgs) {
    // the imagery crop covers exactly [0, grid]²
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(lsImgs[fill], ...toScr(0, 0), grid * view.s, grid * view.s);
  }
  if (fill === 'error' && errImg) pxImage(errImg);
  const tint = mapTint(fill, built);
  if (tint) {
    ctx.lineWidth = 0.6;
    tin.tris.forEach((_, ti) => {
      ctx.fillStyle = rgb(tint(ti));
      tri(ti);
      ctx.fill();
      ctx.strokeStyle = ctx.fillStyle;
      ctx.stroke();
    });
  }

  // tile frame
  ctx.strokeStyle = '#3a4250';
  ctx.lineWidth = 1;
  ctx.strokeRect(...toScr(0, 0), grid * view.s, grid * view.s);

  if (layer('lattice')) {
    ctx.fillStyle = 'rgba(255,255,255,.45)';
    const rad = Math.max(1, Math.min(2.5, view.s / 8));
    for (let j = 0; j <= grid; j++) for (let i = 0; i <= grid; i++) {
      const [x, y] = toScr(i, j);
      ctx.fillRect(x - rad / 2, y - rad / 2, rad, rad);
    }
  }
  if (layer('flat')) {
    ctx.fillStyle = 'rgba(255,77,109,.45)';
    flat.forEach((f, ti) => {
      if (!f) return;
      tri(ti);
      ctx.fill();
    });
  }
  if (layer('raw')) {
    ctx.strokeStyle = 'rgba(20,20,20,.55)';
    ctx.lineWidth = 1;
    for (const l of dbg.raw ?? []) {
      ctx.beginPath();
      for (const p of l.pts) ctx.lineTo(...toScr(p.x, p.y));
      if (l.closed) ctx.closePath();
      ctx.stroke();
    }
  }
  if (layer('edges')) {
    ctx.strokeStyle = 'rgba(255,255,255,.55)';
    ctx.lineWidth = 0.7;
    const count = tin.tris.length;
    for (let first = 0; first < count; first += 256) {
      ctx.beginPath();
      for (let ti = first; ti < Math.min(count, first + 256); ti++) {
        const { a, b, c } = tin.tris[ti];
        ctx.moveTo(...toScr(tin.vx[a], tin.vy[a]));
        ctx.lineTo(...toScr(tin.vx[b], tin.vy[b]));
        ctx.lineTo(...toScr(tin.vx[c], tin.vy[c]));
        ctx.closePath();
      }
      ctx.stroke();
    }
  }
  if (layer('constraints')) {
    const rim = (q: number) => q === 0 || q === grid;
    ctx.lineWidth = 2;
    for (const [a, b] of dbg.constraints ?? []) {
      const onEdge = (tin.vx[a] === tin.vx[b] && rim(tin.vx[a])) || (tin.vy[a] === tin.vy[b] && rim(tin.vy[a]));
      ctx.strokeStyle = onEdge ? '#4fc3d9' : '#f0b54a';
      ctx.beginPath();
      ctx.moveTo(...toScr(tin.vx[a], tin.vy[a]));
      ctx.lineTo(...toScr(tin.vx[b], tin.vy[b]));
      ctx.stroke();
    }
  }
  if (layer('verts')) {
    const nb = dbg.borderVerts ?? 0;
    for (let k = 0; k < tin.vx.length; k++) {
      ctx.fillStyle = k < nb ? '#4fc3d9' : '#f0b54a';
      const [x, y] = toScr(tin.vx[k], tin.vy[k]);
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (layer('lsLines') && lsLines.length) {
    ctx.strokeStyle = '#ff8c1a';
    ctx.lineWidth = 1.5;
    for (const l of lsLines) {
      ctx.beginPath();
      for (const p of l.pts) ctx.lineTo(...toScr(p.x, p.y));
      ctx.stroke();
    }
  }
}

function drawProfileLine(): void {
  const marker = document.querySelector<SVGGElement>('#mapPin')!;
  const p = built && pinUV();
  if (p) {
    const [x, y] = toScr(...p);
    marker.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
  }
  marker.style.display = p ? '' : 'none';
  const line = document.querySelector<SVGLineElement>('#profileLine')!;
  line.style.display = profileLine && built && dem ? '' : 'none';
  if (!profileLine) return;
  const [start, end] = profileLine;
  [line.x1.baseVal.value, line.y1.baseVal.value] = toScr(...start);
  [line.x2.baseVal.value, line.y2.baseVal.value] = toScr(...end);
}

function renderHover(): void {
  const el = $('hover');
  const face = document.getElementById('hoverFace')!;
  const hover = pointer && toLat(...pointer);
  if (!hover || !built || !dem || hover.some(v => v < 0 || v > grid)) {
    face.removeAttribute('points');
    el.style.display = 'none';
    return;
  }
  const [u, v] = hover;
  el.style.display = '';
  const ll = gridLatLon(tile, u, v, grid);
  const dh = demAt(u, v), lh = latticeAt(u, v);
  const r = built.locate(u, v);
  const tin = built.tin;
  let tri = '';
  if (r) {
    const t = tin.tris[r.tri];
    face.setAttribute('points', [t.a, t.b, t.c].map(k => toScr(tin.vx[k], tin.vy[k]).join(',')).join(' '));
    tri = `\nтреугольник #${r.tri}: ${[t.a, t.b, t.c].map((k) => `${k}@${tin.vh[k].toFixed(0)}`).join(' ')}${built.flat[r.tri] ? ' (плоский)' : ''}`;
  } else {
    face.removeAttribute('points');
  }
  el.innerHTML = `<pre>u ${u.toFixed(2)}  v ${v.toFixed(2)}   ${ll.lat.toFixed(5)}, ${ll.lon.toFixed(5)}
DEM ${dh.toFixed(1)}  решётка ${lh.toFixed(1)}  TIN ${r ? r.h.toFixed(1) : '—'}  Δ ${r ? (r.h - Math.max(0, dh)).toFixed(1) : '—'} м${tri}${lsHover(u, v, r?.tri)}</pre>`;
}

function lsHover(u: number, v: number, ti?: number): string {
  if (!lsProc) return '';
  const size = lsProc.raw.width;
  const i = Math.max(0, Math.min(size - 1, Math.floor((u / grid) * size)));
  const j = Math.max(0, Math.min(size - 1, Math.floor((v / grid) * size)));
  const o = (j * size + i) * 4;
  const px = (img: RgbaImage) => `${img.data[o]},${img.data[o + 1]},${img.data[o + 2]}`;
  const q = lsProc.quantized.index[j * size + i];
  const face = ti !== undefined && lsFace ? (lsFace[ti] < 0 ? 'вода' : `цвет ${lsFace[ti]}`) : '—';
  return `\nLandsat ${px(lsProc.raw)} → размыт ${px(lsProc.blurred)} → палитра ${q}; грань: ${face}`;
}

// ---------- profile ----------

function drawProfile(): void {
  const c = $<HTMLCanvasElement>('profile');
  const ctx = fitCanvas(c);
  const r = c.getBoundingClientRect();
  ctx.fillStyle = '#0c0e12';
  ctx.fillRect(0, 0, r.width, r.height);
  if (!built || !dem || !profileLine) return;
  const [[u0, v0], [u1, v1]] = profileLine;
  const N = 400;
  const len = (Math.hypot(u1 - u0, v1 - v0) / grid) * tileSizeMeters(tile);
  const series = { dem: [] as number[], lat: [] as number[], tin: [] as number[] };
  for (let k = 0; k <= N; k++) {
    const u = u0 + ((u1 - u0) * k) / N, v = v0 + ((v1 - v0) * k) / N;
    series.dem.push(Math.max(0, demAt(u, v)));
    series.lat.push(Math.max(0, latticeAt(u, v)));
    series.tin.push(built.locate(u, v)?.h ?? NaN);
  }
  const all = [...series.dem, ...series.lat, ...series.tin].filter(Number.isFinite);
  let lo = Math.min(...all), hi = Math.max(...all);
  const pad = Math.max(10, (hi - lo) * 0.08);
  lo -= pad;
  hi += pad;
  const L = 52, R = 10, T = 24, B = 26;
  const W = r.width - L - R, H = r.height - T - B;
  const X = (k: number) => L + (k / N) * W;
  const Y = (h: number) => T + (1 - (h - lo) / (hi - lo)) * H;

  // belt levels
  const step = built.dbg.step ?? 50;
  ctx.font = '10px ui-monospace, monospace';
  ctx.textAlign = 'right';
  for (let h = Math.ceil(lo / step) * step; h <= hi; h += step) {
    ctx.strokeStyle = 'rgba(240,181,74,.18)';
    ctx.beginPath();
    ctx.moveTo(L, Y(h));
    ctx.lineTo(L + W, Y(h));
    ctx.stroke();
    ctx.fillStyle = '#8a93a0';
    ctx.fillText(String(h), L - 4, Y(h) + 3);
  }
  const line = (s: number[], col: string, w: number) => {
    ctx.strokeStyle = col;
    ctx.lineWidth = w;
    ctx.beginPath();
    let pen = false;
    s.forEach((h, k) => {
      if (!Number.isFinite(h)) {
        pen = false;
        return;
      }
      if (pen) ctx.lineTo(X(k), Y(h));
      else ctx.moveTo(X(k), Y(h));
      pen = true;
    });
    ctx.stroke();
  };
  line(series.dem, '#8fd18f', 1);
  line(series.lat, '#6aa7ff', 1);
  line(series.tin, '#ffffff', 2);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#8a93a0';
  ctx.fillText(`0 м`, L, r.height - 8);
  ctx.textAlign = 'right';
  ctx.fillText(`${len.toFixed(0)} м`, L + W, r.height - 8);
  ctx.textAlign = 'left';
  const legend: Array<[string, string]> = [['#8fd18f', 'DEM'], ['#6aa7ff', 'решётка'], ['#ffffff', 'TIN'], ['rgba(240,181,74,.6)', `уровни ×${step} м`]];
  let lx = L + 70;
  for (const [col, name] of legend) {
    ctx.fillStyle = col;
    ctx.fillRect(lx, 10, 10, 3);
    ctx.fillStyle = '#d6dbe2';
    ctx.fillText(name, lx + 14, 15);
    lx += ctx.measureText(name).width + 30;
  }
}

// ---------- 3D ----------

const cam = { yaw: -0.6, pitch: 0.75, zoom: 1 };

interface IndexedSurface {
  vertices: Float32Array;
  ramps: Uint32Array;
  index: Uint32Array;
  medium: Uint32Array;
}
let osmMeshes: IndexedSurface[] | null = null;
let osmWorker: Worker | null = null;
let view3d: Inspector3d | null = null;
let uploaded: { surface: string; source: Built | IndexedSurface[] | null; landsat: Int16Array | null; faces: number } | null = null;

function clearOsmMesh(): void {
  osmWorker?.terminate();
  osmWorker = null;
  osmMeshes = null;
}

function updateMeshOptions(): void {
  const select = $<HTMLSelectElement>('surf3d');
  for (const option of select.options) {
    option.disabled = (['shadow', 'far'].includes(option.value) && !gameMode()) ||
      (option.value.startsWith('osm-') && !inputs?.cover);
  }
  if (select.selectedOptions[0].disabled) select.value = 'tin';
}

/** Ask the same worker as the simulator for the uploaded indices, including its full-index fallback. */
function selectMesh(): void {
  const surf = $<HTMLSelectElement>('surf3d').value;
  $('meshInfo').textContent = '';
  if (surf.startsWith('osm-') && !osmMeshes && !osmWorker && inputs?.cover) {
    const worker = new Worker(new URL('../workers/osm.worker.ts', import.meta.url), { type: 'module' });
    osmWorker = worker;
    $('meshInfo').textContent = 'Загрузка сетки OSM…';
    const finish = (error?: string) => {
      worker.terminate();
      if (osmWorker !== worker) return;
      osmWorker = null;
      if ($<HTMLSelectElement>('surf3d').value.startsWith('osm-')) $('meshInfo').textContent = error ?? '';
      redraw(drawView3d);
    };
    worker.onerror = (e) => finish(e.message);
    type SurfaceReply = OsmMeshResponse & { midIndex?: ArrayBuffer; rMidIndex?: ArrayBuffer };
    worker.onmessage = (e: MessageEvent<SurfaceReply | OsmErrorResponse>) => {
      if (osmWorker !== worker) return;
      const m = e.data;
      if (m.type === 'error') return finish(m.message);
      const surface = (verts: ArrayBuffer, ramps: ArrayBuffer, index: ArrayBuffer, mid?: ArrayBuffer): IndexedSurface => ({
        vertices: new Float32Array(verts), ramps: new Uint32Array(ramps), index: new Uint32Array(index),
        medium: mid ? new Uint32Array(mid) : new Uint32Array(),
      });
      osmMeshes = [surface(m.vertices, m.ramps, m.index, m.midIndex),
        surface(m.rVertices, m.rRamps, m.rIndex, m.rMidIndex), surface(m.wVertices, m.wRamps, m.wIndex)];
      finish();
    };
    worker.postMessage({ type: 'osm', tile, detail: 'full', id: 1 } satisfies OsmRequest);
  }
  redraw(drawView3d);
}

function prepareViewMesh(surf: string, built: Built, dem: Dem, osm: IndexedSurface[] | null, landsat: Int16Array | null): InspectorMesh {
  const size = tileSizeMeters(tile);
  const centreHeight = (Math.max(0, dem.min) + dem.max) / (2 * size);
  const wire = surf !== 'dem' && surf !== 'lattice';
  const n = surf === 'dem' ? 64 : grid;
  const terrain = (surf === 'shadow' || surf === 'far') ? built.mesh : undefined;
  const shadow = surf === 'shadow' ? terrain?.shadowCorners : undefined;
  const lodCount = surf === 'far' ? terrain?.lodCount : undefined;
  const terrainCount = shadow?.length ?? (lodCount || (terrain?.farCount ?? terrain?.vertexCount ?? 0));
  const medium = surf === 'osm-mid';
  const indexOf = (surface: IndexedSurface) => medium && surface.medium.length ? surface.medium : surface.index;
  const count = osm ? osm.reduce((sum, surface) => sum + indexOf(surface).length, 0)
    : terrain ? terrainCount : surf === 'tin' ? built.tin.tris.length * 3 : n * n * 6;
  const vertices = new Float32Array(count * FLOATS_PER_CORNER);
  let offset = 0;
  let heightRadius = 0, horizontalRadiusSq = 0;
  const corner = (x: number, h: number, z: number) => {
    const y = h / size;
    vertices[offset] = x;
    vertices[offset + 1] = y;
    vertices[offset + 2] = z;
    offset += FLOATS_PER_CORNER;
    heightRadius = Math.max(heightRadius, Math.abs(y - centreHeight));
    horizontalRadiusSq = Math.max(horizontalRadiusSq, x * x + z * z);
  };
  const paint = ([r, g, blue]: RGB) => {
    for (let c = offset - 3 * FLOATS_PER_CORNER; c < offset; c += FLOATS_PER_CORNER) {
      vertices[c + 3] = r / 255;
      vertices[c + 4] = g / 255;
      vertices[c + 5] = blue / 255;
    }
  };
  const append = (coords: Float32Array, ramps: Uint32Array, first: number, count: number, index?: Uint32Array) => {
    for (let i = first; i < first + count; i += 3) {
      let k = 0;
      for (let j = i; j < i + 3; j++) {
        k = index ? index[j] : j;
        corner(coords[k * 6] / size, coords[k * 6 + 1], coords[k * 6 + 2] / size);
      }
      paint(displayRgb(ramps[k]));
    }
  };

  if (osm) {
    for (const surface of osm) {
      const indices = indexOf(surface);
      append(surface.vertices, surface.ramps, 0, indices.length, indices);
    }
    $('meshInfo').textContent = medium && !osm.some(surface => surface.medium.length)
      ? 'Средний индекс отсутствует · показана полная сетка' : '';
  } else if (terrain) {
    const terrainFirst = lodCount ? terrain.lodFirst ?? 0 : 0;
    append(terrain.vertices, terrain.ramps, terrainFirst, terrainCount, shadow);
    $('meshInfo').textContent = shadow || lodCount ? '' : 'Отдельного упрощённого набора нет · полная сетка';
  } else if (surf === 'tin') {
    const { tris, vx, vy, vh } = built.tin;
    const ramps = built.ramps;
    tris.forEach(({ a, b, c }, ti) => {
      const ha = Math.max(0, vh[a]), hb = Math.max(0, vh[b]), hc = Math.max(0, vh[c]);
      corner(vx[a] / grid - 0.5, ha, vy[a] / grid - 0.5);
      corner(vx[b] / grid - 0.5, hb, vy[b] / grid - 0.5);
      corner(vx[c] / grid - 0.5, hc, vy[c] / grid - 0.5);
      paint(landsat ? landsatColour(landsat[ti]) : ramps ? displayRgb(ramps[ti]) : hyps((ha + hb + hc) / 3));
    });
  } else {
    const sample = surf === 'dem' ? demAt : latticeAt;
    const side = n + 1;
    const heights = new Float32Array(side * side);
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      heights[j * side + i] = Math.max(0, sample(i * grid / n, j * grid / n));
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = i / n - 0.5, z = j / n - 0.5;
      const x1 = (i + 1) / n - 0.5, z1 = (j + 1) / n - 0.5;
      const k = j * side + i;
      const a = heights[k], b = heights[k + 1], c = heights[k + side + 1], d = heights[k + side];
      corner(x, a, z);
      corner(x1, b, z);
      corner(x1, c, z1);
      paint(hyps((a + b + c) / 3));
      corner(x, a, z);
      corner(x1, c, z1);
      corner(x, d, z1);
      paint(hyps((a + c + d) / 3));
    }
  }
  return { vertices, centreHeight, heightRadius, horizontalRadius: Math.sqrt(horizontalRadiusSq), wire };
}

function drawView3d(): void {
  const canvas = $<HTMLCanvasElement>('view3d');
  if (!view3d) return;
  const dpr = resizeCanvas(canvas);
  const surface = $<HTMLSelectElement>('surf3d').value;
  const isOsm = surface.startsWith('osm-');
  const source = isOsm ? osmMeshes : built;
  const landsat = surface === 'tin' && $<HTMLSelectElement>('fill').value.startsWith('ls') ? lsFace : null;
  if (!uploaded || uploaded.surface !== surface || uploaded.source !== source || uploaded.landsat !== landsat) {
    const mesh = built && dem && source ? prepareViewMesh(surface, built, dem, isOsm ? osmMeshes : null, landsat) : null;
    view3d.setMesh(mesh);
    uploaded = { surface, source, landsat, faces: mesh ? mesh.vertices.length / (3 * FLOATS_PER_CORNER) : 0 };
  }
  const exag = num('exag') ?? 1.5;
  view3d.draw(cam, exag, dpr);
  const info = $('view3dInfo');
  const message = source ? `${uploaded.faces} треуг.  ×${exag}` : '';
  if (info.textContent !== message) info.textContent = message;
}

function initView3d(canvas: HTMLCanvasElement): void {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) {
    $('view3dInfo').textContent = 'Для 3D нужен WebGL2';
    return;
  }
  const restore = () => {
    view3d = new Inspector3d(gl);
    uploaded = null;
    redraw(drawView3d);
  };
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    view3d = null;
    $('view3dInfo').textContent = '3D · контекст WebGL2 потерян';
  });
  canvas.addEventListener('webglcontextrestored', restore);
  restore();
}

const pending = new Set<() => void>();
function redraw(...views: Array<() => void>): void {
  if (!pending.size) {
    requestAnimationFrame(() => {
      try {
        for (const draw of pending) draw();
      } finally {
        pending.clear();
      }
    });
  }
  for (const draw of views) pending.add(draw);
}

function drawAll(): void {
  redraw(drawMap, drawProfileLine, renderHover, drawProfile, drawView3d);
}

// ---------- loading ----------

async function loadTile(t: Tile): Promise<void> {
  const current = ++revision;
  const game = gameMode();
  const previousGrid = grid;
  tile = t;
  inputs = lattice = borders = dem = built = null;
  lsMosaic = lsProc = lsImgs = lsFace = null;
  lsLines = [];
  clearOsmMesh();
  $('stats').textContent = $('lsInfo').textContent = $('meshInfo').textContent = '';
  $('landsat').hidden = game;
  document.querySelector<HTMLInputElement>('[data-layer=lsLines]')!.parentElement!.hidden = game;
  for (const id of ['grid', 'step', 'eps', 'inscribed']) $<HTMLInputElement>(id).disabled = game;
  const fill = $<HTMLSelectElement>('fill');
  for (const option of fill.options) {
    option.disabled = option.value.startsWith('ls-') ? game : option.value === 'game' && !game;
  }
  if (fill.selectedOptions[0].disabled) fill.value = game ? 'game' : 'dem';
  updateMeshOptions();
  drawAll();
  location.hash = `${t.z}/${t.x}/${t.y}`;
  const center = tileCenter(t);
  $<HTMLInputElement>('lat').value = center.lat.toFixed(5);
  $<HTMLInputElement>('lon').value = center.lon.toFixed(5);
  $<HTMLInputElement>('z').value = String(t.z);
  const info = `тайл ${t.z}/${t.x}/${t.y} · ${(tileSizeMeters(t) / 1000).toFixed(2)} км`;
  $('tileInfo').textContent = info + ' · загрузка…';
  $('sourceInfo').textContent = game ? 'Загрузка игровой поверхности…' : 'Экспериментальная сетка по DEM';
  applyGameDefaults(game);
  const g = Math.max(4, Math.min(256, Math.round(num('grid') ?? gridForZoom(t.z))));
  $<HTMLInputElement>('grid').value = String(g);
  try {
    let raw: Awaited<ReturnType<typeof getOsmRaw>>, osmError = '';
    if (game && t.z >= 12) {
      try {
        const key = osmRawKey(t);
        raw = await getOsmRaw(key);
        if (!raw && t.z === DETAIL_Z && current === revision) {
          await osmSource.fetch(t, 'full');
          raw = await getOsmRaw(key);
        }
      } catch (err) {
        osmError = ` · OSM недоступен: ${String(err)}`;
      }
    }
    if (current !== revision) return;
    const [elev, gameInputs, experimentDem] = await Promise.all([
      demTileElev(t), game ? coarsePadInputs(t).then((pads) => loadTerrainInputs(t, g, raw, pads)) : null,
      game ? null : loadTileDem(t, g),
    ]);
    if (current !== revision) return;
    inputs = gameInputs;
    const lt = gameInputs ?? experimentDem!;
    grid = g;
    if (profileLine && previousGrid !== g) {
      profileLine = profileLine.map(([u, v]) => [u * g / previousGrid, v * g / previousGrid]) as typeof profileLine;
    }
    dem = demOf(elev);
    lattice = lt.heights;
    borders = lt.borders;
    if (game) $('sourceInfo').textContent = inputs?.coast ? 'DEM + OSM' : 'DEM без OSM' + osmError;
    demImg = makeDemImage();
    $('tileInfo').textContent = info;
    const pu = pinUV();
    profileLine = profileLine ?? [[0, pu ? pu[1] : grid / 2], [grid, pu ? pu[1] : grid / 2]];
    if (pu) {
      $<HTMLInputElement>('lat').value = pin!.lat.toFixed(5);
      $<HTMLInputElement>('lon').value = pin!.lon.toFixed(5);
    }
    fitView();
    build();
    updateMeshOptions();
    if (!game) void loadLandsat(t, current);
  } catch (e) {
    if (current !== revision) return;
    $('sourceInfo').textContent = '';
    $('tileInfo').textContent = info + ' · ошибка: ' + String(e);
  }
}

// ---------- Landsat ----------

async function loadLandsat(t: Tile, current: number): Promise<void> {
  lsMosaic = lsProc = lsImgs = null;
  lsFace = null;
  $('lsInfo').textContent = 'Landsat: загрузка 3×3 тайлов…';
  const src = landsatSource(t).tile;
  const imgs = await Promise.all(neighbourTiles(src).map((n) => (n ? fetchLandsatTile(n).catch(() => null) : Promise.resolve(null))));
  if (current !== revision) return;
  if (!imgs[4]) {
    $('lsInfo').innerHTML = '<span class="err">Landsat: снимок тайла не загрузился</span>';
    return;
  }
  lsMosaic = stitch3x3(imgs);
  const missing = imgs.filter((x, k) => !x && k !== 4).length;
  $('lsInfo').dataset.missing = String(missing);
  processLs();
}

function toCanvas(img: RgbaImage): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}

function processLs(): void {
  if (!lsMosaic) return;
  const t0 = performance.now();
  lsProc = processLandsat(lsMosaic, tile, { blurM: num('lsBlur') ?? 0, colours: Math.round(num('lsColours') ?? 0) });
  const ms = performance.now() - t0;
  lsImgs = { 'ls-raw': toCanvas(lsProc.raw), 'ls-blur': toCanvas(lsProc.blurred), 'ls-quant': toCanvas(lsProc.quantized.image) };
  const size = lsProc.quantized.image.width;
  const minPx = (num('lsMinArea') ?? 0) * (size / grid) ** 2;
  lsLines = colourBoundaries(cleanLabels(lsProc.quantized.index, size, minPx), size, grid, num('lsEps') ?? 1, LANDSAT_TUNING.borderMarginCells);
  if ($<HTMLInputElement>('lsMesh').checked || $<HTMLInputElement>('lsEdges').checked) build(); // the mesh follows the new colours
  else colourFaces();
  const p = lsProc, src = landsatSource(tile);
  const missing = Number($('lsInfo').dataset.missing ?? 0);
  $('lsInfo').innerHTML = [
    `тайл снимка ${src.tile.z}/${src.tile.x}/${src.tile.y}, ${p.raw.width}×${p.raw.height} px на этот тайл`,
    `σ ${p.sigmaPx.toFixed(1)} px, палитра ${p.palette.length} цв., использовано ${p.quantized.used.length}`,
    `граней цветов: ${lsFace ? new Set(lsFace).size : '—'} · ${ms.toFixed(0)} мс`,
    `чистота граней: ${lsPurity()}${built?.dbg.colourFlips ? ` · перекидок по цвету ${built.dbg.colourFlips}` : ''}`,
    `границ ${lsLines.length}, точек ${lsLines.reduce((s, l) => s + l.pts.length, 0)}` +
      (built?.dbg.colourVerts ? ` · в сетке вершин ${built.dbg.colourVerts} + пересечений ${built.dbg.colourCrossings}` : ''),
    missing ? `<span class="err">соседей без снимка: ${missing} (край продлён)</span>` : '',
    `<div style="display:flex;flex-wrap:wrap;gap:2px;margin-top:4px">${p.quantized.used.map((v) => `<span class="tag" title="цвет ${v}" style="background:rgb(${LAND_PALETTE[v].join(',')})"></span>`).join('')}</div>`,
  ].join('<br>');
  drawAll();
}

/** land palette colour per TIN face (−1: water) */
function colourFaces(): void {
  lsFace = null;
  if (!lsProc || !built) return;
  const tin = built.tin;
  const f = faceColorByMode(lsProc.quantized, lsProc.quantized.image.width, grid);
  lsFace = new Int16Array(tin.tris.length);
  tin.tris.forEach((t, ti) => {
    const c = isSeaFace(tin, ti) ? undefined : f(tin.vx[t.a], tin.vy[t.a], tin.vx[t.b], tin.vy[t.b], tin.vx[t.c], tin.vy[t.c]);
    // faces take land palette colours (or the water ramp): back to the palette index
    lsFace![ti] = c === undefined || isMaterial(c) ? -1 : nearestLand(...rgbOf(c));
  });
}

/** share of land pixels whose quantized colour equals the colour of the face over them */
function lsPurity(): string {
  if (!lsProc || !lsFace || !built) return '—';
  const size = lsProc.quantized.image.width;
  let same = 0, n = 0;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const r = built.locate(((i + 0.5) / size) * grid, ((j + 0.5) / size) * grid);
      if (!r || lsFace[r.tri] < 0) continue;
      n++;
      if (lsFace[r.tri] === lsProc.quantized.index[j * size + i]) same++;
    }
  }
  return n ? `${((100 * same) / n).toFixed(1)} %` : '—';
}

function landsatColour(index: number): RGB {
  return index < 0 ? [44, 79, 124] : LAND_PALETTE[index];
}

/** grid/step/eps inputs show the game's values for this zoom unless the user typed their own */
function applyGameDefaults(force: boolean): void {
  const set = (id: string, v: number) => {
    const el = $<HTMLInputElement>(id);
    if (force || el.dataset.user !== '1') {
      el.value = String(v);
      el.dataset.user = '';
    }
  };
  const detail = gameMode() && tile.z === DETAIL_Z ? Z14_RELIEF : undefined;
  set('grid', gridForZoom(tile.z));
  set('step', detail?.step ?? beltStepForZoom(tile.z));
  set('eps', detail?.eps ?? EPS_START);
  if (force) $<HTMLInputElement>('inscribed').checked = detail?.inscribed ?? true;
}

async function relattice(): Promise<void> {
  if (!dem || !lattice || gameMode()) return;
  const g = Math.max(4, Math.min(256, Math.round(num('grid') ?? gridForZoom(tile.z))));
  if (g !== grid) {
    await loadTile(tile);
  } else {
    build();
  }
}

// ---------- pasted map links ----------

function pasteMsg(text: string, error = false): void {
  const el = $('pasteMsg');
  el.textContent = text;
  el.className = error ? 'err' : 'hint';
}

/**
 * Ctrl/⌘+V anywhere (inputs included) with a map link or "lat, lon" jumps to that point: the tile
 * at the link's zoom (clamped to the sim's MIN_Z…MAX_Z, current zoom when the link has none),
 * with the point marked and the profile drawn through it. Anything else pastes as usual.
 */
async function onPaste(e: ClipboardEvent): Promise<void> {
  const text = (e.clipboardData?.getData('text/plain') ?? '').trim();
  if (!text || text.length > 4000) return;
  const p = parseMapLink(text);
  if (!p) {
    if (/^https?:\/\//i.test(text)) pasteMsg(`в ссылке нет координат (короткие ссылки не поддерживаются): ${text.slice(0, 80)}`, true);
    return;
  }
  e.preventDefault();
  const z = p.zoom !== undefined ? Math.max(MIN_Z, Math.min(MAX_Z, Math.round(p.zoom))) : tile.z;
  pin = { lat: p.lat, lon: p.lon };
  pasteMsg(`${SOURCE[p.source]}: ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}` + (p.tile ? `, тайл z${z}` : p.zoom !== undefined ? `, zoom ${p.zoom.toFixed(1)} → z${z}` : `, z${z} (текущий)`));
  profileLine = null;
  await loadTile(tileForLatLon(p.lat, p.lon, z));
}

// ---------- UI wiring ----------

function init(): void {
  const T = LANDSAT_TUNING;
  $('mode').onchange = () => {
    $<HTMLSelectElement>('fill').value = gameMode() ? 'game' : 'dem';
    void loadTile(tile);
  };
  for (const [id, v] of [['lsBlur', T.blurM], ['lsColours', T.colours], ['lsMinArea', T.minAreaCells], ['lsEps', T.eps], ['lsMaxVerts', T.maxVerts]] as const) {
    $<HTMLInputElement>(id).value = String(v);
  }
  $<HTMLInputElement>('lsEdges').checked = T.edges;
  $<HTMLInputElement>('lsMesh').checked = T.flips;
  const sel = $<HTMLSelectElement>('preset');
  sel.innerHTML = '<option value="">— пресеты —</option>' + PRESETS.map((p, k) => `<option value="${k}">${p[0]} (z${p[3]})</option>`).join('');
  sel.onchange = () => {
    const p = PRESETS[+sel.value];
    if (!p) return;
    profileLine = null;
    pin = null;
    void loadTile(tileForLatLon(p[1], p[2], p[3]));
  };
  $('load').onclick = () => {
    const lat = num('lat'), lon = num('lon'), z = num('z');
    if (lat === undefined || lon === undefined || z === undefined) return;
    profileLine = null;
    void loadTile(tileForLatLon(lat, lon, Math.round(z)));
  };
  $('toRelief').onclick = () => window.open(`relief.html#${tile.z}/${tile.x}/${tile.y}`, '_blank');
  document.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((b) => {
    b.onclick = () => {
      const t = { ...tile };
      const n = 2 ** t.z;
      switch (b.dataset.nav) {
        case 'w': t.x = (t.x - 1 + n) % n; break;
        case 'e': t.x = (t.x + 1) % n; break;
        case 'n': t.y = Math.max(0, t.y - 1); break;
        case 's': t.y = Math.min(n - 1, t.y + 1); break;
        case 'out': if (t.z > 1) { t.z--; t.x >>= 1; t.y >>= 1; } break;
        case 'in': t.z++; t.x = t.x * 2 + 1; t.y = t.y * 2 + 1; break;
      }
      profileLine = null;
      void loadTile(t);
    };
  });
  for (const id of ['grid', 'step', 'eps']) {
    const el = $<HTMLInputElement>(id);
    el.onchange = () => {
      el.dataset.user = '1';
      void relattice();
    };
  }
  $('inscribed').onchange = build;
  $('asGame').onclick = () => {
    $<HTMLSelectElement>('mode').value = 'game';
    $<HTMLSelectElement>('fill').value = 'game';
    $<HTMLSelectElement>('surf3d').value = 'tin';
    void loadTile(tile);
  };
  $('fill').onchange = () => redraw(drawMap, drawView3d);
  $('lsBlur').onchange = processLs;
  // processLs rebuilds the mesh when it follows the colours; switching that off needs one plain rebuild
  $('lsMesh').onchange = () => {
    if (!$<HTMLInputElement>('lsMesh').checked) build();
    processLs();
  };
  $('lsMaxDh').onchange = processLs;
  $('lsEdges').onchange = () => {
    if (!$<HTMLInputElement>('lsEdges').checked) build();
    processLs();
  };
  for (const id of ['lsMinArea', 'lsEps', 'lsMaxVerts']) $(id).onchange = processLs;
  $('lsColours').onchange = processLs;
  $('surf3d').onchange = selectMesh;
  $('exag').oninput = () => redraw(drawView3d);
  document.querySelectorAll('[data-layer]').forEach((el) => el.addEventListener('change', () => redraw(drawMap)));

  // map: wheel zoom, drag pan, shift-drag profile
  const map = $<HTMLCanvasElement>('map');
  initMap(map);
  const local = (e: MouseEvent): [number, number] => {
    const r = map.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  map.addEventListener('wheel', (e) => {
    e.preventDefault();
    const [x, y] = local(e);
    const [u, v] = toLat(x, y);
    view.s *= Math.exp(-e.deltaY * 0.0015);
    view.ox = x - u * view.s;
    view.oy = y - v * view.s;
    pointer = [x, y];
    redraw(drawMap, drawProfileLine, renderHover);
  }, { passive: false });
  let drag: { mode: 'pan' | 'profile'; x: number; y: number } | null = null;
  map.addEventListener('mousedown', (e) => {
    const [x, y] = local(e);
    drag = { mode: e.shiftKey ? 'profile' : 'pan', x, y };
    if (drag.mode === 'profile') {
      const p = toLat(x, y);
      profileLine = [p, p];
      redraw(drawProfileLine, drawProfile);
    }
  });
  window.addEventListener('mouseup', () => (drag = null));
  map.addEventListener('mousemove', (e) => {
    const [x, y] = local(e);
    pointer = [x, y];
    if (drag?.mode === 'pan') {
      view.ox += x - drag.x;
      view.oy += y - drag.y;
      drag.x = x;
      drag.y = y;
      redraw(drawMap, drawProfileLine);
    } else if (drag?.mode === 'profile' && profileLine) {
      const clamp = (q: number) => Math.max(0, Math.min(grid, q));
      profileLine = [profileLine[0].map(clamp) as [number, number], toLat(x, y).map(clamp) as [number, number]];
      redraw(drawProfileLine, drawProfile);
    }
    redraw(renderHover);
  });
  map.addEventListener('mouseleave', () => {
    pointer = null;
    redraw(renderHover);
  });
  map.addEventListener('dblclick', () => {
    fitView();
    redraw(drawMap, drawProfileLine, renderHover);
  });

  // 3D: drag rotate, wheel zoom
  const v3 = $<HTMLCanvasElement>('view3d');
  initView3d(v3);
  let rot: [number, number] | null = null;
  v3.addEventListener('mousedown', (e) => (rot = [e.clientX, e.clientY]));
  window.addEventListener('mouseup', () => (rot = null));
  window.addEventListener('mousemove', (e) => {
    if (!rot) return;
    cam.yaw += (e.clientX - rot[0]) * 0.008;
    cam.pitch = Math.max(0.05, Math.min(1.55, cam.pitch + (e.clientY - rot[1]) * 0.008));
    rot = [e.clientX, e.clientY];
    redraw(drawView3d);
  });
  v3.addEventListener('wheel', (e) => {
    e.preventDefault();
    cam.zoom *= Math.exp(-e.deltaY * 0.0015);
    redraw(drawView3d);
  }, { passive: false });

  new ResizeObserver(() => {
    if (built) fitView();
    drawAll();
  }).observe(document.body);

  document.addEventListener('paste', (e) => void onPaste(e));

  const m = /^#(\d+)\/(\d+)\/(\d+)$/.exec(location.hash);
  const p = PRESETS[0];
  void loadTile(m ? { z: +m[1], x: +m[2], y: +m[3] } : tileForLatLon(p[1], p[2], p[3]));
}

init();
