import { createProgram, must, uniformMap } from '../engine/gl';

const SHAPE_VERTEX = `#version 300 es
layout(location = 0) in vec4 aPoints;
layout(location = 1) in vec3 aColour;
layout(location = 2) in vec2 aCorner;
uniform vec3 uView;
uniform vec2 uViewport;
uniform vec4 uInk;
uniform highp int uMode;
uniform float uSize;
out vec3 vBary;
out vec4 vColour;
out vec2 vLine;
flat out float vLength;

void main() {
  vec2 p = aPoints.xy * uView.x + uView.yz;
  vColour = uInk.a < 0.0 ? vec4(aColour, 1.0) : uInk;
  if (uMode == 2) {
    // Expand a segment into a screen-space quad with room for antialiased caps.
    vec2 end = aPoints.zw * uView.x + uView.yz;
    vec2 span = end - p;
    vLength = length(span);
    vec2 dir = vLength > 0.0 ? span / vLength : vec2(1.0, 0.0);
    float margin = uSize * 0.5 + 0.5;
    float along = mix(-margin, vLength + margin, aCorner.x);
    float across = aCorner.y * margin;
    p += dir * along + vec2(-dir.y, dir.x) * across;
    vLine = vec2(along, across);
  }
  vec2 clip = p * 2.0 / uViewport - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  gl_PointSize = uSize;
  int corner = gl_VertexID % 3;
  vBary = vec3(corner == 0, corner == 1, corner == 2);
}`;

const SHAPE_FRAGMENT = `#version 300 es
precision highp float;
uniform highp int uMode;
uniform float uSize;
in vec3 vBary;
in vec4 vColour;
in vec2 vLine;
flat in float vLength;
out vec4 outColour;

void main() {
  float coverage = 1.0;
  if (uMode == 1) {
    vec3 distance = vBary / max(fwidth(vBary), vec3(0.000001));
    float edge = min(distance.x, min(distance.y, distance.z));
    coverage = 1.0 - smoothstep(max(0.0, uSize * 0.5 - 0.5), uSize * 0.5 + 0.5, edge);
  } else if (uMode == 2) {
    float distance = length(vec2(vLine.x - clamp(vLine.x, 0.0, vLength), vLine.y));
    coverage = 1.0 - smoothstep(max(0.0, uSize * 0.5 - 0.5), uSize * 0.5 + 0.5, distance);
  } else if (uMode == 3) {
    float distance = length(gl_PointCoord - 0.5) * uSize;
    coverage = 1.0 - smoothstep(uSize * 0.5 - 1.0, uSize * 0.5, distance);
  }
  outColour = vec4(vColour.rgb, vColour.a * coverage);
}`;

const IMAGE_VERTEX = `#version 300 es
uniform vec3 uView;
uniform vec2 uViewport;
uniform float uGrid;
out vec2 vUV;
void main() {
  vUV = vec2(gl_VertexID / 2, gl_VertexID % 2);
  vec2 p = vUV * uGrid * uView.x + uView.yz;
  vec2 clip = p * 2.0 / uViewport - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

const IMAGE_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uImage;
in vec2 vUV;
out vec4 outColour;
void main() { outColour = texture(uImage, vUV); }`;

type Ink = [number, number, number, number];
type Shape = 'triangles' | 'lines' | 'points';
export interface MapGeometry {
  vao: WebGLVertexArrayObject;
  positions: WebGLBuffer;
  colours: WebGLBuffer;
  count: number;
  shape: Shape;
}

interface MapView {
  s: number;
  ox: number;
  oy: number;
}

export class InspectorMap {
  private readonly shapeProgram;
  private readonly shapeUniforms;
  private readonly imageProgram;
  private readonly imageUniforms;
  private readonly texture;
  private readonly lineCorners;
  private image: HTMLCanvasElement | null = null;
  private dpr = 1;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.shapeProgram = createProgram(gl, SHAPE_VERTEX, SHAPE_FRAGMENT);
    this.shapeUniforms = uniformMap(gl, this.shapeProgram, ['uView', 'uViewport', 'uInk', 'uMode', 'uSize']);
    this.imageProgram = createProgram(gl, IMAGE_VERTEX, IMAGE_FRAGMENT);
    this.imageUniforms = uniformMap(gl, this.imageProgram, ['uView', 'uViewport', 'uGrid']);
    this.lineCorners = must(gl.createBuffer(), 'inspector map line corners');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineCorners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    this.texture = must(gl.createTexture(), 'inspector map texture');
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(12 / 255, 14 / 255, 18 / 255, 1);
  }

  geometry(shape: Shape, coords: Float32Array): MapGeometry {
    const gl = this.gl;
    const vao = must(gl.createVertexArray(), 'inspector map VAO');
    const positions = must(gl.createBuffer(), 'inspector map positions');
    const colours = must(gl.createBuffer(), 'inspector map colours');
    const stride = shape === 'lines' ? 4 : 2;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, positions);
    gl.bufferData(gl.ARRAY_BUFFER, coords, gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, stride, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);
    if (shape === 'lines') {
      gl.vertexAttribDivisor(0, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lineCorners);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(2);
    }
    return { vao, positions, colours, count: coords.length / stride, shape };
  }

  colourGeometry(geometry: MapGeometry, rgb: Uint8ClampedArray): void {
    const gl = this.gl;
    gl.bindVertexArray(geometry.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, geometry.colours);
    gl.bufferData(gl.ARRAY_BUFFER, rgb, gl.STATIC_DRAW);
    gl.vertexAttribPointer(1, 3, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.enableVertexAttribArray(1);
  }

  delete(geometry: MapGeometry): void {
    this.gl.deleteVertexArray(geometry.vao);
    this.gl.deleteBuffer(geometry.positions);
    this.gl.deleteBuffer(geometry.colours);
  }

  begin(view: MapView, dpr: number, grid: number, image?: HTMLCanvasElement): void {
    const gl = this.gl;
    const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
    this.dpr = dpr;
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (image) {
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      if (image !== this.image) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        this.image = image;
      }
      gl.useProgram(this.imageProgram);
      gl.bindVertexArray(null);
      gl.uniform3f(this.imageUniforms.uView, view.s * dpr, view.ox * dpr, view.oy * dpr);
      gl.uniform2f(this.imageUniforms.uViewport, width, height);
      gl.uniform1f(this.imageUniforms.uGrid, grid);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.useProgram(this.shapeProgram);
    gl.uniform3f(this.shapeUniforms.uView, view.s * dpr, view.ox * dpr, view.oy * dpr);
    gl.uniform2f(this.shapeUniforms.uViewport, width, height);
  }

  draw(geometry: MapGeometry, ink: Ink, size = 1, style: 'solid' | 'wire' | 'circle' = 'solid'): void {
    if (!geometry.count) return;
    const gl = this.gl;
    gl.bindVertexArray(geometry.vao);
    gl.uniform4f(this.shapeUniforms.uInk, ...ink);
    gl.uniform1i(this.shapeUniforms.uMode, geometry.shape === 'lines' ? 2 : style === 'wire' ? 1 : style === 'circle' ? 3 : 0);
    gl.uniform1f(this.shapeUniforms.uSize, size * this.dpr);
    if (geometry.shape === 'lines') gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, geometry.count);
    else gl.drawArrays(geometry.shape === 'points' ? gl.POINTS : gl.TRIANGLES, 0, geometry.count);
  }
}
