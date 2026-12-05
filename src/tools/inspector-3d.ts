import { createProgram, must, uniformMap } from '../engine/gl';

const VERTEX = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aColour;
uniform vec4 uCamera;
uniform vec2 uHeight;
uniform vec3 uScale;
out vec3 vPosition;
out vec3 vBary;
flat out vec3 vColour;

void main() {
  vPosition = vec3(aPosition.x, (aPosition.y - uHeight.x) * uHeight.y, aPosition.z);
  float x = vPosition.x * uCamera.x - vPosition.z * uCamera.y;
  float z = vPosition.x * uCamera.y + vPosition.z * uCamera.x;
  float y = vPosition.y * uCamera.z - z * uCamera.w;
  float depth = vPosition.y * uCamera.w + z * uCamera.z;
  gl_Position = vec4(vec3(x, y, -depth) * uScale, 1.0);
  int corner = gl_VertexID % 3;
  vBary = vec3(corner == 0, corner == 1, corner == 2);
  vColour = aColour;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vPosition;
in vec3 vBary;
flat in vec3 vColour;
uniform float uWireWidth;
out vec4 outColour;

void main() {
  vec3 normal = cross(dFdx(vPosition), dFdy(vPosition));
  if (normal.y < 0.0) normal = -normal;
  float light = 0.35 + 0.65 * max(0.0, dot(normalize(normal), vec3(-0.5, 0.75, -0.43)));
  vec3 colour = vColour * light;
  if (uWireWidth > 0.0) {
    vec3 width = max(fwidth(vBary), vec3(0.000001));
    vec3 inside = smoothstep(vec3(0.0), width * uWireWidth, vBary);
    colour *= mix(0.65, 1.0, min(inside.x, min(inside.y, inside.z)));
  }
  outColour = vec4(colour, 1.0);
}`;

export const FLOATS_PER_CORNER = 6;

export interface InspectorMesh {
  /** Triangle list in tile-width units, with RGB in [0, 1] on each corner. */
  vertices: Float32Array;
  centreHeight: number;
  heightRadius: number;
  horizontalRadius: number;
  wire: boolean;
}

export class Inspector3d {
  private readonly program;
  private readonly uniforms;
  private readonly buffer;
  private readonly vao;
  private vertexCount = 0;
  private centreHeight = 0;
  private heightRadius = 0;
  private horizontalRadius = 0;
  private wire = false;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERTEX, FRAGMENT);
    this.uniforms = uniformMap(gl, this.program, ['uCamera', 'uScale', 'uHeight', 'uWireWidth']);
    this.buffer = must(gl.createBuffer(), 'inspector mesh buffer');
    this.vao = must(gl.createVertexArray(), 'inspector mesh VAO');
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, FLOATS_PER_CORNER * 4, 0);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, FLOATS_PER_CORNER * 4, 3 * 4);
    gl.enableVertexAttribArray(1);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(12 / 255, 14 / 255, 18 / 255, 1);
  }

  setMesh(mesh: InspectorMesh | null): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (mesh) gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    else gl.bufferData(gl.ARRAY_BUFFER, 0, gl.STATIC_DRAW);
    this.vertexCount = mesh ? mesh.vertices.length / FLOATS_PER_CORNER : 0;
    this.centreHeight = mesh?.centreHeight ?? 0;
    this.heightRadius = mesh?.heightRadius ?? 0;
    this.horizontalRadius = mesh?.horizontalRadius ?? 0;
    this.wire = mesh?.wire ?? false;
  }

  draw(camera: { yaw: number; pitch: number; zoom: number }, exag: number, dpr: number): void {
    const gl = this.gl;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.vertexCount) return;
    const scale = 2 * Math.min(w, h) * camera.zoom / 1.5;
    const depth = Math.hypot(this.horizontalRadius, this.heightRadius * exag) * 1.01 || 1;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniform4f(this.uniforms.uCamera, Math.cos(camera.yaw), Math.sin(camera.yaw), Math.cos(camera.pitch), Math.sin(camera.pitch));
    gl.uniform3f(this.uniforms.uScale, scale / w, scale / h, 1 / depth);
    gl.uniform2f(this.uniforms.uHeight, this.centreHeight, exag);
    gl.uniform1f(this.uniforms.uWireWidth, this.wire ? 0.8 * dpr : 0);
    gl.drawArrays(gl.TRIANGLES, 0, this.vertexCount);
  }
}
