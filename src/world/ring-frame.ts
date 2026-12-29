type XZ = [number, number];

/** a ring's long axis (its longest edge's direction) and its extents along it and across, about its vertex mean */
export function ringFrame(ring: XZ[]): { c: XZ; u: XZ; v: XZ; u0: number; u1: number; v0: number; v1: number } {
  const n = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.length - 1 : ring.length;
  let cx = 0, cz = 0;
  for (let i = 0; i < n; i++) { cx += ring[i][0]; cz += ring[i][1]; }
  const c: XZ = [cx / n, cz / n];
  let best = 0, u: XZ = [1, 0];
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > best) { best = l; u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; }
  }
  const v: XZ = [-u[1], u[0]];
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const dx = ring[i][0] - c[0], dz = ring[i][1] - c[1];
    const pu = dx * u[0] + dz * u[1], pv = dx * v[0] + dz * v[1];
    u0 = Math.min(u0, pu); u1 = Math.max(u1, pu); v0 = Math.min(v0, pv); v1 = Math.max(v1, pv);
  }
  return { c, u, v, u0, u1, v0, v1 };
}
