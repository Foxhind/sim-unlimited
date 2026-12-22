import { mat4, vec3 } from 'gl-matrix';
import { must } from './gl';
import { DEPTH_FAR, REVERSED_NEAR } from './shaders';

/** Planar reflection of the main camera with a margin for wave slopes.
 * Flip camera Y as well as world Y to preserve triangle winding. */
export class CloudMirrorView {
  readonly eye = vec3.create();
  readonly view = mat4.create();
  readonly proj = mat4.create();
  readonly viewProj = mat4.create();
  height = 0;

  update(view: mat4, proj: mat4, eye: vec3, waterLevel: number): void {
    this.height = Math.max(0, eye[1] - waterLevel);
    vec3.set(this.eye, eye[0], eye[1] - 2 * this.height, eye[2]);
    mat4.copy(this.view, view);
    for (let i = 0; i < 3; i++) {
      this.view[4 + i] *= -1;
      this.view[4 * i + 1] *= -1;
    }
    for (let i = 0; i < 3; i++) {
      this.view[12 + i] = -(this.view[i] * this.eye[0] + this.view[4 + i] * this.eye[1] + this.view[8 + i] * this.eye[2]);
    }
    mat4.copy(this.proj, proj);
    this.proj[0] *= 0.9;
    this.proj[5] *= 0.9;
    mat4.multiply(this.viewProj, this.proj, this.view);
  }
}

/** Keep the skyline stable as the eye pitches. Cover elevations from -15° to
 * 125° so even a 60° view straight down can reflect past the zenith. */
export class WaterView {
  readonly width = 1280;
  readonly height = 1024;
  readonly view = mat4.create();
  readonly proj = mat4.perspective(mat4.create(), 140 * Math.PI / 180, this.width / this.height, REVERSED_NEAR, DEPTH_FAR);
  readonly viewProj = mat4.create();
  readonly fromEye = mat4.create();

  update(view: mat4, eye: vec3): void {
    const forward = vec3.fromValues(-view[2], 0, -view[10]);
    if (vec3.length(forward) < 1e-4) vec3.set(forward, view[8], 0, -view[0]);
    vec3.normalize(forward, forward);
    forward[1] = Math.tan(55 * Math.PI / 180);
    mat4.lookAt(this.view, [0, 0, 0], forward, [0, 1, 0]);
    // Rotate eye-relative samples directly, avoiding a round trip through large world coordinates.
    mat4.transpose(this.fromEye, view);
    this.fromEye[3] = this.fromEye[7] = this.fromEye[11] = 0;
    mat4.multiply(this.fromEye, this.view, this.fromEye);
    mat4.multiply(this.fromEye, this.proj, this.fromEye);
    mat4.translate(this.view, this.view, vec3.negate(forward, eye));
    mat4.multiply(this.viewProj, this.proj, this.view);
  }
}

/** Only depth needs clearing. A ray reads colour only after hitting a written depth. */
export class WaterTarget {
  readonly color: WebGLTexture;
  readonly depth: WebGLTexture;
  private readonly fbo: WebGLFramebuffer;
  private hdr?: boolean;

  constructor(gl: WebGL2RenderingContext) {
    this.fbo = must(gl.createFramebuffer(), 'skyline framebuffer');
    this.color = must(gl.createTexture(), 'skyline colour');
    this.depth = must(gl.createTexture(), 'skyline depth');
  }

  begin(gl: WebGL2RenderingContext, camera: WaterView, hdr: boolean, reversedZ: boolean, clearDepth: boolean): void {
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    if (this.hdr !== hdr) {
      const attach = (texture: WebGLTexture, attachment: number, internal: number, format: number, type: number) => {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, camera.width, camera.height, 0, format, type, null);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, texture, 0);
      };
      attach(this.color, gl.COLOR_ATTACHMENT0, hdr ? gl.RGBA16F : gl.RGBA8, gl.RGBA, hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE);
      attach(this.depth, gl.DEPTH_ATTACHMENT, reversedZ ? gl.DEPTH_COMPONENT32F : gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, reversedZ ? gl.FLOAT : gl.UNSIGNED_INT);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Skyline framebuffer incomplete');
      this.hdr = hdr;
    }
    gl.viewport(0, 0, camera.width, camera.height);
    gl.depthMask(true);
    if (clearDepth) gl.clearBufferfv(gl.DEPTH, 0, [reversedZ ? 0 : 1]);
  }
}
