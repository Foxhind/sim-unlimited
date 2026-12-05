/**
 * A terrain tile's faces thinned for the far ring (terrain-mesher: the faces drawn beyond the roads'
 * radius, where a face of the full mesh is under a pixel one way or both).
 *
 * The full surface is triangulated along every cover's edge and every contour, a vertex every few
 * metres; far away most of them show nothing. A vertex goes (its edge to a neighbour collapsed, its
 * faces taken over by that neighbour) where the picture keeps its shape:
 *  - inside a patch of one colour, where the ground stays within TOL_H_M of where it was;
 *  - on the line between two colours, onto its neighbour along that line, where the line stays
 *    within TOL_LINE_M of where it ran (a straight kerb loses its vertices, a bend keeps them).
 * A vertex where three colours meet stays, and so does every locked one: the tile's border (the
 * neighbours and the skirts stand on it) and the water's edge (the water is another mesh, drawn in
 * full). No face may turn over or change its tilt by more than TILT_COS. The faces keep their own
 * colours; none is made, they only lose corners.
 */

/** the ground may move this far up or down under a vertex taken out, in all (m) */
export const TOL_H_M = 1;
/** Height tolerance used when collapsing edges for the shadow map, metres. */
export const SHADOW_TERRAIN_TOL_M = 0.08;
/** a line between two colours may move this far sideways (m) */
export const TOL_LINE_M = 1;
/** a face keeps its normal within this of what it was (cosine; 8°): its light stays the same step or the next */
export const TILT_COS = Math.cos((8 * Math.PI) / 180);
/** passes over the vertices at most (each takes out what the last one's collapses opened up) */
const MAX_PASSES = 8;

export interface LodInput {
  /** the vertices: world x, height, world z (m) */
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  z: ArrayLike<number>;
  /** a vertex that stays where it is */
  locked: (v: number) => boolean;
  /** the faces, three vertices each */
  faces: ArrayLike<number>;
  /** a face's colour class: two faces of one class are one patch (0 and up) */
  colour: ArrayLike<number>;
  /** Smooth attributes of the vertices, kept within the given tolerance when their faces are rebuilt. */
  attributes?: readonly { values: ArrayLike<number>; tolerance: number }[];
}

/**
 * The faces left, three vertices each (the input's own vertices), and for each the face of the
 * input it was: its colour, and whatever else the caller keeps by the face.
 */
export function thinFaces(input: LodInput, heightTolerance = TOL_H_M, maxEdgeM = Infinity, rimTolerance = 0): { faces: Int32Array; from: Int32Array } {
  const { x, y, z, colour, attributes } = input;
  const nv = x.length, nf = input.faces.length / 3;
  const f = Int32Array.from(input.faces as ArrayLike<number>);
  const alive = new Uint8Array(nf).fill(1);
  /** how far the ground under a face has moved already, m */
  const err = new Float32Array(nf);
  // a vertex's faces
  const fan: number[][] = Array.from({ length: nv }, () => []);
  for (let i = 0; i < nf; i++) {
    if (f[3 * i] === f[3 * i + 1] || f[3 * i + 1] === f[3 * i + 2] || f[3 * i] === f[3 * i + 2]) { alive[i] = 0; continue; }
    fan[f[3 * i]].push(i);
    fan[f[3 * i + 1]].push(i);
    fan[f[3 * i + 2]].push(i);
  }
  const locked = new Uint8Array(nv);
  for (let v = 0; v < nv; v++) if (input.locked(v)) locked[v] = 1;
  const gone = new Uint8Array(nv);

  /** twice a face's area in plan, signed, with vertex `v` taken as `u` (−1: as it is) */
  const area2 = (i: number, v: number, u: number): number => {
    let a = f[3 * i], b = f[3 * i + 1], c = f[3 * i + 2];
    if (a === v) a = u; else if (b === v) b = u; else if (c === v) c = u;
    return (x[b] - x[a]) * (z[c] - z[a]) - (x[c] - x[a]) * (z[b] - z[a]);
  };
  const normal = (a: number, b: number, c: number, out: number[]): void => {
    const e1x = x[b] - x[a], e1y = y[b] - y[a], e1z = z[b] - z[a], e2x = x[c] - x[a], e2y = y[c] - y[a], e2z = z[c] - z[a];
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x, l = Math.hypot(nx, ny, nz) || 1;
    out[0] = nx / l; out[1] = ny / l; out[2] = nz / l;
  };
  const n0 = [0, 0, 0], n1 = [0, 0, 0];
  const maxEdge2 = maxEdgeM * maxEdgeM;
  const edgeTooLong = (a: number, b: number): boolean => (x[a] - x[b]) ** 2 + (z[a] - z[b]) ** 2 > maxEdge2;
  // the vertices round a fan and, of each, its faces there (one or two) — scratch, a fan at a time
  const ring: number[] = [], ringA: number[] = [], ringB: number[] = [];
  const rim: number[] = [];
  const spokes = (v: number): boolean => {
    ring.length = ringA.length = ringB.length = rim.length = 0;
    for (const i of fan[v]) {
      for (let k = 0; k < 3; k++) {
        const w = f[3 * i + k];
        if (w === v) continue;
        const at = ring.indexOf(w);
        if (at < 0) { ring.push(w); ringA.push(i); ringB.push(-1); }
        else if (ringB[at] < 0) ringB[at] = i;
        else return false; // three faces on an edge: not a surface here
      }
    }
    for (let k = 0; k < ring.length; k++) if (ringB[k] < 0) rim.push(ring[k]);
    if (rim.length === 0) return true;
    if (rimTolerance <= 0 || rim.length !== 2) return false;
    // An open fan must be a single chain, even if separate patches touch at this vertex.
    const start = ring.indexOf(rim[0]), end = ring.indexOf(rim[1]);
    let spoke = start, face = ringA[start];
    for (let n = 0; n < fan[v].length; n++) {
      const next = ringA.findIndex((a, k) => k !== spoke && (a === face || ringB[k] === face));
      if (next === end) return n + 1 === fan[v].length;
      if (next < 0) return false;
      face = ringA[next] === face ? ringB[next] : ringA[next];
      spoke = next;
    }
    return false;
  };

  // the faces round v as they would stand on u (three corners each), a collapse at a time
  const moved: number[] = [];
  /** Height and attribute errors at a sample of the old fan, normalized to the same budget. */
  const sampleError = (px: number, pz: number, v: number, w = v): number => {
    for (let k = 0; k < moved.length; k += 3) {
      const a = moved[k], b = moved[k + 1], c = moved[k + 2];
      const d = (x[b] - x[a]) * (z[c] - z[a]) - (x[c] - x[a]) * (z[b] - z[a]);
      const w1 = ((px - x[a]) * (z[c] - z[a]) - (x[c] - x[a]) * (pz - z[a])) / d;
      const w2 = ((x[b] - x[a]) * (pz - z[a]) - (px - x[a]) * (z[b] - z[a])) / d;
      if (w1 < -1e-6 || w2 < -1e-6 || w1 + w2 > 1 + 1e-6) continue;
      let errorM = Math.abs(y[a] + (y[b] - y[a]) * w1 + (y[c] - y[a]) * w2 - (y[v] + y[w]) / 2);
      if (attributes) for (const { values, tolerance } of attributes) {
        const error = values[a] + (values[b] - values[a]) * w1 + (values[c] - values[a]) * w2 - (values[v] + values[w]) / 2;
        errorM = Math.max(errorM, Math.abs(error) * heightTolerance / tolerance);
      }
      return errorM;
    }
    return Infinity;
  };
  /**
   * v onto u, where the faces round v allow it: none turns over or tilts, and the ground stays
   * within the height tolerance of where it was — under v and under the middle of each edge that went with it
   * (between them the old faces and the new are both flat)
   */
  const tryCollapse = (v: number, u: number, rx = x[v], rz = z[v]): boolean => {
    let under = 0;
    moved.length = 0;
    for (const i of fan[v]) {
      const a = f[3 * i], b = f[3 * i + 1], c = f[3 * i + 2];
      under = Math.max(under, err[i]);
      if (a === u || b === u || c === u) continue; // goes with the edge
      const before = area2(i, -1, -1), after = area2(i, v, u);
      // it keeps its side up and some area
      if (!(before > 0 ? after > 1e-6 : after < -1e-6)) return false;
      const na = a === v ? u : a, nb = b === v ? u : b, nc = c === v ? u : c;
      if (maxEdgeM < Infinity && (edgeTooLong(u, na) || edgeTooLong(u, nb) || edgeTooLong(u, nc))) return false;
      normal(a, b, c, n0);
      normal(na, nb, nc, n1);
      if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] < TILT_COS) return false;
      moved.push(na, nb, nc);
    }
    let worst = sampleError(rx, rz, v);
    if (worst + under > heightTolerance) return false;
    for (const w of ring) {
      const edge = rim.includes(w);
      worst = Math.max(worst, sampleError(((edge ? rx : x[v]) + x[w]) / 2, ((edge ? rz : z[v]) + z[w]) / 2, v, w));
      if (worst + under > heightTolerance) return false;
    }
    if (rim.length) {
      worst = Math.hypot(worst, rx - x[v], rz - z[v]);
      if (worst + under > heightTolerance) return false;
    }
    // done: the two faces on the edge go, the rest stand on u
    const total = worst + under;
    for (const i of fan[v]) {
      const a = f[3 * i], b = f[3 * i + 1], c = f[3 * i + 2];
      if (a === u || b === u || c === u) {
        alive[i] = 0;
        for (const w of [a, b, c]) if (w !== v) { const l = fan[w]; l.splice(l.indexOf(i), 1); }
        continue;
      }
      if (a === v) f[3 * i] = u; else if (b === v) f[3 * i + 1] = u; else f[3 * i + 2] = u;
      err[i] = total;
      fan[u].push(i);
    }
    fan[v].length = 0;
    gone[v] = 1;
    return true;
  };

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let taken = 0;
    for (let v = 0; v < nv; v++) {
      if (locked[v] || gone[v] || fan[v].length < (rimTolerance > 0 ? 2 : 3) || !spokes(v)) continue;
      // the colours round it, and the spokes that are lines between two of them
      const c0 = colour[fan[v][0]];
      let c1 = -1, many = false;
      for (const i of fan[v]) {
        const c = colour[i];
        if (c === c0 || c === c1) continue;
        if (c1 < 0) c1 = c; else { many = true; break; }
      }
      if (many) continue;
      let done = false;
      if (rim.length) {
        // Keep the outline of each open patch. Only its almost-straight edge can lose a vertex.
        if (c1 >= 0) continue;
        const [p, q] = rim, dx = x[q] - x[p], dz = z[q] - z[p], len2 = dx * dx + dz * dz;
        if (len2 === 0) continue;
        const t = ((x[v] - x[p]) * dx + (z[v] - z[p]) * dz) / len2;
        if (t <= 0 || t >= 1) continue;
        const rx = x[p] + t * dx, rz = z[p] + t * dz;
        if (Math.hypot(x[v] - rx, z[v] - rz) > rimTolerance) continue;
        done = tryCollapse(v, p, rx, rz) || tryCollapse(v, q, rx, rz);
      } else if (c1 < 0) {
        // one patch: onto the first neighbour that will have it, the nearest first
        const order = ring.map((_, k) => k).sort((p, q) => (x[ring[p]] - x[v]) ** 2 + (z[ring[p]] - z[v]) ** 2 - ((x[ring[q]] - x[v]) ** 2 + (z[ring[q]] - z[v]) ** 2));
        const targets = order.map((k) => ring[k]);
        for (const u of targets) if (tryCollapse(v, u)) { done = true; break; }
      } else {
        // on a line between two colours: exactly two of its spokes are that line
        const ends: number[] = [];
        for (let k = 0; k < ring.length; k++) if (colour[ringA[k]] !== colour[ringB[k]]) ends.push(ring[k]);
        if (ends.length !== 2) continue;
        const [p, q] = ends;
        // how far v stands off the straight line from p to q, in plan
        const dx = x[q] - x[p], dz = z[q] - z[p], l2 = dx * dx + dz * dz;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((x[v] - x[p]) * dx + (z[v] - z[p]) * dz) / l2)) : 0;
        if (Math.hypot(x[v] - x[p] - dx * t, z[v] - z[p] - dz * t) > TOL_LINE_M) continue;
        done = tryCollapse(v, p) || tryCollapse(v, q);
      }
      if (done) taken++;
    }
    if (taken < nv / 200) break;
  }
  let n = 0;
  for (let i = 0; i < nf; i++) n += alive[i];
  const faces = new Int32Array(n * 3), from = new Int32Array(n);
  for (let i = 0, k = 0; i < nf; i++) {
    if (!alive[i]) continue;
    faces[3 * k] = f[3 * i]; faces[3 * k + 1] = f[3 * i + 1]; faces[3 * k + 2] = f[3 * i + 2];
    from[k++] = i;
  }
  return { faces, from };
}
