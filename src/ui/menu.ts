import { FontRenderer } from '../engine/font';
import { VectorRenderer } from '../engine/vector';
import { MENU } from '../engine/palette';
import type { MenuRect } from './menu-panorama';
import type { Input } from '../engine/input';
import { NO_INSETS, type Insets } from './touch';
import { movedAxis, padAxes, padCodeLabel, PAD_AXIS_ROLES, type PadAxisRole } from '../flight/gamepad';
import type { HdrBlocker } from '../engine/output-mode';
import { t, type StringKey } from './i18n';
import { saveSettings, type Settings } from './settings';
import { DENSITY_MAX, DENSITY_STEP, type DensitySetting, type GraphicsPreferences } from './graphics-settings';
import { Minimap } from './minimap';
import { MAP_SOURCE_NAME, parseMapLink } from './map-links';
import { Departures } from './departures';
import { StartMenu } from './start-menu';
import type { LatLon } from '../world/geodesy';
import { DETAIL_MODES, detailFor } from '../world/detail';
import type { TimeOfDay } from '../world/time-of-day';
import type { WeatherPreset } from '../world/weather-preset';
import { DEFAULT_AIRCRAFT, type AircraftId } from '../flight/aircraft';
import { DEFAULT_BINDINGS, type Action, type Controls } from '../flight/controls';

export type MenuScreen = 'consent' | 'start' | 'settings' | 'pause' | 'crashed' | 'none';

export interface FlightConfig {
  aircraft: AircraftId;
  /** national markings and loadout of that aircraft ('' = its defaults) */
  insignia: string;
  loadout: string;
  location: 'LTBS' | 'LOWI' | 'custom';
  customPoint: LatLon | null;
  startMode: 'runway' | 'air';
  timeAccel: number;
  timeOfDay: TimeOfDay;
  /** the weather flown in: the real one, or a preset in its place (world/weather-preset.ts) */
  weather: WeatherPreset;
}

export interface MenuCallbacks {
  graphics: GraphicsPreferences;
  onFly(cfg: FlightConfig): void;
  onConsent(allow: boolean): void;
  onResume(): void;
  onRestart(): void;
  onNewPoint(): void;
  onSettingsChanged(): void;
  /** why the frame is SDR though XDR may be on (renderer.hdrBlocker); null: it is HDR */
  hdrStatus(): HdrBlocker | null;
}

interface Button {
  x: number; y: number; w: number; h: number;
  label: string;
  action: () => void;
  selected: boolean;
  amber: boolean;
  /** in the screen's bottom bar: never scrolled, never hidden under it */
  fixed: boolean;
}

const REMAP_ACTIONS: Action[] = [
  'pitchUp', 'pitchDown', 'rollLeft', 'rollRight', 'yawLeft', 'yawRight',
  'throttleUp', 'throttleDown', 'gear', 'flaps', 'brakes', 'speedbrake',
  'pause', 'mute', 'camCockpit', 'camOrbit', 'camChase', 'camFlyby', 'camTower', 'camTarget',
  'camNext', 'autopilot', 'autoland', 'hudMode', 'mapMode',
];
const AXIS_KEY: Record<PadAxisRole, StringKey> = { roll: 'axisRoll', pitch: 'axisPitch', yaw: 'axisYaw', throttle: 'axisThrottle' };
/** narrower than this (text units) a screen's two columns go one under the other */
const TWO_COLUMNS = 820;

const TIME_STEPS = [1, 10, 60, 600];
export class Menu {
  screen: MenuScreen = 'none';
  config: FlightConfig = { aircraft: DEFAULT_AIRCRAFT, insignia: '', loadout: '', location: 'LOWI', customPoint: null, startMode: 'air', timeAccel: 1, timeOfDay: 'real', weather: 'real' };
  readonly minimap = new Minimap(undefined, true);
  readonly departures = new Departures(this.config);
  crashReason = '';
  /** sim clock / sun / moon summary shown on the pause screen */
  clockText = '';
  private buttons: Button[] = [];
  private remap: Action | null = null;
  /** the binding being set: a key or a gamepad button */
  private remapPad = false;
  /** the axis role being assigned, and the axes when it started */
  private remapAxis: { role: PadAxisRole; rest: number[] } | null = null;
  private bindTab: 'keyboard' | 'gamepad' = 'keyboard';
  /** how far each screen is scrolled down (when it is taller than the screen), device px */
  private scroll = 0;
  private scrollMax = 0;
  private scrolled: MenuScreen = 'none';
  /** this frame: the scroll offset applied to what is drawn, and the lowest point drawn */
  private oy = 0;
  private bottom = 0;
  /** last frame's screen size, for the scroll limits */
  private inset: Insets = NO_INSETS;
  /** a touch screen: no hover, no keyboard help */
  private touch = false;
  private controls: Controls | null = null;
  private returnTo: MenuScreen = 'start';
  private startView?: StartMenu;
  private mapRect: MenuRect | null = null;
  banner: MenuRect | null = null;
  preview: MenuRect | null = null;

  constructor(
    private font: FontRenderer,
    private vec: VectorRenderer,
    readonly settings: Settings,
    private cb: MenuCallbacks,
  ) {}

  /**
   * A map link (Google, Apple, Yandex, OSM, geo:, "lat, lon") pasted on the start screen becomes
   * the custom start point, like a click on the map. Returns false when not on the start screen.
   */
  pasteLink(text: string): boolean {
    if (this.screen !== 'start') return false;
    const L = this.settings.lang;
    const p = parseMapLink(text);
    if (!p) {
      this.startView?.status(t(L, 'pasteError'));
      return true;
    }
    const place = { id: 'custom' as const, lat: p.lat, lon: p.lon, name: '' };
    if (this.startView) {
      if (!this.startView.choose(place)) return true;
    } else if (Math.abs(place.lat) <= 85) this.departures.select(place);
    this.startView?.status(`${t(L, 'pastedPoint')} ${MAP_SOURCE_NAME[p.source]}`);
    return true;
  }

  openSettings(from: MenuScreen): void {
    this.returnTo = from;
    this.screen = 'settings';
  }

  private text(s: string, x: number, y: number, scale: number, color: number): void {
    this.font.text(s, x, y - this.oy, scale, color);
    this.bottom = Math.max(this.bottom, y + 16 * scale);
  }

  private center(s: string, cx: number, y: number, scale: number, color: number): void {
    this.text(s, cx - this.font.measure(s, scale) / 2, y, scale, color);
  }

  private button(x: number, y: number, w: number, h: number, label: string, action: () => void, selected = false, amber = false): void {
    this.buttons.push({ x, y: y - this.oy, w, h, label, action, selected, amber, fixed: this.inBar });
    if (!this.inBar) this.bottom = Math.max(this.bottom, y + h);
  }

  /** drawing the bottom bar: not scrolled */
  private inBar = false;
  /** the top of this frame's bottom bar: scrolled buttons under it are neither drawn nor pressed */
  private barTop = Infinity;

  /**
   * The screen's bottom bar from y down: what was drawn so far is put on screen, the bar's
   * backdrop covers what scrolled under it, then `draw` adds its buttons and text unscrolled.
   */
  private bar(w: number, h: number, y: number, draw: () => void): number {
    this.vec.flush();
    this.font.flush();
    this.vec.fillRect(0, y - 8 * this.u, w, h - y + 8 * this.u, MENU.panel);
    this.vec.line(0, y - 8 * this.u, w, y - 8 * this.u, Math.max(1, this.u), MENU.line);
    const oy = this.oy, bottom = this.bottom;
    this.oy = 0;
    this.inBar = true;
    draw();
    this.inBar = false;
    this.oy = oy;
    this.bottom = bottom;
    this.barTop = y - 8 * this.u;
    return y - 8 * this.u;
  }

  private remapDone(): void {
    saveSettings(this.settings);
    this.remap = null;
    this.cb.onSettingsChanged();
  }

  /** the buttons that can be seen and pressed: not scrolled under the bottom bar */
  private visible(): Button[] {
    return this.buttons.filter((b) => b.fixed || b.y + b.h <= this.barTop);
  }

  /**
   * A line broken into lines no wider than maxW: at spaces, or where it is made of groups apart by
   * two spaces or more (the help: "G GEAR  F FLAPS"), only between the groups.
   */
  private wrap(s: string, maxW: number, scale: number): string[] {
    const out: string[] = [];
    const grouped = / {2}/.test(s);
    const sep = grouped ? '  ' : ' ';
    let line = '';
    for (const word of s.split(grouped ? / {2,}/ : / +/)) {
      const next = line ? `${line}${sep}${word}` : word;
      if (line && this.font.measure(next, scale) > maxW) {
        out.push(line);
        line = word;
      } else line = next;
    }
    if (line) out.push(line);
    return out;
  }

  /** wrapped text from y down at x; returns the y under it */
  private para(s: string, x: number, y: number, maxW: number, color: number, centred = false): number {
    for (const line of this.wrap(s, maxW, this.u)) {
      if (centred) this.center(line, x + maxW / 2, y, this.u, color);
      else this.text(line, x, y, this.u, color);
      y += 18 * this.u;
    }
    return y;
  }

  /**
   * A drag or the wheel over a menu scrolls it. Called before the camera takes the mouse, so a
   * drag in the pause menu scrolls the menu and does not swing the view.
   */
  takeScroll(input: Input): void {
    if (this.screen === 'none' || this.screen === 'start') return;
    const [, dy] = input.consumeMouse();
    const wheel = input.consumeWheel();
    this.scroll = Math.max(0, Math.min(this.scrollMax, this.scroll - dy * (window.devicePixelRatio || 1) + wheel));
  }

  private drawButtons(hover: [number, number] | null): void {
    const lw = Math.max(1, this.u);
    const buttons = this.visible();
    for (const b of buttons) {
      const hov = hover && hover[0] >= b.x && hover[0] <= b.x + b.w && hover[1] >= b.y && hover[1] <= b.y + b.h;
      const fill = b.amber ? MENU.peach : b.selected || hov ? MENU.selected : MENU.control;
      this.vec.fillRect(b.x, b.y, b.w, b.h, fill);
      if (b.selected || hov) {
        this.vec.rect(b.x, b.y, b.w, b.h, lw, b.amber ? MENU.text : MENU.lavender);
      }
      if (b.selected) this.vec.fillRect(b.x, b.y, 3 * lw, b.h, MENU.lavender);
    }
    this.vec.flush();
    for (const b of buttons) {
      const tw = this.font.measure(b.label, this.u);
      this.font.text(b.label, b.x + (b.w - tw) / 2, b.y + (b.h - 16 * this.u) / 2, this.u, b.amber ? MENU.paper : MENU.text);
    }
  }

  private u = 1;

  /** Returns true when the menu consumed the frame (world still renders behind). */
  draw(w: number, h: number, u: number, cssW: number, cssH: number, input: Input, marker?: LatLon, inset: Insets = NO_INSETS, controls?: Controls): void {
    this.u = u;
    this.inset = inset;
    this.controls = controls ?? null;
    this.touch = input.device === 'touch';
    this.buttons = [];
    const sx = w / cssW, sy = h / cssH;
    let click = input.consumeClick();
    if (this.screen === 'start') {
      input.consumeKey();
      this.drawDepartureMap(w, h, u);
      return;
    }
    const hover: [number, number] | null = this.touch ? null : [input.mouseX * sx + w / 2, input.mouseY * sy + h / 2];

    if (this.remap) {
      const key = input.consumeKey();
      if (key === 'Escape') this.remap = null;
      else if (this.remapPad && (key === 'Backspace' || key === 'Delete')) {
        // a gamepad action can be left without a button
        this.settings.padBindings[this.remap] = '';
        this.remapDone();
      } else if (key && key.startsWith('Pad:') === this.remapPad) {
        (this.remapPad ? this.settings.padBindings : this.settings.bindings)[this.remap] = key;
        this.remapDone();
      }
      if (click) { this.remap = null; click = null; }
    }
    if (this.remapAxis) {
      const key = input.consumeKey();
      const pad = input.pad;
      const moved = pad ? movedAxis(this.remapAxis.rest, pad.axes) : null;
      if (moved) {
        this.settings.padAxes[this.remapAxis.role] = { i: moved.i, inv: false };
        this.remapAxis = null;
        saveSettings(this.settings);
      } else if (key === 'Escape' || click) {
        // no axis for this role
        this.settings.padAxes[this.remapAxis.role] = null;
        this.remapAxis = null;
        saveSettings(this.settings);
        click = null;
      }
    }
    const clickDev: [number, number] | null = click ? [click[0] * sx, click[1] * sy] : null;
    if (this.scrolled !== this.screen) {
      this.scrolled = this.screen;
      this.scroll = 0;
    }
    this.oy = this.scroll;
    this.bottom = 0;
    this.barTop = Infinity;

    if (this.screen === 'settings') {
      this.vec.fillRect(0, 0, w, h, MENU.paper);
      this.vec.flush();
    }
    let bar = 0;
    switch (this.screen) {
      case 'consent': this.drawConsent(w, h, u); break;
      case 'settings': bar = this.drawSettings(w, h, u, input); break;
      case 'pause': this.drawPause(w, h, u, marker); break;
      case 'crashed': this.drawCrashed(w, h, u); break;
      case 'none': break;
    }
    if (this.screen === 'none') return;
    // taller than the screen (above its bottom bar): it scrolls
    this.scrollMax = Math.max(0, this.bottom + 16 * u - (bar || h - inset.b));
    this.scroll = Math.min(this.scroll, this.scrollMax);
    if (this.scrollMax > 0) {
      // a scroll bar at the right edge
      const top = inset.t + 8 * u, len = (bar || h - inset.b) - top - 8 * u;
      const thumb = Math.max(24 * u, (len * len) / (len + this.scrollMax));
      const at = top + ((len - thumb) * this.scroll) / this.scrollMax;
      this.vec.fillRect(w - inset.r - 4 * u, at, 2 * u, thumb, MENU.muted);
    }

    this.drawButtons(hover);
    if (clickDev) {
      // a finger is wider than a pointer: a little slack round each button on a touch screen
      const s = this.touch ? 4 * u : 0;
      for (const b of this.visible()) {
        if (clickDev[0] >= b.x - s && clickDev[0] <= b.x + b.w + s && clickDev[1] >= b.y - s && clickDev[1] <= b.y + b.h + s) {
          b.action();
          break;
        }
      }
    }
    if (this.remap || this.remapAxis) {
      const msg = t(this.settings.lang, this.remapAxis ? 'moveAxis' : 'pressKey');
      const bw = this.font.measure(msg, u * 2) + 40 * u;
      this.vec.fillRect((w - bw) / 2, h * 0.45, bw, 50 * u, MENU.panel);
      this.vec.rect((w - bw) / 2, h * 0.45, bw, 50 * u, u, MENU.peach);
      this.center(msg, w / 2, h * 0.45 + 16 * u, u * 2, MENU.peach);
    }
  }

  private drawConsent(w: number, h: number, u: number): void {
    const L = this.settings.lang;
    const pw = w / u < TWO_COLUMNS ? w - this.inset.l - this.inset.r - 16 * u : w * 0.7;
    const px = (w - pw) / 2;
    const lines = t(L, 'consentBody').split('\n').flatMap((line) => this.wrap(line, pw - 32 * u, u));
    const ph = 130 * u + lines.length * 22 * u;
    const py = Math.max(this.inset.t + 8 * u, (h - ph) / 2);
    this.vec.fillRect(px, py - this.oy, pw, ph, MENU.panel);
    this.vec.rect(px, py - this.oy, pw, ph, u, MENU.line);
    this.vec.flush();
    const title = t(L, 'consentTitle');
    const scale = this.font.measure(title, u * 2) <= pw - 24 * u ? u * 2 : u;
    this.center(title, w / 2, py + 20 * u, scale, MENU.peach);
    lines.forEach((line, i) => this.center(line, w / 2, py + 64 * u + i * 22 * u, u, MENU.text));
    const bw = Math.min(180 * u, (pw - 48 * u) / 2), bh = 36 * u, y = py + ph - bh - 16 * u;
    this.button(w / 2 - bw - 8 * u, y, bw, bh, t(L, 'consentYes'), () => this.cb.onConsent(true), false, true);
    this.button(w / 2 + 8 * u, y, bw, bh, t(L, 'consentNo'), () => this.cb.onConsent(false));
  }

  /** Synchronize the DOM page and the WebGL camera before rendering either viewport. */
  layoutPreview(scale: number, credit: string): void {
    if (this.screen !== 'start') {
      if (this.startView && !this.startView.root.hidden) this.startView.hide();
      this.banner = this.preview = this.mapRect = null;
      return;
    }
    if (this.startView?.lang !== this.settings.lang) {
      this.startView?.root.remove();
      this.startView = new StartMenu(this.settings.lang, this.config, this.departures, this.minimap,
        () => this.openSettings('start'), () => this.cb.onFly({ ...this.config }), credit);
    }
    if (this.startView.root.hidden) {
      this.startView.root.hidden = false;
      this.startView.root.focus({ preventScroll: true });
    }
    const layout = this.startView.geometry(scale);
    this.banner = layout.banner;
    this.preview = layout.preview;
    this.mapRect = layout.map;
  }

  private drawDepartureMap(w: number, h: number, u: number): void {
    const edge = this.banner ? this.banner.y + this.banner.h : 0;
    this.vec.fillRect(0, edge, w, h - edge, MENU.paper);
    this.vec.flush();
    const r = this.mapRect;
    if (!r || r.y >= h || r.y + r.h <= 0 || r.h <= 0) return;
    const p = this.departures.current;
    this.minimap.aspect = r.w / r.h;
    this.minimap.lang = this.settings.lang;
    this.minimap.draw(this.vec, this.font, r.x, r.y, r.w, u, p);
  }

  /** rows of text along the screen's bottom under the menus (the attribution, in dev the stats) */
  footRows = 1;

  /** where the bottom bar of a screen this tall starts (its buttons' top): over the bottom rows */
  private barTopAhead(h: number): number {
    return h - this.inset.b - (64 + 18 * this.footRows) * this.u;
  }

  /** the settings screen; returns the top of its bottom bar */
  private drawSettings(w: number, h: number, u: number, input: Input): number {
    const L = this.settings.lang;
    const s = this.settings;
    const ins = this.inset;
    const two = w / u >= TWO_COLUMNS;
    const top = ins.t + (two ? h * 0.04 : 16 * u);
    this.center(t(L, 'settings'), w / 2, top, u * 2, MENU.peach);

    const x0 = two ? w * 0.05 : ins.l + 16 * u;
    const cw = two ? w * 0.34 : w - x0 - ins.r - 16 * u;
    const bh = 26 * u;
    let y = two ? Math.max(h * 0.13, top + 48 * u) : top + 48 * u;
    const y0 = y;
    const saveGame = (change: () => void) => {
      change();
      saveSettings(s);
      this.cb.onSettingsChanged();
    };
    const toggle = (key: StringKey, options: [string, boolean][], set: (i: number) => void): void => {
      this.text(t(L, key), x0, y, u, MENU.text);
      y += 18 * u;
      const bw = Math.min(110 * u, (cw - 6 * u * (options.length - 1)) / options.length);
      options.forEach(([lbl, sel], i) => {
        this.button(x0 + i * (bw + 6 * u), y, bw, bh, lbl, () => set(i), sel);
      });
      y += bh + 12 * u;
    };
    const onOff = (key: StringKey, enabled: boolean, set: (v: boolean) => void): void => {
      toggle(key, [[t(L, 'off'), !enabled], [t(L, 'on'), enabled]], (i) => set(i === 1));
    };
    const graphics = this.cb.graphics;
    const g = graphics.options;
    this.text(t(L, 'graphics'), x0, y, u, MENU.peach);
    y += 22 * u;
    toggle('detail', DETAIL_MODES.map((mode): [string, boolean] => {
      const km = mode === 'auto' ? t(L, 'auto') : String(detailFor(mode, false).detailRadiusM / 1000);
      return [L === 'en' ? km : km.replace('.', ','), g.detail === mode];
    }), (i) => graphics.change({ detail: DETAIL_MODES[i] }));
    onOff('shadows', g.shadows, (v) => graphics.change({ shadows: v }));
    onOff('complexClouds', g.complexClouds, (v) => graphics.change({ complexClouds: v }));
    for (const key of ['trafficDensity', 'treeDensity'] satisfies DensitySetting[]) {
      const value = g[key];
      this.text(t(L, key), x0, y, u, MENU.text);
      y += 18 * u;
      const step = (delta: number) => graphics.change({ [key]: Math.max(0, Math.min(DENSITY_MAX[key], value + delta)) });
      this.button(x0, y, 40 * u, bh, '-', () => step(-DENSITY_STEP));
      this.center(`${+value.toFixed(2)}x`, x0 + 80 * u, y + 5 * u, u, MENU.text);
      this.button(x0 + 120 * u, y, 40 * u, bh, '+', () => step(DENSITY_STEP));
      y += bh + 12 * u;
    }
    this.button(x0, y, Math.min(cw, 180 * u), bh, t(L, 'resetGraphics'), () => graphics.reset());
    y += bh + 18 * u;
    onOff('msaa', s.msaa, (v) => saveGame(() => { s.msaa = v; }));
    onOff('hdr', s.hdr, (v) => saveGame(() => { s.hdr = v; }));
    // XDR on, but the frame is SDR: say why (the browser, the screen, or still starting)
    const blocker = s.hdr ? this.cb.hdrStatus() : null;
    if (blocker !== null && blocker !== 'setting') {
      const why: Record<Exclude<HdrBlocker, 'setting'>, StringKey> = { browser: 'hdrNoBrowser', display: 'hdrNoDisplay', pending: 'hdrPending' };
      y = this.para(t(L, why[blocker]), x0, y - 6 * u, cw, MENU.muted) + 6 * u;
    }
    toggle('units', [[t(L, 'metric'), s.units === 'metric'], [t(L, 'imperial'), s.units === 'imperial']], (i) => saveGame(() => { s.units = i === 0 ? 'metric' : 'imperial'; }));
    toggle('language', [['EN', L === 'en'], ['RU', L === 'ru'], ['UA', L === 'ua']], (i) => saveGame(() => { s.lang = (['en', 'ru', 'ua'] as const)[i]; }));
    toggle('touchControls', [[t(L, 'auto'), s.touchControls === 'auto'], [t(L, 'on'), s.touchControls === 'on'], [t(L, 'off'), s.touchControls === 'off']], (i) => saveGame(() => { s.touchControls = (['auto', 'on', 'off'] as const)[i]; }));
    onOff('mouseJoystick', s.mouseJoystick, (v) => saveGame(() => { s.mouseJoystick = v; }));
    onOff('sound', s.sound, (v) => saveGame(() => { s.sound = v; }));
    onOff('airTraffic', s.airTraffic, (v) => saveGame(() => { s.airTraffic = v; }));

    // bindings (Q37): the keys, or the gamepad's buttons and axes; two columns when there is room
    const kx = two ? w * 0.46 : x0;
    const kw = two ? w * 0.49 : cw;
    let ky = two ? y0 - 4 * u : y + 8 * u;
    const tw = Math.min(140 * u, (kw - 6 * u) / 2);
    this.button(kx, ky, tw, bh, t(L, 'keyboard'), () => { this.bindTab = 'keyboard'; }, this.bindTab === 'keyboard');
    this.button(kx + tw + 6 * u, ky, tw, bh, t(L, 'gamepad'), () => { this.bindTab = 'gamepad'; }, this.bindTab === 'gamepad');
    ky += bh + 12 * u;
    const cols = kw / u >= 560 ? 2 : 1;
    const colW = kw / cols, rowH = 24 * u;
    const pad = input.pad;
    if (this.bindTab === 'gamepad') {
      ky = this.para(pad ? `${pad.id}${pad.mapping === 'standard' ? '' : ' (JOYSTICK)'}` : t(L, 'padNone'), kx, ky, kw, pad ? MENU.text : MENU.peach) + 6 * u;
      // the axes: which one drives each control, and whether it is reversed
      this.text(t(L, 'padAxes'), kx, ky, u, MENU.peach);
      ky += 20 * u;
      const axes = pad ? padAxes(pad, s.padAxes) : null;
      PAD_AXIS_ROLES.forEach((role, i) => {
        const col = i % cols, rowY = ky + Math.floor(i / cols) * rowH;
        const x = kx + col * colW;
        this.text(t(L, AXIS_KEY[role]), x, rowY + 4 * u, u, MENU.muted);
        const b = axes ? axes[role] : (s.padAxes[role] ?? null);
        const assigning = this.remapAxis?.role === role;
        this.button(x + colW - 140 * u, rowY, 78 * u, rowH - 4 * u, assigning ? '...' : b ? `A${b.i}` : '-', () => {
          if (pad) this.remapAxis = { role, rest: pad.axes.slice() };
        }, assigning);
        this.button(x + colW - 56 * u, rowY, 50 * u, rowH - 4 * u, t(L, 'invert'), () => {
          if (!b) return;
          s.padAxes[role] = { i: b.i, inv: !b.inv };
          saveSettings(s);
        }, !!b?.inv);
      });
      ky += Math.ceil(PAD_AXIS_ROLES.length / cols) * rowH + 12 * u;
    }
    const gamepad = this.bindTab === 'gamepad';
    if (!gamepad) { this.text(t(L, 'keys'), kx, ky, u, MENU.peach); ky += 20 * u; }
    REMAP_ACTIONS.forEach((a, i) => {
      const col = i % cols, row = Math.floor(i / cols);
      const x = kx + col * colW, ry = ky + row * rowH;
      this.text(t(L, a as StringKey), x, ry + 4 * u, u, MENU.muted);
      const code = gamepad ? (this.controls?.padBinding(a, s) ?? s.padBindings[a] ?? '') : s.bindings[a] ?? DEFAULT_BINDINGS[a];
      const lbl = this.remap === a ? '...' : gamepad ? (code ? padCodeLabel(code) : '-') : code.replace('Key', '').replace('Arrow', '').replace('Digit', '');
      this.button(x + colW - 84 * u, ry, 78 * u, rowH - 4 * u, lbl, () => { this.remap = a; this.remapPad = gamepad; }, this.remap === a);
    });

    const barY = this.barTopAhead(h) + 8 * u;
    return this.bar(w, h, barY, () => {
      this.button(x0, barY, 160 * u, 36 * u, t(L, 'back'), () => { this.screen = this.returnTo; });
      if (!this.touch && two) this.text(t(L, 'helpMenu'), x0 + 180 * u, barY + 10 * u, u, MENU.muted);
    });
  }

  private drawPause(w: number, h: number, u: number, marker?: LatLon): void {
    const L = this.settings.lang;
    const ins = this.inset;
    const top = ins.t + Math.max(16 * u, h * 0.06);
    this.center(t(L, 'paused'), w / 2, top, u * 3, MENU.peach);
    let y = top + 50 * u;
    if (this.clockText) {
      y = this.para(this.clockText, ins.l + 16 * u, y, w - ins.l - ins.r - 32 * u, MENU.text, true) + 8 * u;
    }
    const size = Math.min(w * 0.4, h * 0.5, w - ins.l - ins.r - 32 * u);
    const mx = w / 2 - size / 2, my = Math.max(y, h * 0.16);
    this.minimap.aspect = 1;
    if (marker) this.minimap.setView(marker, 120000);
    this.minimap.lang = this.settings.lang;
    this.minimap.draw(this.vec, this.font, mx, my - this.oy, size, u, marker);

    y = my + size + 16 * u;
    this.center(t(L, 'time'), w / 2, y, u, MENU.peach);
    y += 20 * u;
    const room = w - ins.l - ins.r - 32 * u;
    const gap = 8 * u;
    const bw = Math.min(80 * u, (room - gap * (TIME_STEPS.length - 1)) / TIME_STEPS.length);
    TIME_STEPS.forEach((s, i) => {
      this.button(w / 2 - (TIME_STEPS.length * (bw + gap) - gap) / 2 + i * (bw + gap), y, bw, 28 * u, `x${s}`, () => { this.config.timeAccel = s; }, this.config.timeAccel === s);
    });
    y += 44 * u;
    // four in a row, or two by two when they do not fit
    const items: [string, () => void, boolean][] = [
      [t(L, 'resume'), () => this.cb.onResume(), true],
      [t(L, 'restart'), () => this.cb.onRestart(), false],
      [t(L, 'newPoint'), () => this.cb.onNewPoint(), false],
      [t(L, 'settings'), () => this.openSettings('pause'), false],
    ];
    const rg = 10 * u, rh = 32 * u;
    const per = room >= 4 * 150 * u + 3 * rg ? 4 : 2;
    const rw = Math.min(150 * u, (room - rg * (per - 1)) / per);
    const x0 = w / 2 - (per * rw + (per - 1) * rg) / 2;
    items.forEach(([lbl, act, amber], i) => {
      this.button(x0 + (i % per) * (rw + rg), y + Math.floor(i / per) * (rh + rg), rw, rh, lbl, act, false, amber);
    });
  }

  private drawCrashed(w: number, h: number, u: number): void {
    const L = this.settings.lang;
    const room = w - this.inset.l - this.inset.r - 32 * u;
    let y = this.para(`${t(L, 'crash')}: ${this.crashReason}`, this.inset.l + 16 * u, h * 0.3, room, MENU.peach, true) + 16 * u;
    // side by side, or one under the other on a narrow screen
    const side = room >= 430 * u;
    const bw = side ? 200 * u : Math.min(room, 260 * u), bh = 40 * u;
    const keys = this.touch ? ['', ''] : [' (R)', ' (N)'];
    if (side) {
      this.button(w / 2 - bw - 15 * u, y, bw, bh, t(L, 'restart') + keys[0], () => this.cb.onRestart(), false, true);
      this.button(w / 2 + 15 * u, y, bw, bh, t(L, 'newPoint') + keys[1], () => this.cb.onNewPoint());
    } else {
      this.button(w / 2 - bw / 2, y, bw, bh, t(L, 'restart') + keys[0], () => this.cb.onRestart(), false, true);
      y += bh + 12 * u;
      this.button(w / 2 - bw / 2, y, bw, bh, t(L, 'newPoint') + keys[1], () => this.cb.onNewPoint());
    }
  }
}
