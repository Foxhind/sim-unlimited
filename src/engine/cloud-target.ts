import { must } from './gl';

// Colour is premultiplied opacity, depth is the nearest occupied cloud.
// Only the cloud layer is scaled. Terrain silhouettes are tested at full
// resolution when the layer is composited back into the scene.
export class CloudTarget {
  private readonly fbo: WebGLFramebuffer;
  readonly colour: WebGLTexture;
  readonly depth: WebGLTexture;
  private width = 0;
  private height = 0;

  constructor(gl: WebGL2RenderingContext) {
    this.fbo = must(gl.createFramebuffer(), 'cloud framebuffer');
    this.colour = must(gl.createTexture(), 'cloud colour');
    this.depth = must(gl.createTexture(), 'cloud depth');
  }

  begin(gl: WebGL2RenderingContext, width: number, height: number, reversed: boolean, mirror: boolean): void {
    // Keep roughly one sample per 3x3 display pixels at 2800x1500.
    // The reflection has its own smaller pixel budget.
    const scale = Math.min(mirror ? 0.33 : 0.5, Math.sqrt((mirror ? 160000 : 480000) / (width * height)));
    const w = Math.ceil(width * scale), h = Math.ceil(height * scale);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    if (this.width !== w || this.height !== h) {
      gl.activeTexture(gl.TEXTURE0);
      const attach = (tex: WebGLTexture, attachment: number, internal: number, format: number, type: number, filter: number) => {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, tex, 0);
      };
      attach(this.colour, gl.COLOR_ATTACHMENT0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
      attach(this.depth, gl.DEPTH_ATTACHMENT, reversed ? gl.DEPTH_COMPONENT32F : gl.DEPTH_COMPONENT24,
        gl.DEPTH_COMPONENT, reversed ? gl.FLOAT : gl.UNSIGNED_INT, gl.NEAREST);
      gl.bindTexture(gl.TEXTURE_2D, null);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Cloud framebuffer incomplete');
      this.width = w;
      this.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.DEPTH, 0, [reversed ? 0 : 1]);
    gl.disable(gl.BLEND);
  }

  /** Keep the nearest fragment, then fill its remaining transmittance from behind. */
  fillBehind(gl: WebGL2RenderingContext, reversed: boolean, draw: () => void): void {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);
    gl.depthFunc(reversed ? gl.LESS : gl.GREATER);
    gl.depthMask(false);
    draw();
    gl.depthMask(true);
    gl.depthFunc(reversed ? gl.GREATER : gl.LESS);
    gl.disable(gl.BLEND);
  }
}
