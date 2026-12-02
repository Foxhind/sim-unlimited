import { createProgram, must } from './gl';

/** A palette-index raster drawn directly into the integer overlay framebuffer. */
export class IndexedGrid {
  private readonly texture: WebGLTexture;
  private readonly program: WebGLProgram;
  private readonly rect: WebGLUniformLocation | null;
  private pixels: Uint8Array | null = null;
  private cols = 0;
  private rows = 0;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, `#version 300 es
      uniform vec4 uRect;
      out vec2 vUV;
      void main() {
        vUV = vec2(gl_VertexID & 1, gl_VertexID >> 1);
        gl_Position = vec4(uRect.xy + vUV * uRect.zw, 0., 1.);
      }`, `#version 300 es
      precision highp float;
      in vec2 vUV;
      uniform highp usampler2D uPixels;
      out highp uint oIndex;
      void main() { oIndex = texture(uPixels, vUV).r; }
    `);
    this.rect = gl.getUniformLocation(this.program, 'uRect');
    this.texture = must(gl.createTexture(), 'indexed grid');
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  draw(pixels: Uint8Array, cols: number, rows: number, changed: boolean, x: number, y: number, w: number, h: number): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (changed || this.pixels !== pixels) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      if (cols !== this.cols || rows !== this.rows) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, cols, rows, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, pixels);
        this.cols = cols;
        this.rows = rows;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cols, rows, gl.RED_INTEGER, gl.UNSIGNED_BYTE, pixels);
      }
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      this.pixels = pixels;
    }
    gl.useProgram(this.program);
    gl.uniform4f(this.rect, x, y, w, h);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
