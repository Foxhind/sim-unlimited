/** Triangle-list streams in draw order. Optional attributes have a fixed stride within a mesh. */
export interface PackedMesh {
  vertices: Float32Array;
  ramps: Uint32Array;
  attrs?: Float32Array;
}

export interface MeshScratch {
  verts: number[];
  ramps: number[];
  attrs?: number[];
}

export function packMesh(mesh: MeshScratch): PackedMesh {
  return {
    vertices: new Float32Array(mesh.verts),
    ramps: new Uint32Array(mesh.ramps),
    attrs: mesh.attrs && new Float32Array(mesh.attrs),
  };
}

/** Allocate each final stream once, even when a tile contains thousands of pieces. */
export function joinMeshes(parts: PackedMesh[]): PackedMesh {
  if (parts.length === 1) return parts[0];
  let vertices = 0, ramps = 0, attrs = 0;
  for (const p of parts) {
    vertices += p.vertices.length;
    ramps += p.ramps.length;
    attrs += p.attrs?.length ?? 0;
  }
  const out = { vertices: new Float32Array(vertices), ramps: new Uint32Array(ramps), attrs: new Float32Array(attrs) };
  let v = 0, r = 0, a = 0;
  for (const p of parts) {
    out.vertices.set(p.vertices, v);
    out.ramps.set(p.ramps, r);
    v += p.vertices.length;
    r += p.ramps.length;
    if (p.attrs) {
      out.attrs.set(p.attrs, a);
      a += p.attrs.length;
    }
  }
  return out;
}
