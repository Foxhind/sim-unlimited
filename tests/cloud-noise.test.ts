import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { CLOUD_NOISE_SIZE, cloudNoisePixels } from '../src/engine/cloud-noise';
import { CLOUD_PROXY, CLOUD_PROXY_INDEX } from '../src/world/clouds';

describe('cloud rendering', () => {
  it('wraps density gradients across every face of the repeating volume', () => {
    const n = CLOUD_NOISE_SIZE;
    const data = cloudNoisePixels();
    expect(data.length).toBe(4 * n ** 3);
    expect(Buffer.from(data).equals(cloudNoisePixels())).toBe(true);
    const at = (x: number, y: number, z: number) => 4 * ((z * n + y) * n + x);
    let error = 0, contrast = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      for (const [start, stride, channel] of [[at(0, i, j), 4, 0], [at(i, 0, j), 4 * n, 1], [at(i, j, 0), 4 * n * n, 2]]) {
        const diff = data[start + (n - 1) * stride + 3] - data[start + stride + 3];
        const slope = Math.min(255, Math.max(0, 127.5 + 360 * diff / 255));
        error = Math.max(error, Math.abs(data[start + channel] - slope));
        contrast = Math.max(contrast, Math.abs(diff));
      }
    }
    expect(contrast).toBeGreaterThan(20);
    // Both density samples and the stored gradient are quantised to bytes.
    expect(error).toBeLessThan(2);
  });

  it('winds all proxy faces outwards and encloses the largest noisy silhouette', () => {
    expect(CLOUD_PROXY).toHaveLength(12);
    const faces = Array.from(CLOUD_PROXY_INDEX, index => CLOUD_PROXY[index]);
    expect(faces).toHaveLength(60);
    for (let i = 0; i < faces.length; i += 3) {
      const [a, b, c] = faces.slice(i, i + 3).map(v => vec3.fromValues(v[0], v[1], v[2]));
      const normal = vec3.cross(vec3.create(), vec3.sub(b, b, a), vec3.sub(c, c, a));
      expect(vec3.dot(a, vec3.normalize(normal, normal))).toBeGreaterThanOrEqual(1.14);
    }
  });
});
