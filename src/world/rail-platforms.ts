import { surfaceMaterial } from './surface-materials';
import earcut from 'earcut';
import { colour, snowy } from '../engine/palette';
import { taggedMaterialRamp } from './building-mesher';
import { clipSegment } from './clip';
import { SolidMesh } from './crane-mesher';
import { signedOutlineDistance } from './level-outline';
import { packMesh } from './mesh-buffers';
import { parseLength } from './osm-length';
import type { OsmTileData } from './osm-types';
import { across, above, delta, dot, mixPoint, shift, visibleRailSite, type RailSiteGeometry, type SiteSegment } from './rail-site-geometry';
import { isRailPlatform } from './rail-sites-tags';
import { ribbonGeom, type P2 } from './ribbon-shapes';
import { roadLayer } from './way-styles';

type Tags = Record<string, string>;
interface Platform {
  rings: P2[][];
  tags: Tags;
}

const PLATFORM_CONCRETE = colour(155, 154, 145);
const PLATFORM_WALL = colour(111, 111, 104);
const COPING = colour(184, 180, 165);
const WARNING = colour(219, 179, 58);
const SAMPLE_STEP_M = 16;
const TRACK_SEARCH_M = 20;

function tramPlatform(tags: Tags, track?: SiteSegment): boolean {
  return tags.tram === 'yes' || track?.line.tags.railway === 'tram';
}

function platformHeight(tags: Tags, track?: SiteSegment): number {
  const height = parseLength(tags['platform:height'] ?? tags.height);
  if (height !== undefined) return Math.max(0.04, Math.min(1.8, height));
  if (tramPlatform(tags, track)) return 0.26;
  return track?.line.tags.railway === 'subway' || tags.subway === 'yes' ? 1.05 : 0.55;
}

function platformRibbon(points: P2[], width: number): P2[] {
  // Square ends and mitred corners follow the centre line. A platform has one outline.
  const { tris } = ribbonGeom(points, width / 2, { capStart: false, capEnd: false }, 1);
  const left: P2[] = [tris[0]], right: P2[] = [tris[1]];
  for (let i = 0; i + 5 < 6 * (points.length - 1); i += 6) {
    left.push(tris[i + 2]);
    right.push(tris[i + 4]);
  }
  return [...left, ...right.reverse(), left[0]];
}

function emitPlatform(mesh: SolidMesh, scene: RailSiteGeometry, { tags, rings }: Platform): void {
  const outer = rings[0];
  if (outer.length < 4) return;
  const layer = roadLayer(tags);
  const onLevel = (seg: SiteSegment): boolean => seg.layer === layer;
  const levels = new Map<string, { base: number; top: number }>();
  const at = (p: P2) => {
    const key = p.join(',');
    let result = levels.get(key);
    if (result) return result;
    const terrain = scene.groundAt(p);
    const hit = scene.nearest(p, TRACK_SEARCH_M, onLevel);
    const base = hit ? scene.trackAt(hit.seg, hit.t) : terrain;
    const top = layer > 0 && hit ? base + platformHeight(tags, hit.seg) :
      Math.max(terrain + 0.045, base + platformHeight(tags, hit?.seg));
    result = { base: (layer > 0 && hit ? base : terrain) - 0.15, top };
    levels.set(key, result);
    return result;
  };
  const ramp = surfaceMaterial(tags.surface) ?? snowy(taggedMaterialRamp(tags, ['colour', 'color'], tags.surface ?? tags.material, 0.5) ?? PLATFORM_CONCRETE);
  const flat: P2[] = [], holes: number[] = [];
  for (const ring of rings) {
    if (ring.length < 4) continue;
    if (flat.length) holes.push(flat.length);
    flat.push(...ring.slice(0, -1));
  }
  const indices = earcut(flat.flat(), holes);
  const length = (a: P2, b: P2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function top(a: P2, b: P2, c: P2): void {
    const ab = length(a, b), bc = length(b, c), ca = length(c, a);
    if (ab >= bc && ab >= ca && ab > SAMPLE_STEP_M) {
      const m = mixPoint(a, b, 0.5);
      top(a, m, c);
      top(m, b, c);
    } else if (bc >= ca && bc > SAMPLE_STEP_M) top(b, c, a);
    else if (ca > SAMPLE_STEP_M) top(c, a, b);
    else scene.surface(mesh, [a, b, c], (p) => at(p).top, ramp);
  }
  for (let i = 0; i < indices.length; i += 3) top(flat[indices[i]], flat[indices[i + 1]], flat[indices[i + 2]]);

  function edge(a: P2, b: P2, side: number): void {
    const d = length(a, b);
    if (d < 0.01) return;
    if (d > SAMPLE_STEP_M) {
      const mid = mixPoint(a, b, 0.5);
      edge(a, mid, side);
      edge(mid, b, side);
      return;
    }
    const cut = clipSegment(scene.geographic(a), scene.geographic(b), scene.bounds);
    if (!cut || cut[0] === cut[1]) return;
    const dir: P2 = [(b[0] - a[0]) / d, (b[1] - a[1]) / d], inward = across(dir);
    const [u, v] = cut.map((t) => mixPoint(a, b, t));
    const outward = above(shift([0, 0], inward, -side), 0);
    const su = at(u), sv = at(v);
    const mid = mixPoint(u, v, 0.5);
    const hit = scene.nearest(mid, 5, (seg) => onLevel(seg) && Math.abs(dot(seg.dir, dir)) > 0.86);
    const trackside = !!hit && side * dot(delta(hit.p, mid), inward) <= 0;
    const lip = trackside ? 0.12 : 0;
    mesh.face([above(u, su.base), above(u, su.top - lip), above(v, sv.top - lip), above(v, sv.base)], outward, PLATFORM_WALL);
    if (!trackside) return;
    mesh.face([above(u, su.top - lip), above(u, su.top), above(v, sv.top), above(v, sv.top - lip)], outward, COPING);
    const p = shift(a, inward, side * 0.27), q = shift(b, inward, side * 0.27);
    const r = shift(b, inward, side * 0.55), s = shift(a, inward, side * 0.55);
    if (signedOutlineDistance(rings, ...mixPoint(p, s, 0.5)) >= 0 ||
        signedOutlineDistance(rings, ...mixPoint(q, r, 0.5)) >= 0) return;
    // Match the deck's edge heights so the stripe stays visible on a grade.
    scene.surface(mesh, [p, q, r, s], (x) => {
      const t = Math.max(0, Math.min(1, dot(delta(x, u), dir) / length(u, v)));
      return su.top + t * (sv.top - su.top) + 0.018;
    }, WARNING);
  }
  for (const [i, ring] of rings.entries()) {
    let area = 0;
    for (let j = 1; j < ring.length; j++) area += ring[j - 1][0] * ring[j][1] - ring[j][0] * ring[j - 1][1];
    const side = (area >= 0 ? 1 : -1) * (i ? -1 : 1);
    for (let j = 1; j < ring.length; j++) edge(ring[j - 1], ring[j], side);
  }
}

export function buildRailPlatforms(scene: RailSiteGeometry, data: OsmTileData) {
  const platforms: Platform[] = [];
  const visible = (tags: Tags) => isRailPlatform(tags) && visibleRailSite(tags);
  for (const { tags, rings } of data.areas) {
    if (!visible(tags) || !rings[0]?.length) continue;
    platforms.push({ tags, rings: rings.map((ring) => {
      const out = ring.map(scene.project);
      const a = ring[0], b = ring[ring.length - 1];
      if (a && (a[0] !== b[0] || a[1] !== b[1])) out.push(out[0]);
      return out;
    }) });
  }
  for (const line of data.lines) {
    if (!visible(line.tags)) continue;
    const { tags } = line;
    const points: P2[] = [];
    for (const p of line.points.map(scene.project)) {
      const last = points[points.length - 1];
      if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 0.05) points.push(p);
    }
    if (points.length < 2) continue;
    const onLevel = (seg: SiteSegment) => seg.layer === roadLayer(tags);
    const [a, b] = [points[0], points[1]];
    const hit = scene.nearest(mixPoint(a, b, 0.5), TRACK_SEARCH_M, onLevel);
    const width = Math.max(0.8, Math.min(14, parseLength(tags.width) ?? (tramPlatform(tags, hit?.seg) ? 2.4 : 3.6)));
    // Give a line mapped along the track-facing edge its width on the land side.
    for (let i = 0; i < points.length; i++) {
      const local = scene.nearest(points[i], 1.35 + width / 2, onLevel);
      if (!local) continue;
      const normal = across(local.seg.dir);
      const side = dot(delta(points[i], local.p), normal) < 0 ? -1 : 1;
      points[i] = shift(points[i], normal, side * (1.35 + width / 2 - local.distance));
    }
    platforms.push({ tags, rings: [platformRibbon(points, width)] });
  }
  for (const { at, tags } of data.points) {
    if (!visible(tags)) continue;
    let p = scene.project(at);
    if (platforms.some((pf) => roadLayer(pf.tags) === roadLayer(tags) && signedOutlineDistance(pf.rings, ...p) < 5)) continue;
    const hit = scene.nearest(p, TRACK_SEARCH_M, (seg) => seg.layer === roadLayer(tags));
    if (!hit) continue;
    const normal = across(hit.seg.dir), side = dot(delta(p, hit.p), normal) < 0 ? -1 : 1;
    const tram = tramPlatform(tags, hit.seg);
    const width = Math.max(0.8, Math.min(10, parseLength(tags.width) ?? (tram ? 2.4 : 3.6)));
    const half = Math.max(2, Math.min(60, (parseLength(tags.length) ?? (tram ? 15 : 32)) / 2));
    if (hit.distance < width / 2 + 1.35) p = shift(p, normal, side * (width / 2 + 1.35 - hit.distance));
    platforms.push({ tags, rings: [platformRibbon([shift(p, hit.seg.dir, -half), shift(p, hit.seg.dir, half)], width)] });
  }
  const mesh = new SolidMesh();
  for (const platform of platforms) emitPlatform(mesh, scene, platform);
  return { mesh: packMesh(mesh), platforms };
}
