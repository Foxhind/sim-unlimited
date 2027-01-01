import { must } from '../engine/gl';
import { MAT, MATERIAL_FLAG, PAYLOAD_MASK, withoutPavingDirection } from '../engine/palette';
import { BEACH_EDGE, COAST_EDGE, COAST_WIDTH_M, FLOW_EDGE, GROUND_BLEND_REACH, WATER_EDGE_GRID, GROUND_EDGE_WIDTH_SHIFT, GROUND_EDGE_INDEX_MASK } from './ground-transitions';
import { isHardSurface, isNaturalSurface } from './surface-materials';
import { shoreDistance, SHORE_REACH_M } from './shore-distance';
import type { TerrainTileBuffers } from './terrain-mesher';

export const WATER_DISTANCE_ATTR = 13;
// Upper byte of the bank material: material ID vs RGB, sand, then a
// half-metre channel width. Wider channels don't limit the swash.
export const BANK_MATERIAL = 1 << 24;
export const BANK_SAND = 1 << 25;
export const BANK_WIDTH_SHIFT = 26;
const reach = COAST_WIDTH_M * GROUND_BLEND_REACH;
export const LAND_DISTANCE_EXTRA = SHORE_REACH_M - reach;

export function bindWaterDistances(gl: WebGL2RenderingContext, data: ArrayBuffer): WebGLBuffer {
  const buffer = must(gl.createBuffer(), 'water distances');
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(WATER_DISTANCE_ATTR);
  // Non-integer input keeps the default value usable on VAOs without this stream.
  gl.vertexAttribPointer(WATER_DISTANCE_ATTR, 4, gl.UNSIGNED_SHORT, false, 8, 0);
  return buffer;
}

/** Share the segment index across the tile's welded land, road and water meshes. */
export function waterDistanceBaker(buffer: ArrayBuffer) {
  const data = new Uint32Array(buffer), lines = new Float32Array(buffer);
  const half = lines[0], base = 4 * data[1];
  let distance: ReturnType<typeof shoreDistance> | undefined;
  function toShore(x: number, z: number) {
    if (!data[2]) return SHORE_REACH_M;
    distance ??= shoreDistance(lines.subarray(data[2] * 4, base), half);
    return distance(x, z);
  }
  return (mesh: TerrainTileBuffers) => {
    if (!data[2] && !data[3]) return;
    return waterVertexDistances(data, lines, mesh, toShore);
  };
}

/** Bake both sides of the bank once per referenced vertex. The two distance words store
 * proximity so a disabled attribute (0,0,0,1) gives open, deep water. */
function waterVertexDistances(data: Uint32Array, lines: Float32Array, mesh: TerrainTileBuffers,
  toShore: (x: number, z: number) => number,
): ArrayBuffer | undefined {
  const half = lines[0], base = 4 * data[1];
  const grid = WATER_EDGE_GRID;
  const cell = (t: number) => Math.max(0, Math.min(grid - 1, Math.floor(t * grid)));
  const xyz = new Float32Array(mesh.vertices), ramps = new Uint32Array(mesh.ramps);
  const index = mesh.index && new Uint32Array(mesh.index);
  const end = (index?.length ?? ramps.length) - (mesh.grassCount ?? 0) - (mesh.shadowCount ?? 0);
  const proximity = (d2: number) => 255 - Math.round(Math.sqrt(d2) * 255 / reach);
  let output: Uint16Array<ArrayBuffer> | undefined;
  let sampled: Uint8Array | undefined;
  let active = false;
  function bake(i: number, water: boolean, out: Uint16Array, done: Uint8Array) {
    if (done[i]) return;
    done[i] = 1;
    const x = xyz[i * 6], z = xyz[i * 6 + 2];
    const u = (x / half + 1) * 0.5, v = (z / half + 1) * 0.5;
    const h = 4 * (1 + cell(v) * grid + cell(u));
    let bank = reach ** 2, sea = bank, flow = bank, ref = 0, along = 0;
    const end = data[h + 1];
    for (let j = data[h]; j < end; j++) {
      const entry = data[base + j], code = entry >>> GROUND_EDGE_WIDTH_SHIFT;
      if (code < COAST_EDGE && code !== FLOW_EDGE) continue;
      const edge = entry & GROUND_EDGE_INDEX_MASK, at = edge * 4;
      const dx = lines[at + 2] - lines[at], dz = lines[at + 3] - lines[at + 1];
      const a = x - lines[at], b = z - lines[at + 1];
      const t = Math.max(0, Math.min(1, (a * dx + b * dz) / (dx * dx + dz * dz)));
      const d = (a - t * dx) ** 2 + (b - t * dz) ** 2;
      if (code === FLOW_EDGE) flow = Math.min(flow, d);
      else {
        if (lines[at + 5] < 0) sea = Math.min(sea, d);
        if (d >= bank) continue;
        bank = d;
        ref = entry;
        along = t;
      }
    }
    const k = 4 * i;
    out[k] = proximity(bank) | (proximity(sea) << 8);
    if (water) {
      const shelf = bank === 0 ? 0 : toShore(x, z);
      out[k + 1] = proximity(flow) | ((255 - Math.round(shelf * 255 / SHORE_REACH_M)) << 8);
    }
    if (out[k] || (water && out[k + 1])) active = true;
    if (ref) {
      const at = (ref & GROUND_EDGE_INDEX_MASK) * 4;
      if (!water) {
        // Land reuses the current channel for vertical rise above the
        // nearest sloping bank. The swash fades four times faster uphill.
        const height = lines[at + 6] + along * (lines[at + 7] - lines[at + 6]);
        const rise = Math.max(0, xyz[i * 6 + 1] - height);
        out[k + 1] = Math.min(255, Math.round(rise * 4 * 255 / reach));
      }
      const land = data[at + 4], width = lines[at + 5];
      const channel = width > 0 ? Math.max(1, Math.min(63, Math.round(width * 2))) : 0;
      const beach = (ref >>> GROUND_EDGE_WIDTH_SHIFT) === BEACH_EDGE;
      const packed = (land & PAYLOAD_MASK) | (land & MATERIAL_FLAG ? BANK_MATERIAL : 0)
        | (beach ? BANK_SAND : 0) | (channel << BANK_WIDTH_SHIFT);
      out[k + 2] = packed;
      out[k + 3] = packed >>> 16;
    }
  }
  // Only a triangle that touches the wet strip needs the inland extension.
  // A far corner may have been visited first on an entirely dry triangle.
  function inland(i: number, out: Uint16Array, done: Uint8Array) {
    if (done[i] === 2 || (out[4 * i] & 255)) return;
    done[i] = 2;
    const extra = Math.max(0, toShore(xyz[i * 6], xyz[i * 6 + 2]) - reach);
    out[4 * i + 1] |= Math.round(255 * extra / LAND_DISTANCE_EXTRA) << 8;
  }
  for (let i = 0; i < end; i += 3) {
    // Covered tiles have a hidden copy of OSM water between the road and LOD runs.
    if (mesh.nearCount !== undefined && mesh.lodFirst !== undefined && i >= mesh.nearCount && i < mesh.lodFirst) continue;
    const ic = index ? index[i + 2] : i + 2;
    const surface = withoutPavingDirection(ramps[ic]) & (MATERIAL_FLAG | PAYLOAD_MASK);
    const water = surface === (MATERIAL_FLAG | MAT.WATER) || surface === (MATERIAL_FLAG | MAT.SEA);
    if (!water && (!data[3] || !isNaturalSurface(ramps[ic]) || isHardSurface(ramps[ic]))) continue;
    const ia = index ? index[i] : i, ib = index ? index[i + 1] : i + 1;
    output ??= new Uint16Array(ramps.length * 4);
    sampled ??= new Uint8Array(ramps.length);
    bake(ia, water, output, sampled);
    bake(ib, water, output, sampled);
    bake(ic, water, output, sampled);
    if (!water && data[2] && ((output[4 * ia] | output[4 * ib] | output[4 * ic]) & 255)) {
      inland(ia, output, sampled);
      inland(ib, output, sampled);
      inland(ic, output, sampled);
    }
    // A long triangle can end outside the bank strip. Supply its flat material from
    // the nearer corner without changing the interpolated distances.
    const k = 4 * ic;
    if (!(output[k + 2] || output[k + 3])) {
      const src = (output[4 * ia] & 255) > (output[4 * ib] & 255) ? 4 * ia : 4 * ib;
      output[k + 2] = output[src + 2];
      output[k + 3] = output[src + 3];
    }
  }
  return active ? output?.buffer : undefined;
}
