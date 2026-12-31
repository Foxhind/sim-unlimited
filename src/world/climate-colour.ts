/**
 * Terrain colour follows height, temperature, slope and the local dry climate zone.
 *
 *   temperature: the annual mean of the climate formula (palette.ts CLIMATE): by latitude and
 *                height, ≈ 29 °C at the equator, 13 at 45°, 2.5 at 60°, −24 at the poles, −6 °C per km;
 *   scheme:      CLIMATE_TABLE — rows by temperature (ice … tropics), columns by height
 *                (lowland … high mountains), bilinear between the nodes;
 *   slope:       steep faces turn to bare rock.
 */
import { climateTemperature, colour, type RGB } from '../engine/palette';
import type { FaceColor } from './landsat';
import { gridLatLon, tileSizeMeters, type Tile } from './geodesy';
import dryZones from './aridity.json';

// Beck et al. 1991–2020, 0.5° cells (tools/build-aridity.py). Each triple
// stores the first column, exclusive end and Köppen class. Expand once per worker.
const dryGrid = new Uint8Array(720 * 360);
for (const [row, spans] of dryZones.entries()) {
  for (let i = 0; i < spans.length; i += 3) {
    dryGrid.fill(spans[i + 2], row * 720 + spans[i], row * 720 + spans[i + 1]);
  }
}

// Artistic weights, not measurements of soil moisture or rainfall.
const ARID = [0, 0, 0, 0, 1, 0.8, 0.48, 0.32, 0, 0, 0];
const DRY_SUMMER = [0, 0, 0, 0, 0, 0, 0, 0, 1, 0.7, 0.35];

function climateWeight(lat: number, lon: number, weights: readonly number[]): number {
  const x = (180 + lon) * 2 - 0.5, y = Math.max(0, Math.min(359, (90 - lat) * 2 - 0.5));
  const i = Math.floor(x), j = Math.floor(y);
  const row = (r: number) => {
    const left = weights[dryGrid[r * 720 + (i + 720) % 720]];
    const right = weights[dryGrid[r * 720 + (i + 721) % 720]];
    return left + (right - left) * (x - i);
  };
  const north = row(j);
  return north + (row(Math.min(j + 1, 359)) - north) * (y - j);
}

/** Bare soil fraction for BWh, BWk, BSh and BSk, interpolated between cell centres. */
export function dryFraction(lat: number, lon: number): number {
  return climateWeight(lat, lon, ARID);
}

/** Csa, Csb and Csc dry out in local summer. They are not deserts in winter. */
export function vegetationDryness(lat: number, lon: number, season: number): number {
  const summer = Math.max(0, Math.min(1, (0.12 - Math.sign(lat) * season) / 0.8));
  const dry = dryFraction(lat, lon);
  const seasonal = climateWeight(lat, lon, DRY_SUMMER);
  return Math.min(1, 1.5 * dry + seasonal * summer * summer * (3 - 2 * summer));
}

/** mean annual temperature at sea level, °C (palette.ts CLIMATE) */
export function seaLevelTemperature(latDeg: number): number {
  return climateTemperature(latDeg, 0);
}

/** mean annual temperature at `heightM` metres, °C: vegetation follows the year, not the season */
export function temperatureAt(latDeg: number, heightM: number): number {
  return climateTemperature(latDeg, heightM);
}

/** height nodes of the scheme, metres */
export const CLIMATE_HEIGHTS = [0, 500, 1500, 3000] as const;
/** temperature nodes of the scheme, °C (rows of CLIMATE_TABLE) */
export const CLIMATE_TEMPS = [-10, -3, 3, 9, 16, 24] as const;

/** colours [temperature][height]: what the ground looks like under ordinary daylight */
export const CLIMATE_TABLE: ReadonlyArray<ReadonlyArray<RGB>> = [
  // ≤ −10 °C: ice cap, glaciers
  [[226, 232, 238], [222, 228, 236], [218, 224, 234], [214, 220, 232]],
  // −3 °C: tundra (moss, lichen) → fell field → scree
  [[118, 116, 92], [116, 110, 96], [124, 119, 110], [140, 138, 134]],
  // 3 °C: taiga → subalpine heath → bare upland
  [[50, 70, 42], [56, 72, 46], [86, 88, 68], [120, 115, 105]],
  // 9 °C: temperate mixed forest and meadows → upland pasture → alpine
  [[76, 102, 50], [70, 92, 48], [94, 98, 66], [124, 118, 100]],
  // 16 °C: warm temperate (Mediterranean): pale dry soil and grass among dark shrub in the lowland →
  // dark pine and maquis on the hills → dry highland. Matched to an aerial panorama of a summer
  // afternoon over Fethiye (near ground: vegetation 54,73,44, dry soil 172,137,109; the hills under
  // pine, a dark blue-green: 46,62,48 from 0.6 km).
  [[112, 108, 80], [48, 62, 52], [92, 94, 78], [136, 126, 108]],
  // ≥ 24 °C: tropics, lush lowland → montane forest → paramo
  [[58, 96, 40], [62, 96, 42], [90, 102, 58], [128, 116, 94]],
];

const ROCK: RGB = [118, 112, 104];
/**
 * Face normal y below which the slope starts to turn to rock (≈ 40°), and where it is rock
 * entirely (≈ 63°): forest and meadow hold on slopes up to ~40°, only cliffs are bare.
 */
const STEEP_START = 0.77;
const STEEP_FULL = 0.45;

/** position of `v` between the nodes of `nodes`: lower index and fraction */
function bracket(nodes: readonly number[], v: number): [number, number] {
  if (v <= nodes[0]) return [0, 0];
  const last = nodes.length - 1;
  if (v >= nodes[last]) return [last - 1, 1];
  let i = 0;
  while (v > nodes[i + 1]) i++;
  return [i, (v - nodes[i]) / (nodes[i + 1] - nodes[i])];
}

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** the scheme: colour at height `heightM` and temperature `tempC` */
export function climateRgb(heightM: number, tempC: number): RGB {
  const [ti, tf] = bracket(CLIMATE_TEMPS, tempC);
  const [hi, hf] = bracket(CLIMATE_HEIGHTS, Math.max(0, heightM));
  const lo = mix(CLIMATE_TABLE[ti][hi], CLIMATE_TABLE[ti][hi + 1], hf);
  const hiRow = mix(CLIMATE_TABLE[ti + 1][hi], CLIMATE_TABLE[ti + 1][hi + 1], hf);
  return mix(lo, hiRow, tf);
}

/** colour of a land face: the scheme at its height and latitude, steep slopes as rock */
export function climateFaceRgb(heightM: number, latDeg: number, normalY: number, dry = 0, drySummer = 0): RGB {
  const temp = temperatureAt(latDeg, heightM);
  const c = climateRgb(heightM, temp);
  const steep = Math.min(1, Math.max(0, (STEEP_START - normalY) / (STEEP_START - STEEP_FULL)));
  let r = steep > 0 && temp > -6 ? mix(c, ROCK, steep) : c;
  // A coarse DEM smooths road cuts and cliff faces. Infer exposed warm rock
  // on dry-summer slopes, fading into the surrounding soil and out at altitude.
  if (drySummer > 0 && normalY < 0.92 && temp > 0) {
    const slope = Math.min(1, (0.92 - normalY) / 0.17);
    const exposed = slope * slope * Math.min(1, temp / 10);
    r = mix(r, [179, 154, 134], drySummer * exposed);
  }
  if (dry > 0 && temp > -6) {
    const slope = Math.min(1, Math.max(0, (1 - normalY) * 10));
    const soil = mix([207, 173, 139], [147, 108, 84], slope);
    r = mix(r, soil, dry * Math.min(1, (temp + 6) / 10));
  }
  return [Math.round(r[0]), Math.round(r[1]), Math.round(r[2])];
}

/** lattice cells over which the slope is measured on each side (smooths the TIN's facets away) */
const SLOPE_RADIUS = 2;

/**
 * FaceColor of a terrain tile from its height lattice ((grid+1)² heights, row-major north→south).
 * Height and slope are read from the lattice at the face centroid, not from the face itself: the
 * isoline TIN has long slivers and flat triangles lying on one contour (normal straight up) in the
 * middle of steep slopes, and colouring them by their own normal leaves stray triangles.
 */
export function climateFaceColor(tile: Tile, grid: number, heights: Float32Array): FaceColor {
  const side = grid + 1;
  const cell = tileSizeMeters(tile) / grid;
  // per node: y of the upward normal of the lattice surface, from central differences ±SLOPE_RADIUS
  const ny = new Float32Array(side * side);
  const at = (i: number, j: number) => Math.max(0, heights[Math.min(grid, Math.max(0, j)) * side + Math.min(grid, Math.max(0, i))]);
  for (let j = 0; j <= grid; j++) {
    for (let i = 0; i <= grid; i++) {
      const i0 = Math.max(0, i - SLOPE_RADIUS), i1 = Math.min(grid, i + SLOPE_RADIUS);
      const j0 = Math.max(0, j - SLOPE_RADIUS), j1 = Math.min(grid, j + SLOPE_RADIUS);
      const gx = (at(i1, j) - at(i0, j)) / ((i1 - i0) * cell);
      const gy = (at(i, j1) - at(i, j0)) / ((j1 - j0) * cell);
      ny[j * side + i] = 1 / Math.sqrt(1 + gx * gx + gy * gy);
    }
  }
  const sample = (f: Float32Array, gx: number, gy: number): number => {
    const i = Math.max(0, Math.min(grid - 1, Math.floor(gx)));
    const j = Math.max(0, Math.min(grid - 1, Math.floor(gy)));
    const tx = Math.min(1, Math.max(0, gx - i)), ty = Math.min(1, Math.max(0, gy - j));
    const k = j * side + i;
    return f[k] * (1 - tx) * (1 - ty) + f[k + 1] * tx * (1 - ty) + f[k + side] * (1 - tx) * ty + f[k + side + 1] * tx * ty;
  };
  return (ax, ay, bx, by, cx, cy) => {
    const gx = (ax + bx + cx) / 3, gy = (ay + by + cy) / 3;
    const h = Math.max(0, sample(heights, gx, gy));
    const { lat, lon } = gridLatLon(tile, gx, gy, grid);
    const [r, g, b] = climateFaceRgb(h, lat, sample(ny, gx, gy), dryFraction(lat, lon), climateWeight(lat, lon, DRY_SUMMER));
    return colour(r, g, b);
  };
}
