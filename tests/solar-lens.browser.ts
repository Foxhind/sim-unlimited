// Run on the Vite page: (await import('/tests/solar-lens.browser.ts')).checkSolarLens()
import { mat4, vec3 } from 'gl-matrix';
import { frameLighting, paletteAt, RAMP } from '../src/engine/palette';
import { Renderer } from '../src/engine/renderer';

/** Measure the halo and both sides of the spectral band against a neutral foreground. */
export function checkSolarLens() {
  const r = new Renderer(document.createElement('canvas'));
  const { gl } = r;
  const width = 640, height = 360, cy = 180;
  const eye = vec3.fromValues(0, 100, 0);
  const proj = mat4.perspective(mat4.create(), Math.PI / 5, width / height, 0.1, 200000);
  const grey = new Float32Array([0.5, 0.5, 0.5, 1]);
  const sky = { y: 0, ramp: RAMP.SEA, fogStart: 0, fogEnd: 40000 };
  function sample(el: number, cover: 'none' | 'half' | 'full' | 'cloud' = 'none', cx = 464, morning = true) {
    const { lut, light } = frameLighting(paletteAt(el, 1, morning, 0), el, 1, [180, 180, 180], 0);
    proj[8] = 1 - 2 * cx / width;
    const angle = el * Math.PI / 180;
    const sun = vec3.fromValues(0, Math.sin(angle), -Math.cos(angle));
    const view = mat4.lookAt(mat4.create(), eye, vec3.add(vec3.create(), eye, sun), [0, 1, 0]);
    r.beginFrame(lut, light);
    r.drawSky(view, proj, eye, sun, [0, -1, 0], cover === 'cloud'
      ? { ...sky, deck: { up: 200, down: 0, colour: RAMP.SEA } } : sky);
    // Leave the disc intact. Clear the test strip to a constant background for every elevation.
    const scale = r.msaa ? 2 : 1;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, (cx - 5) * scale, height * scale);
    gl.clearBufferfv(gl.COLOR, 0, grey);
    gl.scissor((cx + 5) * scale, 0, (width - cx - 5) * scale, height * scale);
    gl.clearBufferfv(gl.COLOR, 0, grey);
    if (cover === 'half' || cover === 'full') {
      gl.scissor(0, 0, (cx + (cover === 'half' ? 0 : 10)) * scale, height * scale);
      gl.depthMask(true);
      gl.clearBufferfi(gl.DEPTH_STENCIL, 0, 0.5, 0);
    }
    gl.disable(gl.SCISSOR_TEST);
    r.beginOverlay();
    r.resolve();
    const pixels = r.hdr ? new Float32Array(width * 4) : new Uint8Array(width * 4);
    gl.readPixels(0, cy, width, 1, gl.RGBA, r.hdr ? gl.FLOAT : gl.UNSIGNED_BYTE, pixels);
    if (gl.getError() !== gl.NO_ERROR) throw Error('Lens readback failed');
    const channel = (x: number, c = 1) => pixels[x * 4 + c] / (r.hdr ? 1 : 255);
    return {
      halo: channel(cx - 7), red: channel(cx - 7, 0), blue: channel(cx - 7, 2), core: channel(cx),
      arc: channel(cx - 96), left: channel(cx - 78), right: channel(cx + 77),
    };
  }
  const checks = [];
  try {
    for (const hdr of r.hdrSupported ? [false, true] : [false]) {
      // Exercise the half-float target even on a headless SDR display.
      r.hdr = hdr;
      r.resize(width, height, 1);
      for (const msaa of [false, true]) {
        r.setMsaa(msaa);
        const low = sample(4), start = sample(10), mid = sample(15), end = sample(20), high = sample(40);
        const half = sample(15, 'half'), full = sample(15, 'full'), cloud = sample(15, 'cloud');
        const result = { hdr, msaa, low, start, mid, end, high, half, full, cloud };
        if (Math.abs(end.arc - high.arc) > 0.005 ||
            mid.arc < start.arc + 0.025 || end.arc < mid.arc + 0.025 ||
            low.red < 0.7 || Math.abs(high.red - low.red) > 0.005 ||
            !(mid.halo > half.halo && half.halo > full.halo) ||
            [full, cloud].some(v => Math.abs(v.halo - 0.5) > 0.005 || Math.abs(v.arc - 0.5) > 0.005) ||
            (hdr && !(mid.halo > 1 && mid.core > mid.halo))) {
          throw Error('Unexpected solar lens response ' + JSON.stringify(result));
        }
        const dawn = sample(6), dusk = sample(6, 'none', 464, false);
        if (!(high.blue > dawn.blue + 0.03 && dawn.blue > dusk.blue + 0.015 &&
              dawn.red > dawn.halo && dusk.red > dusk.halo)) {
          throw Error('Unexpected lens tint ' + JSON.stringify({ hdr, msaa, dawn, dusk, high }));
        }
        // At this focal length, 10 and 53 pixels off centre correspond to about 1° and 5.5°.
        const ring = sample(25, 'none', 320), near = sample(25, 'none', 330);
        const opening = sample(25, 'none', 373), opposite = sample(25, 'none', 267);
        if (Math.abs(ring.left - ring.right) > 0.005 || Math.abs(near.right - ring.right) > 0.005 ||
            Math.abs(opening.right - opposite.left) > 0.005 ||
            !(ring.right > opening.right + 0.015 && opening.right > high.right + 0.015)) {
          throw Error('Unexpected lens arc ' + JSON.stringify({ hdr, msaa, ring, near, opening, opposite, high }));
        }
        checks.push(result);
      }
    }
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return checks;
}
