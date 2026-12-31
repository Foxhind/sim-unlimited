// Run with WebGL2 from the Vite page: (await import('/tests/sky-glow.browser.ts')).checkSkyGlow()
import { mat4, vec3 } from 'gl-matrix';
import { frameLighting, paletteAt, RAMP } from '../src/engine/palette';
import { Renderer } from '../src/engine/renderer';

/** Compare actual resolved sky pixels at equal elevation, including the haze near the horizon. */
export function checkSkyGlow(): number {
  const r = new Renderer(document.createElement('canvas'));
  const { gl } = r;
  const width = 513, height = 257, focal = 360, rad = Math.PI / 180;
  r.resize(width, height, 1);
  const pixels = new Uint8Array(width * height * 4);
  const eye = vec3.fromValues(0, 150, 0);
  const view = mat4.lookAt(mat4.create(), eye, [0, 150, -1], [0, 1, 0]);
  const proj = mat4.perspective(mat4.create(), 2 * Math.atan(height / (2 * focal)), width / height, 0.1, 200000);
  const linear = Float32Array.from({ length: 256 }, (_, i) =>
    i <= 10 ? i / (255 * 12.92) : ((i / 255 + 0.055) / 1.055) ** 2.4);
  const luminance = (azimuth: number, elevation: number) => {
    const x = Math.floor(width / 2 + focal * Math.tan(azimuth * rad));
    const y = Math.floor(height / 2 + focal * Math.tan(elevation * rad) / Math.cos(azimuth * rad));
    const i = 4 * (y * width + x);
    return 0.2126 * linear[pixels[i]] + 0.7152 * linear[pixels[i + 1]] + 0.0722 * linear[pixels[i + 2]];
  };
  let frames = 0;
  try {
    for (const morning of [true, false]) for (const winter of [0, 0.5, 1]) for (const clear of [0.25, 1]) {
      for (const el of [-5, -3, -1, 0, 1.4, 2.4, 4, 6]) {
        const { lut, light } = frameLighting(paletteAt(el, clear, morning, winter), el, clear, [180, 180, 180], 0);
        const sun = vec3.fromValues(0, Math.sin(rad * el), -Math.cos(rad * el));
        r.beginFrame(lut, light);
        r.drawSky(view, proj, eye, sun, [0, -1, 0], { y: 0, ramp: RAMP.SEA, fogStart: 0, fogEnd: 40000 });
        r.beginOverlay();
        r.resolve();
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        if (gl.getError() !== gl.NO_ERROR || luminance(0, 6) <= 0) throw Error('Sky readback failed');
        for (let up = 0; up <= 14; up++) {
          const centre = luminance(0, up), side = luminance(32, up);
          // Clear twilight must still show a bright halo outside the disc.
          // Elsewhere allow for pixel-centre rounding and the 8-bit colour buffer.
          const halo = clear === 1 && winter === 0 && el >= -1 && el <= 2.4 && up === 5;
          if (centre - side < (halo ? 0.02 : -0.015)) {
            throw Error(`Dark solar glow: ${JSON.stringify({ morning, winter, clear, el, up, centre, side })}`);
          }
        }
        frames++;
      }
    }
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return frames;
}
