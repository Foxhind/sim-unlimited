import { mat4, vec3, vec4 } from 'gl-matrix';
import { expect, it } from 'vitest';
import { CloudMirrorView, WaterView } from '../src/engine/water-view';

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

it('covers reflected cloud directions up to and past the zenith at every camera pitch', () => {
  const camera = new WaterView();
  const eye = vec3.create();
  const halfHeight = Math.tan(Math.PI / 6);
  for (const degrees of [0, -5.4, -36, -60, -84, -89.9]) {
    const pitch = degrees * Math.PI / 180;
    const forward = vec3.fromValues(0, Math.sin(pitch), -Math.cos(pitch));
    const view = mat4.lookAt(mat4.create(), eye, forward, [0, 1, 0]);
    camera.update(view, eye);
    for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) {
      const direction = vec4.fromValues(x * halfHeight * 16 / 9, y * halfHeight, -1, 0);
      vec4.transformMat4(direction, direction, mat4.transpose(mat4.create(), view));
      if (direction[1] >= 0) continue;
      direction[1] *= -1;
      const clip = vec4.transformMat4(vec4.create(), direction, camera.viewProj);
      // A six percent strip along the auxiliary frame fades to the sky.
      expect(Math.max(Math.abs(clip[0]), Math.abs(clip[1]))).toBeLessThan(0.88 * clip[3]);
    }
  }
});

it('projects reflected clouds continuously through cloud-base altitude at sea and on elevated lakes', () => {
  const mirror = new CloudMirrorView();
  const projection = mat4.perspective(mat4.create(), Math.PI / 3, 16 / 9, 0.1, 100000);
  for (const level of [0, 1270]) for (const altitude of [493, 500, 507]) {
    const eye = vec3.fromValues(140, level + altitude, -350);
    const view = mat4.lookAt(mat4.create(), eye, [640, level, -1100], [0.05, 1, 0.08]);
    mirror.update(view, projection, eye, level);
    expect(mirror.eye[1]).toBe(level - altitude);
    // The cloud and its virtual image under the water lie on corresponding rays.
    const cloud = vec4.fromValues(870, level + 500, -1920, 1);
    const image = vec4.fromValues(870, level - 500, -1920, 1);
    const reflected = vec4.transformMat4(vec4.create(), cloud, mirror.viewProj);
    const camera = vec4.transformMat4(vec4.create(), image, view);
    expect(reflected[3]).toBeGreaterThan(0);
    expect(reflected[3]).toBeCloseTo(-camera[2], 2);
    expect(reflected[0]).toBeCloseTo(camera[0] * mirror.proj[0], 2);
    expect(reflected[1]).toBeCloseTo(-camera[1] * mirror.proj[5], 2);
  }
});
