import { createProgram, must, uniformMap } from '../engine/gl';
import sunsetUrl from '../../assets/menu-sunset.webp?url';

export interface MenuRect { x: number; y: number; w: number; h: number }

/** A printed landscape behind the live aircraft. Both passes use the same device-pixel layout. */
export class MenuPanorama {
  private readonly program;
  private readonly uniforms;
  private texture: WebGLTexture | null = null;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, `#version 300 es
      uniform vec4 uRect;
      uniform vec2 uScreen;
      out vec2 vPixel;
      void main() {
        vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1);
        vPixel = uRect.xy + p * uRect.zw;
        gl_Position = vec4(vPixel / uScreen * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
      }`, `#version 300 es
      precision highp float;
      in vec2 vPixel;
      uniform vec4 uRect;
      uniform vec2 uCrop;
      uniform sampler2D uArt;
      out vec4 color;
      void main() {
        // All supersamples of one output pixel must pick the same artwork texel.
        vec2 pixelUV = (floor(vPixel) + .5 - uRect.xy) / uRect.zw;
        vec2 uv = (pixelUV - vec2(.70, .52)) * uCrop + vec2(.70, .52);
        vec3 art = texture(uArt, uv).rgb;
        float shade = .46 * (1. - smoothstep(.12, .66, pixelUV.x));
        color = vec4(mix(art, vec3(.09, .055, .14), shade), 0.);
      }`);
    this.uniforms = uniformMap(gl, this.program, ['uRect', 'uScreen', 'uCrop', 'uArt']);
    const image = new Image();
    image.onload = () => {
      const previous = gl.getParameter(gl.TEXTURE_BINDING_2D);
      this.texture = must(gl.createTexture(), 'menu panorama');
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
      gl.bindTexture(gl.TEXTURE_2D, previous);
    };
    image.src = sunsetUrl;
  }

  draw(rect: MenuRect, w: number, h: number): void {
    if (!this.texture || rect.y + rect.h <= 0) return;
    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(this.program);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(this.uniforms.uArt, 0);
    const aspect = rect.w / rect.h;
    gl.uniform2f(this.uniforms.uCrop, Math.min(1, aspect / 3), Math.min(1, 3 / aspect));
    gl.uniform2f(this.uniforms.uScreen, w, h);
    gl.uniform4f(this.uniforms.uRect, rect.x, rect.y, rect.w, rect.h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
