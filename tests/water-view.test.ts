import { mat4, vec3, vec4 } from 'gl-matrix';
import { expect, it } from 'vitest';
import { WaterView } from '../src/engine/water-view';

it('keeps a reflected tower at the same skyline coordinates as the main view pitches down', () => {
  const camera = new WaterView();
  const eye = vec3.fromValues(410, 187, -250);
  const tower = vec4.fromValues(134, 387, -430, 1);
  let texel: number[] | undefined;
  for (const degrees of [-3.4, -18, -35, -80]) {
    const pitch = degrees * Math.PI / 180;
    const forward = vec3.fromValues(-0.8 * Math.cos(pitch), Math.sin(pitch), -0.6 * Math.cos(pitch));
    const view = mat4.lookAt(mat4.create(), [0, 0, 0], forward, [0, 1, 0]);
    mat4.translate(view, view, vec3.negate(forward, eye));
    camera.update(view, eye);
    const sample = vec4.transformMat4(vec4.create(), tower, view);
    sample[3] = 0;
    vec4.transformMat4(sample, sample, camera.fromEye);
    const clip = vec4.transformMat4(vec4.create(), tower, camera.viewProj);
    expect(clip[3]).toBeGreaterThan(0);
    for (const axis of [0, 1, 3]) expect(sample[axis]).toBeCloseTo(clip[axis], 3);
    const pixel = [camera.width, camera.height].map((size, i) => {
      const uv = 0.5 + 0.5 * sample[i] / sample[3];
      expect(uv).toBeGreaterThan(0);
      expect(uv).toBeLessThan(1);
      return size * uv;
    });
    texel ??= pixel;
    for (const axis of [0, 1]) expect(pixel[axis]).toBeCloseTo(texel[axis], 3);
  }
});
