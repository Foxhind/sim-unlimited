import type { mat4, vec3, vec4 } from 'gl-matrix';
import { VEGETATION } from '../engine/grass';

export interface PlantSoundMaps {
  grass?: Uint8Array<ArrayBuffer>;
  woodland?: Uint8Array<ArrayBuffer>;
}

export interface OsmSoundMaps extends PlantSoundMaps {
  trees?: Uint8Array<ArrayBuffer>;
  buildings?: Uint8Array<ArrayBuffer>;
}

// One byte per 32 m square. Coordinates stay in the tile frame across origin changes.
export const SOUND_CELL = 32;

export function soundMap(width: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Math.ceil(width / SOUND_CELL) ** 2);
}

export function addCover(map: Uint8Array, x: number, z: number, area: number): void {
  const n = Math.sqrt(map.length);
  const i = Math.floor(x / SOUND_CELL + n / 2), j = Math.floor(z / SOUND_CELL + n / 2);
  if (i < 0 || j < 0 || i >= n || j >= n) return;
  const k = j * n + i;
  map[k] = Math.min(255, map[k] + Math.round(area * 255 / (SOUND_CELL * SOUND_CELL)));
}

/** Bin planted faces by projected area before the worker releases the mesh. */
export function plantCover(width: number, vertices: ArrayBuffer, indices: Uint32Array, vegetation?: ArrayBuffer): PlantSoundMaps {
  const maps: PlantSoundMaps = {};
  const v = new Float32Array(vertices), plants = vegetation && new Uint8Array(vegetation);
  for (let i = 0; i < indices.length; i += 3) {
    if (plants && !plants[indices[i]]) continue;
    const a = 6 * indices[i], b = 6 * indices[i + 1], c = 6 * indices[i + 2];
    const area = Math.abs((v[b] - v[a]) * (v[c + 2] - v[a + 2]) - (v[c] - v[a]) * (v[b + 2] - v[a + 2])) / 2;
    const x = (v[a] + v[b] + v[c]) / 3, z = (v[a + 2] + v[b + 2] + v[c + 2]) / 3;
    addCover(maps.grass ??= soundMap(width), x, z, area);
    if (plants?.[indices[i]] === VEGETATION.woodland) addCover(maps.woodland ??= soundMap(width), x, z, area);
  }
  return maps;
}

/** Sum nearby cover across tile seams, including sources behind the viewer. */
export class SoundField {
  level = 0;
  private coverage = 0;
  private balance = 0;

  constructor(private radius: number) {}

  reset(): void {
    this.coverage = this.level = this.balance = 0;
  }

  finish(density: number, attenuation: number): void {
    this.level = Math.sqrt(Math.min(1, this.coverage * density)) * attenuation;
  }

  get pan(): number {
    return this.balance / (0.02 + this.coverage);
  }

  sample(map: Uint8Array | undefined, offset: vec4, eye: vec3, view: mat4): void {
    if (!map) return;
    const n = Math.sqrt(map.length), r = this.radius;
    const x = eye[0] - offset[0], z = eye[2] - offset[2];
    if (x * x + z * z > (n * SOUND_CELL * 0.71 + r) ** 2) return;
    const c = Math.cos(offset[3]), s = Math.sin(offset[3]);
    const cx = (c * x + s * z) / SOUND_CELL + n / 2 - 0.5;
    const cz = (c * z - s * x) / SOUND_CELL + n / 2 - 0.5;
    const rightX = c * view[0] + s * view[8], rightZ = c * view[8] - s * view[0];
    const reach = r / SOUND_CELL;
    // Integral of the squared falloff over the disc, for unit gain at full cover.
    const scale = 3 / (Math.PI * reach * reach * 255);
    for (let j = Math.max(0, Math.ceil(cz - reach)); j <= Math.min(n - 1, cz + reach); j++) {
      for (let i = Math.max(0, Math.ceil(cx - reach)); i <= Math.min(n - 1, cx + reach); i++) {
        const amount = map[j * n + i];
        if (!amount) continue;
        const dx = i - cx, dz = j - cz, d2 = dx * dx + dz * dz;
        if (d2 >= reach * reach) continue;
        const weight = amount * scale * (1 - d2 / (reach * reach)) ** 2;
        this.coverage += weight;
        this.balance += weight * (dx * rightX + dz * rightZ) / Math.sqrt(d2 + 0.25);
      }
    }
  }
}
