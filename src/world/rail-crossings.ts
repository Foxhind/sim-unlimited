import { colour, snowy } from '../engine/palette';
import { SolidMesh } from './crane-mesher';
import { packMesh } from './mesh-buffers';
import type { OsmPoint } from './osm-types';
import { above, across, delta, dot, shift, visibleRailSite, type RailSiteGeometry, type SiteSegment } from './rail-site-geometry';
import { isRailCrossing } from './rail-sites-tags';
import type { P2 } from './ribbon-shapes';
import { fixtureFrame } from './street-fixtures';
import { BALLAST_WIDTH_M, roadLayer } from './way-styles';

const PANEL = colour(103, 102, 97);
const FOOT_PANEL = colour(153, 144, 126);
const STEEL = colour(115, 123, 125);
const WHITE = colour(233, 227, 207);
const RED = colour(190, 46, 39);
const DARK = colour(48, 48, 48);
const LENS = colour(121, 32, 30);
const MATCH_M = 2.5;
const GROUP_M = 18;

interface Crossing {
  point: OsmPoint;
  rail: SiteSegment;
  road: SiteSegment;
  trackAt: P2;
  roadAt: P2;
  foot: boolean;
}

type Barrier = 'none' | 'half' | 'double_half' | 'full' | 'gate';

function crossingBarrier(tags: OsmPoint['tags']): Barrier {
  switch (tags['crossing:barrier']) {
    case 'half': case 'double_half': case 'full': case 'gate': return tags['crossing:barrier'];
    case 'yes': return 'half';
    case 'no': return 'none';
    default:
      return tags.level_crossing === 'automatic_barrier' ? 'half'
        : tags.level_crossing === 'manual_barrier' ? 'full' : 'none';
  }
}

function warningLights(tags: OsmPoint['tags']): boolean {
  if (tags['crossing:light']) return tags['crossing:light'] === 'yes';
  return tags.crossing === 'traffic_signals' || tags['crossing:signals'] === 'yes' ||
    tags.level_crossing === 'traffic_signals' || tags.level_crossing === 'automatic_barrier';
}

function crossingAt(scene: RailSiteGeometry, point: OsmPoint): Crossing | undefined {
  const { tags, at } = point;
  if (!isRailCrossing(tags) || !visibleRailSite(tags)) return undefined;
  const p = scene.project(at), layer = roadLayer(tags);
  const sameLevel = (s: SiteSegment): boolean => s.layer === layer && !s.raised;
  const rail = scene.nearest(p, MATCH_M, sameLevel);
  if (!rail) return undefined;
  const foot = tags.railway === 'crossing';
  const crosswise = (s: SiteSegment) => sameLevel(s) && Math.abs(dot(s.dir, rail.seg.dir)) < 0.96;
  const road = scene.nearest(p, MATCH_M, (s) => crosswise(s) && s.path === foot, false) ??
    (foot ? scene.nearest(p, MATCH_M, crosswise, false) : undefined);
  if (!road) return undefined;
  return { point, rail: rail.seg, road: road.seg, trackAt: rail.p, roadAt: road.p, foot };
}

function crossingDeck(mesh: SolidMesh, scene: RailSiteGeometry, site: Crossing): void {
  const { rail, road, trackAt, roadAt, foot } = site;
  const railNormal = across(rail.dir), roadNormal = across(road.dir);
  const crossAngle = dot(rail.dir, roadNormal), skew = dot(railNormal, roadNormal);
  const roadOffset = dot(delta(roadAt, trackAt), roadNormal);
  const half = road.half + 0.08;
  const outer = rail.line.tags.railway === 'tram' ? 1.47 : BALLAST_WIDTH_M / 2;
  const corner = (v: number, side: number) => shift(shift(trackAt, railNormal, v), rail.dir,
    (half * side + roadOffset - skew * v) / crossAngle);
  // Leave flangeways at the two rails (track shader centre lines at ±0.76 m).
  const bands = [[-outer, 0.45 - outer], [0.45 - outer, -0.835], [-0.685, 0.685],
    [0.835, outer - 0.45], [outer - 0.45, outer]];
  for (const [a, b] of bands) {
    scene.surface(mesh, [corner(a, -1), corner(b, -1), corner(b, 1), corner(a, 1)], (p) => {
      const t = Math.max(0, Math.min(1, dot(delta(p, rail.a), rail.dir) / rail.length));
      const offset = Math.max(0, Math.min(1, (outer - Math.abs(dot(delta(p, trackAt), railNormal))) / 0.45));
      return (1 - offset) * scene.groundAt(p) + offset * (scene.trackAt(rail, t) + 0.055) + 0.012;
    }, snowy(foot ? FOOT_PANEL : PANEL));
  }
}

function approach(mesh: SolidMesh, scene: RailSiteGeometry, site: Crossing, side: number, tags: OsmPoint['tags']): void {
  const { road, rail, roadAt, foot } = site;
  const barrier = crossingBarrier(tags), lights = warningLights(tags);
  const saltire = tags['crossing:saltire'] ? tags['crossing:saltire'] === 'yes' : !foot;
  if (!saltire && !lights && barrier === 'none') return;
  const extent = rail.line.tags.railway === 'tram' ? 1.5 : BALLAST_WIDTH_M / 2;
  const normal: P2 = [road.dir[0] * side, road.dir[1] * side];
  const outer = across(normal);
  const handed = (tags.driving_side ?? road.line.tags.driving_side) === 'left' ? -1 : 1;
  const half = road.half + (foot ? 0.27 : 0.55);
  const setback = (extent + Math.abs(dot(outer, across(rail.dir))) * half) /
    Math.abs(dot(normal, across(rail.dir))) + (foot ? 0.65 : 1.1);
  const centre = shift(roadAt, normal, setback);
  const frameAt = (lateral: number, extra = 0) => {
    const p = shift(shift(centre, outer, lateral), normal, extra);
    return fixtureFrame(above(p, scene.groundAt(p)), normal);
  };

  if (saltire || lights) {
    const frame = frameAt(half * handed, 0.6);
    const height = foot ? 2.1 : 2.65;
    frame.block(mesh, 0, 0, 0.11, 0.11, -0.14, height, STEEL);
    if (saltire) {
      for (const slope of [-1, 1]) {
        const a = frame.at(-0.63, height - 0.39 * slope, 0.1), b = frame.at(0.63, height + 0.39 * slope, 0.1);
        mesh.beam(a, b, 0.055, 0.18, RED);
        mesh.beam(frame.at(-0.58, height - 0.36 * slope, 0.133 + 0.003 * slope),
          frame.at(0.58, height + 0.36 * slope, 0.133 + 0.003 * slope), 0.018, 0.108, WHITE);
      }
    }
    if (lights) {
      frame.block(mesh, 0, 0.12, 0.83, 0.18, height - 0.86, height - 0.42, DARK);
      for (const x of [-0.21, 0.21]) {
        frame.block(mesh, x, 0.23, 0.23, 0.08, height - 0.77, height - 0.53, LENS);
        frame.block(mesh, x, 0.31, 0.3, 0.27, height - 0.56, height - 0.47, DARK);
      }
    }
  }
  if (barrier === 'none') return;
  const gate = barrier === 'gate';
  for (const bank of barrier === 'double_half' ? [handed, -handed] : [handed]) {
    const frame = frameAt(half * bank);
    frame.block(mesh, 0, 0, gate ? 0.17 : 0.36, 0.33, -0.12, 1.08, STEEL);
    const span = Math.min(14, (barrier === 'full' || gate ? 2 : 1) * half - 0.17);
    const arm = (d: number, y = 0) => gate ? frame.at(0, 0.93 + y, d) : frame.at(bank * d * 0.12, 0.98 + y + d * 0.993, 0);
    const pieces = Math.max(3, Math.ceil(span / 0.62));
    for (let i = 0; i < pieces; i++) {
      const a = span * i / pieces, b = span * (i + 1) / pieces;
      mesh.beam(arm(a), arm(b), 0.1, 0.14, i % 2 ? WHITE : RED);
    }
    if (gate) mesh.beam(arm(0, -0.47), arm(span, -0.47), 0.075, 0.1, WHITE);
  }
}

export function buildRailCrossings(scene: RailSiteGeometry, points: readonly OsmPoint[]) {
  const mesh = new SolidMesh();
  const sites: Crossing[] = [];
  for (const point of points) {
    const site = crossingAt(scene, point);
    if (!site) continue;
    if (sites.some((other) => other.foot === site.foot && other.rail.layer === site.rail.layer &&
      Math.hypot(...delta(other.trackAt, site.trackAt)) < 1.1)) continue;
    crossingDeck(mesh, scene, site);
    sites.push(site);
  }
  for (const site of sites) {
    const { point, roadAt, road, foot } = site;
    if (!scene.owns(point.at)) continue;
    const along = road.dir, normal = across(along);
    const group = sites.filter((other) => other !== site && other.foot === foot && other.rail.layer === site.rail.layer &&
      Math.abs(dot(other.road.dir, along)) > 0.94 && Math.abs(dot(other.rail.dir, site.rail.dir)) > 0.9 &&
      Math.abs(dot(delta(other.roadAt, roadAt), normal)) < 1.7 &&
      Math.abs(dot(delta(other.roadAt, roadAt), along)) < GROUP_M);
    const data = group.map(({ point: p }) => p.tags);
    const tags = { ...Object.assign({}, ...data), ...point.tags };
    for (const side of [-1, 1]) {
      if (group.some((other) => side * dot(delta(other.roadAt, roadAt), along) > 0.5)) continue;
      approach(mesh, scene, site, side, tags);
    }
  }
  return packMesh(mesh);
}
