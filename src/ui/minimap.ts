import { FontRenderer, HUD_AMBER, HUD_GREEN, HUD_WHITE } from '../engine/font';
import { VectorRenderer } from '../engine/vector';
import { MENU, RAMP, rampIndex } from '../engine/palette';
import { tileForLatLon, type LatLon, type Tile } from '../world/geodesy';
import { demSampler, type HeightSampler } from '../world/terrain-source';
import {
  featureName, KIND_PRIORITY, mapLevelForSpan, MapFeatureSource, type MapBox, type MapFeature, type MapLevel,
} from '../world/map-features';
import { PmtilesOsm } from '../world/osm-pmtiles';
import { offsetLatLon, type Navaid } from '../flight/navaids';
import type { TrafficMapItem } from '../flight/air-traffic-types';

/** Q22: fixed reference airfields until the M6 global index. */
/**
 * Reference airfields: lat/lon is the aerodrome reference point (mid-runway), hdg the true heading
 * of the takeoff runway, rwyLat/rwyLon the start of that runway (its OSM centreline end) for a runway start.
 */
export const AIRFIELDS = [
  { icao: 'LTBS', name: 'DALAMAN', lat: 36.7131, lon: 28.7925, hdg: 15, rwyLat: 36.70021, rwyLon: 28.78807 },
  { icao: 'LOWI', name: 'INNSBRUCK', lat: 47.2603, lon: 11.3439, hdg: 261, rwyLat: 47.26161, rwyLon: 11.35703 },
] as const;

/** map cells down the map (the start-screen and corner maps) */
const N = 96;

/** settlements and airfields for every map: the prepared places.json beside our PMTiles archives */
let sharedFeatures: MapFeatureSource | undefined;
function defaultFeatureSource(): MapFeatureSource {
  if (!sharedFeatures) {
    const archives = new PmtilesOsm();
    sharedFeatures = new MapFeatureSource((box) => archives.placesUrls(box));
  }
  return sharedFeatures;
}

/** dark halo behind labels so they read over any terrain colour (overlay row: daylight HULL_DARK) */
const LABEL_SHADOW = rampIndex(RAMP.HULL_DARK, 0);
const MAX_LABEL_CHARS = 12;
/** a name is cut to fit, but not below this many characters (a shorter one is never cut) */
const MIN_LABEL_CHARS = 5;

interface Label {
  text: string;
  x: number;
  y: number;
  index: number;
}
const MAX_SAMPLERS = 24;
const MISSING = -99999;

/**
 * Q32: minimap — Terrarium z3–z8 heights quantized to the terrain palette, coastline from the
 * DEM water mask, settlements and airfields from the prepared places.json (map-features.ts), the reference airfields.
 */
export class Minimap {
  center: LatLon = { lat: 47.2603, lon: 11.3439 };
  spanM = 500000;
  /** cells down the map; across it, as many as the aspect needs */
  rows = N;
  private _aspect = 1;
  /** width / height of the drawn rect: 1 a square, the screen's for the full-screen flight map */
  get aspect(): number {
    return this._aspect;
  }
  set aspect(a: number) {
    if (Math.abs(a - this._aspect) < 1e-3) return;
    this._aspect = a;
    this.dirty = true;
  }
  /** false: no terrain under the symbols, the scene shows through (the transparent full-screen map) */
  opaque = true;
  private cols = N;
  private heights = new Float32Array(N * N).fill(MISSING);
  private colors = new Uint8Array(N * N);
  private dataVersion = 0;
  private sampledVersion = -1;
  private samplers = new Map<string, HeightSampler>();
  private pending = new Set<string>();
  private zoom = 5;
  private tiles: Tile[] = [];
  private dirty = true;
  private featureLevel: MapLevel = 'region';
  private featureBox: MapBox = { west: 0, south: 0, east: 0, north: 0 };
  /** UI language for place names */
  lang = 'en';

  constructor(private readonly features: MapFeatureSource = defaultFeatureSource(), private readonly menuChart = false) {
    if (menuChart) this.rows = 64;
  }

  setView(center: LatLon, spanM: number): void {
    if (Math.abs(center.lat - this.center.lat) < 1e-6 && Math.abs(center.lon - this.center.lon) < 1e-6 && spanM === this.spanM) return;
    this.center = center;
    this.spanM = spanM;
    this.dirty = true;
  }

  /** half the shown box in degrees: spanM is the height, the width follows the aspect */
  private halves(): { halfLat: number; halfLon: number } {
    const latRad = (this.center.lat * Math.PI) / 180;
    const halfLat = this.spanM / 2 / 111320;
    return { halfLat, halfLon: (halfLat * this.aspect) / Math.max(0.2, Math.cos(latRad)) };
  }

  private layout(): void {
    const latRad = (this.center.lat * Math.PI) / 180;
    const worldM = 40075016 * Math.cos(latRad);
    const cols = Math.max(1, Math.round(this.rows * this.aspect));
    if (cols !== this.cols || this.heights.length !== this.rows * cols) {
      this.cols = cols;
      this.heights = new Float32Array(this.rows * cols);
      this.colors = new Uint8Array(this.rows * cols);
    }
    // tiles about as fine as the cells: the wider of the two spans sets the zoom
    this.zoom = Math.max(3, Math.min(8, Math.round(Math.log2((worldM * 2.5 * (this.rows / N)) / (this.spanM * Math.max(1, this.aspect))))));
    const { halfLat, halfLon } = this.halves();
    const t0 = tileForLatLon(this.center.lat + halfLat, this.center.lon - halfLon, this.zoom);
    const t1 = tileForLatLon(this.center.lat - halfLat, this.center.lon + halfLon, this.zoom);
    this.tiles = [];
    for (let x = t0.x; x <= t1.x; x++) {
      for (let y = t0.y; y <= t1.y; y++) this.tiles.push({ z: this.zoom, x, y });
    }
    this.heights.fill(MISSING);
    this.sampledVersion = -1;
    for (const t of this.tiles) void this.load(t);
    this.featureLevel = mapLevelForSpan(this.spanM);
    this.featureBox = {
      west: this.center.lon - halfLon, east: this.center.lon + halfLon,
      south: this.center.lat - halfLat, north: this.center.lat + halfLat,
    };
    this.dirty = false;
  }

  private async load(t: Tile): Promise<void> {
    const key = `${t.z}/${t.x}/${t.y}`;
    if (this.samplers.has(key) || this.pending.has(key)) return;
    this.pending.add(key);
    try {
      const sampler = await demSampler(t);
      this.samplers.set(key, sampler);
      this.dataVersion++;
      if (this.samplers.size > MAX_SAMPLERS) {
        const oldest = this.samplers.keys().next().value!;
        this.samplers.delete(oldest);
      }
    } catch {
      // tile stays MISSING; retried on next view change
    } finally {
      this.pending.delete(key);
    }
  }

  private cellLatLon(col: number, row: number): LatLon {
    const { halfLat, halfLon } = this.halves();
    return {
      lat: this.center.lat + halfLat - ((row + 0.5) / this.rows) * halfLat * 2,
      lon: this.center.lon - halfLon + ((col + 0.5) / this.cols) * halfLon * 2,
    };
  }

  private sample(): void {
    const R = this.rows, C = this.cols;
    for (let row = 0; row < R; row++) {
      for (let col = 0; col < C; col++) {
        const ll = this.cellLatLon(col, row);
        const t = tileForLatLon(ll.lat, ll.lon, this.zoom);
        const s = this.samplers.get(`${t.z}/${t.x}/${t.y}`);
        this.heights[row * C + col] = s ? s(ll.lon, ll.lat) : MISSING;
      }
    }
    for (let row = 0; row < R; row++) {
      for (let col = 0; col < C; col++) {
        const h = this.heights[row * C + col];
        let shore = false;
        if (h <= 0 && h !== MISSING) {
          for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const c2 = col + dc, r2 = row + dr;
            if (c2 >= 0 && c2 < C && r2 >= 0 && r2 < R && this.heights[r2 * C + c2] > 0) { shore = true; break; }
          }
        }
        this.colors[row * C + col] = this.color(h, shore);
      }
    }
  }

  private color(h: number, shore: boolean): number {
    if (h === MISSING) return this.menuChart ? MENU.control : rampIndex(RAMP.SKY, 1);
    if (h <= 0) return this.menuChart ? (shore ? MENU.shore : MENU.water) : rampIndex(RAMP.WATER, shore ? 11 : 7);
    if (h < 250) return this.menuChart ? MENU.plain : rampIndex(RAMP.GRASS, 7);
    if (h < 800) return this.menuChart ? MENU.forest : rampIndex(RAMP.FOREST, 8);
    if (h < 1800) return this.menuChart ? MENU.hill : rampIndex(RAMP.ROCK, 6);
    if (h < 2600) return this.menuChart ? MENU.ridge : rampIndex(RAMP.ROCK, 9);
    return this.menuChart ? MENU.summit : rampIndex(RAMP.SNOW, 10);
  }

  /** The map in the rect at (x, y), `size` wide and size / aspect high. */
  draw(vec: VectorRenderer, font: FontRenderer, x: number, y: number, size: number, u: number, marker?: LatLon, markerHdgDeg?: number): void {
    if (this.dirty) this.layout();
    const h = size / this.aspect;
    if (this.opaque) {
      const changed = this.sampledVersion !== this.dataVersion;
      if (changed) {
        this.sample();
        this.sampledVersion = this.dataVersion;
      }
      vec.indexedGrid(this.colors, this.cols, this.rows, changed, x, y, size, h);
    }
    if (this.menuChart) {
      const step = h / 4;
      for (let dx = size / 2 % step; dx < size; dx += step) vec.line(x + dx, y, x + dx, y + h, u, MENU.line);
      for (let dy = step; dy < h; dy += step) vec.line(x, y + dy, x + size, y + dy, u, MENU.line);
    }
    vec.rect(x, y, size, h, Math.max(1, u), this.menuChart ? MENU.line : HUD_GREEN);
    this.drawFeatures(vec, font, x, y, size, u);
    if (marker) {
      const p = this.project(marker, x, y, size);
      if (p) {
        if (this.menuChart && markerHdgDeg === undefined) {
          vec.circle(p[0], p[1], 8 * u, 4 * u, MENU.paper);
          vec.circle(p[0], p[1], 8 * u, 2 * u, MENU.peach);
          vec.fillRect(p[0] - 2 * u, p[1] - 2 * u, 4 * u, 4 * u, MENU.peach);
          return;
        }
        // north-up map: the triangle's nose points along the heading when one is given
        const a = ((markerHdgDeg ?? 0) * Math.PI) / 180;
        const pt = (fwd: number, side: number): [number, number] =>
          [p[0] + Math.sin(a) * fwd + Math.cos(a) * side, p[1] - Math.cos(a) * fwd + Math.sin(a) * side];
        vec.polyline([pt(6 * u, 0), pt(-4 * u, 4 * u), pt(-4 * u, -4 * u)], Math.max(1, u), this.menuChart ? MENU.peach : markerHdgDeg === undefined ? HUD_GREEN : HUD_WHITE, true);
      }
    }
  }

  /**
   * Settlements (white: city a big square, town a small one, village a dot) and airfields (amber:
   * airport a ring with a runway, airfield a ring, heliport an H), plus the reference airfields.
   * Labels go right of the symbol (left near the edge), most important first, never overlapping.
   */
  private drawFeatures(vec: VectorRenderer, font: FontRenderer, x: number, y: number, size: number, u: number): void {
    const settlement = this.menuChart ? MENU.text : HUD_WHITE;
    const airfield = this.menuChart ? MENU.peach : HUD_AMBER;
    const feats: MapFeature[] = this.features.features(this.featureBox, this.featureLevel)
      .slice()
      .sort((a, b) => KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind]);
    const refCodes = new Set<string>(AIRFIELDS.map((a) => a.icao));
    /** occupied boxes: labels block every later label, a symbol only labels no more important than it */
    const taken: Array<{ box: [number, number, number, number]; prio: number }> = [];
    const labels: Label[] = [];
    const glyph = 8 * u, lineH = 16 * u;
    const place = (text: string, px: number, py: number, r: number, index: number, prio: number): void => {
      if (!text) return;
      const ty = Math.round(py - lineH / 2);
      if (ty < y + u || ty + lineH > y + size / this.aspect - u) return;
      // right of the symbol, else left of it; a long name is cut to the room on that side
      const right = px + r + 2 * u, left = px - r - 2 * u;
      for (const side of ['right', 'left'] as const) {
        const room = side === 'right' ? x + size - u - right : left - (x + u);
        const n = Math.min(text.length, MAX_LABEL_CHARS, Math.floor(room / glyph));
        if (n < Math.min(text.length, MIN_LABEL_CHARS)) continue;
        const t = n < text.length ? text.slice(0, n - 1) + '.' : text;
        const w = t.length * glyph;
        const lx = side === 'right' ? right : left - w;
        const box: [number, number, number, number] = [lx - u, ty, lx + w + u, ty + lineH];
        if (taken.some((o) => o.prio <= prio && box[0] < o.box[2] && box[2] > o.box[0] && box[1] < o.box[3] && box[3] > o.box[1])) continue;
        taken.push({ box, prio: -1 });
        labels.push({ text: t, x: lx, y: ty, index });
        return;
      }
    };

    // symbols first; each reserves its own box so labels do not cover other symbols
    const marks: Array<{ p: [number, number]; r: number; label: string; index: number; prio: number }> = [];
    for (const af of AIRFIELDS) {
      const p = this.project(af, x, y, size);
      if (!p) continue;
      vec.fillRect(p[0] - 2 * u, p[1] - 2 * u, 4 * u, 4 * u, airfield);
      taken.push({ box: [p[0] - 2 * u, p[1] - 2 * u, p[0] + 2 * u, p[1] + 2 * u], prio: KIND_PRIORITY.airport });
      marks.push({ p, r: 2 * u, label: af.icao, index: airfield, prio: KIND_PRIORITY.airport });
    }
    const seen = new Set<string>();
    for (const f of feats) {
      if (f.code && refCodes.has(f.code)) continue;
      // an airfield crossing a tile border comes with both tiles
      const id = `${f.kind}|${f.code ?? f.names.name ?? ''}|${f.lat.toFixed(3)}|${f.lon.toFixed(3)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const p = this.project(f, x, y, size);
      if (!p) continue;
      const [px, py] = p;
      let r = u;
      let index = settlement;
      let label = featureName(f, this.lang).toUpperCase();
      switch (f.kind) {
        case 'city':
          r = 3 * u;
          vec.fillRect(px - r, py - r, 2 * r, 2 * r, settlement);
          break;
        case 'town':
          r = 2 * u;
          vec.fillRect(px - r, py - r, 2 * r, 2 * r, settlement);
          break;
        case 'village':
          r = u;
          vec.fillRect(px - u, py - u, 2 * u, 2 * u, settlement);
          break;
        case 'refugee_site':
          r = 2 * u;
          vec.line(px - r, py, px, py - r, Math.max(1, u), settlement);
          vec.line(px, py - r, px + r, py, Math.max(1, u), settlement);
          vec.line(px + r, py, px, py + r, Math.max(1, u), settlement);
          vec.line(px, py + r, px - r, py, Math.max(1, u), settlement);
          break;
        case 'airport':
          r = 4 * u;
          index = airfield;
          vec.circle(px, py, r, Math.max(1, u), airfield, 12);
          vec.line(px - r, py + r * 0.5, px + r, py - r * 0.5, Math.max(1, u), airfield);
          label = f.code ?? label;
          break;
        case 'airfield':
          r = 3 * u;
          index = airfield;
          vec.circle(px, py, r, Math.max(1, u), airfield, 10);
          label = f.code ?? label;
          break;
        case 'heliport':
          r = 2 * u;
          index = airfield;
          vec.line(px - r, py - r, px - r, py + r, Math.max(1, u), airfield);
          vec.line(px + r, py - r, px + r, py + r, Math.max(1, u), airfield);
          vec.line(px - r, py, px + r, py, Math.max(1, u), airfield);
          label = '';
          break;
      }
      const prio = KIND_PRIORITY[f.kind];
      taken.push({ box: [px - r, py - r, px + r, py + r], prio });
      marks.push({ p, r, label, index, prio });
    }
    for (const m of marks) place(m.label, m.p[0], m.p[1], m.r, m.index, m.prio);

    // the map and symbols must be under the labels: flush them, then halo, then text by colour
    vec.flush();
    for (const l of labels) {
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) font.text(l.text, l.x + dx * u, l.y + dy * u, u, LABEL_SHADOW);
    }
    for (const index of [settlement, airfield]) {
      for (const l of labels) if (l.index === index) font.text(l.text, l.x, l.y, u, index);
    }
    font.flush();
  }

  private project(ll: LatLon, x: number, y: number, size: number): [number, number] | null {
    const { halfLat, halfLon } = this.halves();
    const fx = (ll.lon - (this.center.lon - halfLon)) / (halfLon * 2);
    const fy = ((this.center.lat + halfLat) - ll.lat) / (halfLat * 2);
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
    return [x + fx * size, y + (fy * size) / this.aspect];
  }

  /** aerodromes the map has loaded for its current view (the flight map feeds the radio stations from them) */
  airfields(): Array<{ kind: string; lat: number; lon: number; code?: string; name?: string }> {
    if (this.dirty) return [];
    return this.features.features(this.featureBox, this.featureLevel)
      .filter((f) => f.kind === 'airport' || f.kind === 'airfield')
      .map((f) => ({ kind: f.kind, lat: f.lat, lon: f.lon, code: f.code, name: featureName(f, 'en') || undefined }));
  }

  /**
   * Radio stations over the map: VOR a hexagon, NDB a dotted ring, ILS a feather down the approach;
   * the tuned ones white with a line from the aircraft, the rest green. Draw after draw().
   */
  drawNav(vec: VectorRenderer, font: FontRenderer, x: number, y: number, size: number, u: number, stations: Navaid[], tuned: Set<string>, own?: LatLon): void {
    const lw = Math.max(1, u);
    const ownP = own ? this.project(own, x, y, size) : null;
    for (const n of stations) {
      const p = this.project(n, x, y, size);
      const on = tuned.has(n.id);
      const color = on ? HUD_WHITE : HUD_GREEN;
      if (n.kind === 'ILS') {
        // the feather: 10 NM back down the approach, two converging edges and the centreline
        const far = this.project(offsetLatLon(n, n.course! + 180, 18500), x, y, size);
        const l = this.project(offsetLatLon(offsetLatLon(n, n.course! + 180, 18500), n.course! - 90, 1600), x, y, size);
        const r = this.project(offsetLatLon(offsetLatLon(n, n.course! + 180, 18500), n.course! + 90, 1600), x, y, size);
        if (!p || !far) continue;
        vec.line(p[0], p[1], far[0], far[1], lw, color);
        if (l && r) vec.polyline([l, p, r], lw, color);
        if (on && ownP) vec.line(ownP[0], ownP[1], p[0], p[1], lw, HUD_WHITE);
        continue;
      }
      if (!p) continue;
      const r = 4 * u;
      if (n.kind === 'VOR') {
        const pts: [number, number][] = [];
        for (let i = 0; i < 6; i++) pts.push([p[0] + Math.cos((i * Math.PI) / 3) * r, p[1] + Math.sin((i * Math.PI) / 3) * r]);
        vec.polyline(pts, lw, color, true);
        vec.fillRect(p[0] - u, p[1] - u, 2 * u, 2 * u, color);
      } else {
        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4;
          vec.fillRect(p[0] + Math.cos(a) * r - u / 2, p[1] + Math.sin(a) * r - u / 2, u, u, color);
        }
        vec.fillRect(p[0] - u, p[1] - u, 2 * u, 2 * u, color);
      }
      if (on) {
        if (ownP) vec.line(ownP[0], ownP[1], p[0], p[1], lw, HUD_WHITE);
        font.text(n.ident, p[0] + r + 2 * u, p[1] + 2 * u, u, HUD_WHITE);
      }
    }
  }

  /**
   * AI air traffic symbols on the map: directional chevron with TCAS-style relative altitude tag.
   * Draw after drawNav().
   */
  drawTraffic(
    vec: VectorRenderer,
    font: FontRenderer,
    x: number,
    y: number,
    size: number,
    u: number,
    items: readonly TrafficMapItem[],
    ownAltM: number,
    metric: boolean,
    showLabels: boolean,
  ): void {
    const lw = Math.max(1, u);
    const cx = x + size * 0.5;
    const cy = y + (size / this.aspect) * 0.5;
    const proximityR = size * 0.25;
    for (const item of items) {
      if (item.phase === 'parked' && this.spanM > 40000) continue;
      const p = this.project(item, x, y, size);
      if (!p) continue;
      const [px, py] = p;
      const dAltM = item.altM - ownAltM;
      const ground = item.phase === 'parked' || item.phase === 'taxi_out' || item.phase === 'holding_short' || item.phase === 'lineup' || item.phase === 'taxi_in';
      const close = !ground && Math.abs(dAltM) < 600 && Math.hypot(px - cx, py - cy) < proximityR;
      const terminal = item.phase !== 'cruise' && item.phase !== 'descent';
      const color = close ? HUD_AMBER : terminal ? HUD_WHITE : HUD_GREEN;
      const r = (ground ? 2.5 : 3.5) * u;
      if (ground) {
        vec.polyline(
          [
            [px, py - r],
            [px + r, py],
            [px, py + r],
            [px - r, py],
          ],
          lw,
          color,
          true,
        );
      } else {
        const h = (item.headingDeg * Math.PI) / 180;
        const fx = Math.sin(h);
        const fy = -Math.cos(h);
        const rx = Math.cos(h);
        const ry = Math.sin(h);
        vec.polyline(
          [
            [px + fx * r, py + fy * r],
            [px - fx * r * 0.7 - rx * r * 0.7, py - fy * r * 0.7 - ry * r * 0.7],
            [px - fx * r * 0.35, py - fy * r * 0.35],
            [px - fx * r * 0.7 + rx * r * 0.7, py - fy * r * 0.7 + ry * r * 0.7],
          ],
          lw,
          color,
          true,
        );
      }
      if (showLabels && !ground) {
        const val = metric ? dAltM : dAltM * 3.28084;
        const step = Math.round(val / 100);
        const tag = `${step >= 0 ? '+' : '-'}${String(Math.min(99, Math.abs(step))).padStart(2, '0')}`;
        font.text(tag, px + 5 * u, py - 4 * u, u, color);
      }
    }
  }

  /** In-flight use: keep the view still until the aircraft drifts off-centre, so tiles aren't resampled every frame. */
  follow(pos: LatLon, spanM: number): void {
    const latRad = (this.center.lat * Math.PI) / 180;
    const dN = (pos.lat - this.center.lat) * 111320;
    const dE = (pos.lon - this.center.lon) * 111320 * Math.cos(latRad);
    if (spanM !== this.spanM || Math.hypot(dN, dE) > spanM * 0.2) this.setView(pos, spanM);
  }

  /** Q29: click the map to pick an arbitrary start point. */
  pick(px: number, py: number, x: number, y: number, size: number): LatLon | null {
    const fx = (px - x) / size;
    const fy = ((py - y) * this.aspect) / size;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
    const { halfLat, halfLon } = this.halves();
    return {
      lat: this.center.lat + halfLat - fy * halfLat * 2,
      lon: this.center.lon - halfLon + fx * halfLon * 2,
    };
  }
}
