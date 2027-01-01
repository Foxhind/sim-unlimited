// Run on the Vite page: (await import('/tests/asphalt.browser.ts')).checkAsphalt()
import { mat4, vec3 } from 'gl-matrix';
import { frameLighting, paletteAt, RAMP, ROAD_EDGE, ROAD_U_BASE } from '../src/engine/palette';
import { Renderer } from '../src/engine/renderer';
import { surfaceMaterial } from '../src/world/surface-materials';
import { CAR_GEOMETRY, CAR_VERTEX_FLOATS } from '../src/world/traffic';
import { carParkRamp } from '../src/world/way-styles';

/** A car above a puddle. Repainting the car must change pixels inside the wet mask after resolve. */
export function checkAsphalt() {
  const r = new Renderer(document.createElement('canvas'));
  const { gl } = r;
  const w = 640, h = 384;
  r.setHdr(false);
  r.resize(w, h, 1);
  const eye = vec3.fromValues(-5.9, 0.95, -3);
  const view = mat4.lookAt(mat4.create(), eye, [-5.2, 0, -8], [0, 1, 0]);
  const proj = mat4.perspective(mat4.create(), 52 * Math.PI / 180, w / h, 0.5, 200000);
  const sun = vec3.fromValues(0, Math.sin(24 * Math.PI / 180), -Math.cos(24 * Math.PI / 180));
  const { lut, light } = frameLighting(paletteAt(24, 1), 24, 1, [180, 180, 180], 0);
  const pixels = () => {
    const bytes = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    if (gl.getError() !== gl.NO_ERROR) throw Error('Road readback failed');
    return bytes;
  };
  try {
    const ribbon = gl.createVertexArray()!, car = gl.createVertexArray()!;
    const buffer = (data: Float32Array) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    };
    const attr = (index: number, size: number, stride: number, start: number) => {
      gl.enableVertexAttribArray(index);
      gl.vertexAttribPointer(index, size, gl.FLOAT, false, 4 * stride, 4 * start);
    };
    gl.bindVertexArray(ribbon);
    const corners = [[-7, 0], [7, 0], [7, -40], [7, -40], [-7, -40], [-7, 0]];
    buffer(new Float32Array(corners.flatMap(([x, z]) => [x, 0, z, ROAD_U_BASE + 20 - z, x + 7])));
    attr(0, 3, 5, 0);
    attr(3, 2, 5, 3);
    gl.bindVertexArray(car);
    buffer(CAR_GEOMETRY);
    attr(0, 3, CAR_VERTEX_FLOATS, 0);
    attr(1, 3, CAR_VERTEX_FLOATS, 3);
    attr(2, 1, CAR_VERTEX_FLOATS, 6);
    gl.bindVertexArray(null);

    function frame(ramp: number, surface: 'road' | 'lot' | 'aisle', wet: number, paint = 4, time = 0) {
      r.wetness = wet;
      r.time = time;
      r.beginFrame(lut, light);
      r.drawSky(view, proj, eye, sun, [0, -1, 0], { y: 0, ramp: RAMP.GRASS, fogStart: 2000, fogEnd: 4000 });
      r.speckle = surface === 'lot';
      r.roads = !r.speckle;
      gl.vertexAttrib3f(1, 0, 1, 0);
      gl.vertexAttribI4ui(2, ramp, 0, 0, 0);
      if (surface === 'road') gl.vertexAttrib3f(4, ROAD_EDGE, 56, 100);
      else gl.vertexAttrib3f(4, 0, 0, 0);
      gl.vertexAttrib4f(5, 0, 0, 0, 1);
      gl.vertexAttrib3f(6, 0, 0, 0);
      gl.vertexAttrib1f(7, -1);
      r.drawWorld({ vao: ribbon, vertexCount: 6, opaque: 'roads' }, [0, 0, 0, 0], view, proj, eye, sun, 2000, 4000);
      gl.vertexAttrib4f(3, -5.25, 0, -10, 0);
      gl.vertexAttrib4f(4, -5.25, 0, -10, 1);
      gl.vertexAttrib4f(5, 0, 0, -1, 240 + 256 * paint);
      gl.vertexAttrib3f(6, 0, 0, -1);
      gl.vertexAttrib4f(7, 0, 0, 0, 0);
      r.drawCars(car, 1, 0.5, true, 0, view, proj, eye, sun, 2000, 4000);
      const mask = pixels().filter((_, i) => i % 4 === 3);
      r.beginOverlay();
      r.resolve();
      return { mask, rgb: pixels() };
    }
    const isWet = (tag: number) => tag >= 128 && tag < 192;
    const road = frame(RAMP.ASPHALT, 'road', 1);
    const white = frame(RAMP.ASPHALT, 'road', 1, 0);
    const later = frame(RAMP.ASPHALT, 'road', 1, 4, 0.24);
    const concrete = frame(RAMP.CONCRETE, 'road', 1);
    const stones = frame(surfaceMaterial('paving_stones')!, 'road', 1);
    const lot = frame(carParkRamp('asphalt'), 'lot', 1);
    const aisle = frame(RAMP.ASPHALT, 'aisle', 1);
    const dry = frame(RAMP.ASPHALT, 'road', 0);
    let reflected = 0, ripples = 0, different = 0;
    for (const [i, tag] of road.mask.entries()) {
      if (isWet(dry.mask[i])) throw Error('Dry road marked for reflection');
      if (tag !== concrete.mask[i] || tag !== stones.mask[i]) throw Error('Inconsistent road puddle masks');
      if (lot.mask[i] !== aisle.mask[i]) throw Error('Parking aisle has its own wheel tracks');
      if (isWet(lot.mask[i]) !== isWet(tag)) different++;
      if (!isWet(tag)) continue;
      const green = 4 * i + 1;
      if (Math.abs(road.rgb[green] - white.rgb[green]) > 5) reflected++;
      if (tag >= 160 && Math.abs(road.rgb[green] - later.rgb[green]) > 3) ripples++;
    }
    const counts = { reflected, ripples, different };
    if (!lot.mask.some(isWet) || Math.min(reflected, ripples, different) < 30) throw Error(JSON.stringify(counts));
    return counts;
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
