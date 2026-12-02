import { AIRCRAFT, AIRCRAFT_ORDER } from '../flight/aircraft';
import type { LatLon } from '../world/geodesy';
import { TIMES_OF_DAY } from '../world/time-of-day';
import { WEATHER_PRESETS } from '../world/weather-preset';
import { AIRPORTS, Departures, sameDeparture, type Departure } from './departures';
import { Geocoder } from './geocode';
import { parseMapLink } from './map-links';
import { t, type StringKey } from './i18n';
import type { FlightConfig } from './menu';
import type { MenuRect } from './menu-panorama';
import type { Minimap } from './minimap';
import type { Lang } from './settings';
import './start-menu.css';

const TIME = { real: 'todReal', morning: 'todMorning', day: 'todDay', evening: 'todEvening', night: 'todNight' } as const;
const WX = { real: 'wxReal', clear: 'wxClear', cloudy: 'wxCloudy', rain: 'wxRain', snow: 'wxSnow', storm: 'wxStorm' } as const;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const item = document.createElement(tag);
  item.className = cls;
  item.textContent = text;
  return item;
}
function button(text: string, action: () => void, cls = '') {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', action);
  return b;
}
function sentence(text: string) {
  return text.charAt(0) + text.slice(1).toLowerCase();
}
function coords(p: Departure) { return `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`; }

export class StartMenu {
  readonly root = el('main', 'flight-menu');
  private geocoder = new Geocoder();
  private request = 0;
  private label(key: StringKey): string { return t(this.lang, key); }
  private field: HTMLInputElement;
  private map: HTMLElement;
  private hero: HTMLElement;
  private aircraftWindow: HTMLElement;

  constructor(readonly lang: Lang, private cfg: FlightConfig, private places: Departures, private chart: Minimap, settings: () => void, fly: () => void, credit: string) {
    const r = this.root;
    r.lang = lang === 'ua' ? 'uk' : lang;
    r.tabIndex = -1;
    r.innerHTML = `
      <div class="flight-scroll">
        <header class="flight-hero"><div class="flight-width flight-hero-inner">
          <div class="flight-brand"><h1>SIM-UNLIMITED</h1><p></p></div>
          <div class="aircraft-window" aria-hidden="true"></div>
        </div></header>
        <div class="flight-width flight-columns">
          <section class="departure-panel">
            <div class="departure-top"><div class="flight-kicker" data-id="departure-label"></div></div>
            <div class="departure-heading"><h2 data-id="current" tabindex="-1" aria-live="polite"></h2><span data-id="coordinates"></span></div>
            <form class="place-search"><input type="search" enterkeyhint="search" autocomplete="off" spellcheck="false"><button type="submit"></button></form>
            <small id="place-hint"></small><p class="place-status" role="status"></p><div class="place-results"></div>
            <div class="place-shortcuts"></div>
            <details class="map-disclosure"><summary></summary><div class="chart-frame"><div class="departure-map" tabindex="0"></div><div class="map-tools"></div></div><small></small></details>
          </section>
          <section class="aircraft-panel">
            <div class="flight-kicker" data-id="aircraft-label"></div>
            <div class="aircraft-choice"><h2></h2><div class="aircraft-arrows"></div></div>
            <p class="aircraft-role"></p><div class="aircraft-variants"></div>
            <div class="launch-mode"></div>
            <details class="flight-conditions"><summary><span></span><small></small></summary><div></div></details>
            <details class="flight-help"><summary></summary><p></p></details>
          </section>
        </div>
      </div>
      <footer class="flight-footer"><div class="flight-width"><div class="flight-ticket"></div><div class="flight-actions"></div><small></small></div></footer>`;
    this.hero = this.get('.flight-hero');
    this.aircraftWindow = this.get('.aircraft-window');
    this.map = this.get('.departure-map');
    this.field = this.get('input');
    const title = (key: StringKey) => sentence(this.label(key));
    this.get('.flight-hero p').textContent = title('subtitle');
    this.get('[data-id=departure-label]').textContent = this.label('location');
    this.get('[data-id=aircraft-label]').textContent = title('aircraft');
    this.field.placeholder = this.label('searchHint');
    this.field.setAttribute('aria-label', this.label('searchHint'));
    this.field.setAttribute('aria-describedby', 'place-hint');
    this.get('#place-hint').textContent = this.label('searchFormats');
    if (window.isSecureContext && navigator.geolocation) {
      this.get('.departure-top').append(button('◎ ' + this.label('nearby'), () => this.locate(), 'locate-action'));
    }
    this.get('.place-search button').textContent = title('search');
    this.get('.place-search').addEventListener('submit', e => { e.preventDefault(); void this.search(); });
    this.field.addEventListener('input', () => {
      this.cancelSearch();
      const query = this.field.value.trim().toLocaleLowerCase();
      if (!query) return;
      const list = this.get('.place-results');
      for (const p of this.knownPlaces()) {
        if (this.matches(p, query)) list.append(button(this.name(p) + ' · ' + (p.id === 'custom' ? coords(p) : p.id), () => this.choose(p)));
      }
    });
    this.get('.map-disclosure summary').textContent = this.label('departureMap');
    this.get('.map-disclosure small').textContent = this.label('pickOnMap');
    this.get<HTMLDetailsElement>('.map-disclosure').open = matchMedia('(min-width: 820px)').matches;
    this.bindMap();
    const arrows = this.get('.aircraft-arrows');
    for (const [dir, label] of [[-1, this.label('previousAircraft')], [1, this.label('nextAircraft')]] as const) {
      const b = button(dir < 0 ? '←' : '→', () => this.step(dir));
      b.setAttribute('aria-label', label);
      arrows.append(b);
    }
    this.get('.flight-conditions summary span').textContent = this.label('flightConditions');
    this.get('.flight-help summary').textContent = t(lang, 'controlsHelp');
    this.get('.flight-help').addEventListener('toggle', () => {
      const keys: StringKey[] = matchMedia('(pointer: coarse)').matches ? ['helpTouch'] : navigator.getGamepads?.().some(p => p) ? ['helpPad'] : ['helpFly', 'helpKeys', 'helpAp', 'helpNav'];
      this.get('.flight-help p').textContent = keys.map(k => t(lang, k)).join('\n');
    });
    this.get('.flight-actions').append(button(title('settings'), settings), button(title('fly') + '  →', () => { places.select(places.current); fly(); }, 'fly-action'));
    this.get('.flight-footer small').textContent = credit;
    r.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.target === this.field) {
        if (e.key === 'Escape') { this.cancelSearch(); this.field.blur(); r.focus({ preventScroll: true }); }
      } else if ((e.target === r || (e.target instanceof Element && e.target.closest('.aircraft-choice'))) && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        this.step(e.key === 'ArrowLeft' ? -1 : 1);
      }
    });
    document.body.append(r);
    this.renderAircraft();
    this.renderPlace();
    r.focus({ preventScroll: true });
  }

  private get<T extends HTMLElement = HTMLElement>(selector: string): T { return this.root.querySelector<T>(selector)!; }

  private name(p: Departure): string {
    return p.id === 'LOWI' ? this.label('lowi') : p.id === 'LTBS' ? this.label('ltbs') : p.name || this.label('custom');
  }

  private cancelSearch(): void {
    this.request++;
    this.get('.place-results').replaceChildren();
    this.get<HTMLButtonElement>('.place-search button').disabled = false;
    this.status('');
  }

  status(message: string): void { this.get('.place-status').textContent = message; }

  choose(place: Departure, keepZoom = false): boolean {
    if (Math.abs(place.lat) > 85) { this.status(this.label('outOfRange')); return false; }
    this.places.select(place);
    this.field.value = '';
    this.cancelSearch();
    this.renderPlace(keepZoom);
    this.get('[data-id=current]').focus({ preventScroll: true });
    return true;
  }

  private renderPlace(keepZoom = false): void {
    const p = this.places.current;
    this.chart.setView(p, keepZoom ? this.chart.spanM : 120000);
    this.get('[data-id=current]').textContent = this.name(p);
    this.get('[data-id=coordinates]').textContent = (p.id === 'custom' ? '' : p.id + '  ·  ') + coords(p);
    this.updateTicket();
    const links = this.get('.place-shortcuts');
    links.replaceChildren();
    const group = (label: string, list: Departure[]) => {
      if (!list.length) return;
      const row = el('div', 'place-row');
      row.append(el('small', '', label));
      for (const item of list) {
        const b = button(item.id === 'custom' && !item.name ? coords(item) : this.name(item), () => this.choose(item));
        if (item.id !== 'custom') b.append(el('span', '', item.id));
        b.setAttribute('aria-pressed', String(sameDeparture(item, p)));
        row.append(b);
      }
      links.append(row);
    };
    group(this.label('recentPlaces'), this.places.recent);
    group(this.label('airports'), AIRPORTS.filter(a => !this.places.recent.some(p => sameDeparture(a, p))));
  }

  private bindMap(): void {
    const chart = this.chart, map = this.map;
    const tools = this.get('.map-tools');
    const control = (symbol: string, label: string, act: () => void) => {
      const b = button(symbol, act);
      b.setAttribute('aria-label', label);
      b.title = label;
      tools.append(b);
    };
    control('+', this.label('zoomIn'), () => chart.setView(chart.center, Math.max(7500, chart.spanM / 2)));
    control('−', this.label('zoomOut'), () => chart.setView(chart.center, Math.min(960000, chart.spanM * 2)));
    control('◎', this.label('centerDeparture'), () => chart.setView(this.places.current, chart.spanM));
    map.setAttribute('aria-label', this.label('departureMap'));
    const pan = (from: LatLon, dx: number, dy: number) => {
      const degrees = chart.spanM / (111320 * map.clientHeight);
      const lat = Math.max(-85, Math.min(85, from.lat + dy * degrees));
      const lon = (from.lon - dx * degrees / Math.max(0.2, Math.cos(from.lat * Math.PI / 180)) + 540) % 360 - 180;
      chart.setView({ lat, lon }, chart.spanM);
    };
    let drag: { x: number; y: number; center: LatLon; moved: boolean } | null = null;
    map.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, center: chart.center, moved: false };
      map.setPointerCapture(e.pointerId);
    });
    map.addEventListener('pointermove', e => {
      if (!e.isPrimary || !drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.moved ||= Math.hypot(dx, dy) > 6;
      if (drag.moved) pan(drag.center, dx, dy);
    });
    map.addEventListener('lostpointercapture', () => { drag = null; });
    map.addEventListener('pointerup', e => {
      if (!e.isPrimary || !drag || drag.moved) return;
      const b = map.getBoundingClientRect();
      const p = chart.pick(e.clientX, e.clientY, b.x, b.y, b.width);
      if (p) this.choose({ id: 'custom', name: '', lat: p.lat, lon: (p.lon + 540) % 360 - 180 }, true);
    });
    map.addEventListener('keydown', e => {
      const offset: Record<string, [number, number]> = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] };
      if (offset[e.key]) { e.preventDefault(); pan(chart.center, ...offset[e.key]); }
      if (e.key === 'Enter') this.choose({ ...chart.center, id: 'custom', name: '' }, true);
    });
  }

  private knownPlaces(): Departure[] {
    return [...this.places.recent, ...AIRPORTS.filter(a => !this.places.recent.some(p => sameDeparture(a, p)))];
  }

  private matches(p: Departure, query: string, exact = false): boolean {
    const names = [p.name, this.name(p), p.id === 'custom' ? coords(p) : p.id];
    return names.some(s => exact ? s.toLocaleLowerCase() === query : s.toLocaleLowerCase().includes(query));
  }

  private locate(): void {
    this.cancelSearch();
    const id = this.request;
    this.status(this.label('locating'));
    navigator.geolocation.getCurrentPosition(position => {
      if (id === this.request) this.choose({ id: 'custom', name: '', lat: position.coords.latitude, lon: position.coords.longitude });
    }, () => { if (id === this.request) this.status(this.label('locateError')); }, { timeout: 10000, maximumAge: 60000 });
  }

  private async search(): Promise<void> {
    const q = this.field.value.trim();
    if (!q) { this.field.focus(); return; }
    this.cancelSearch();
    const parsed = parseMapLink(q);
    if (parsed) { this.choose({ lat: parsed.lat, lon: parsed.lon, name: '', id: 'custom' }); return; }
    if (/^https?:\/\//i.test(q)) { this.status(sentence(t(this.lang, 'pasteError'))); return; }
    const lower = q.toLocaleLowerCase();
    const known = this.knownPlaces().find(p => this.matches(p, lower, true));
    if (known) { this.choose(known); this.field.blur(); return; }
    const id = this.request;
    const submit = this.get<HTMLButtonElement>('.place-search button');
    submit.disabled = true;
    this.status(sentence(t(this.lang, 'searching')));
    try {
      const found = await this.geocoder.search(q, this.lang === 'ua' ? 'uk' : this.lang);
      if (id !== this.request) return;
      if (!found.length) { this.status(sentence(t(this.lang, 'searchNone'))); return; }
      if (found.length === 1) { this.choose({ ...found[0], id: 'custom' }); this.field.blur(); return; }
      this.status(t(this.lang, 'searchCredit'));
      const list = this.get('.place-results');
      for (const p of found) {
        const b = button(p.name, () => this.choose({ ...p, id: 'custom' }));
        if (p.where) b.append(el('small', '', p.where));
        list.append(b);
      }
      list.querySelector('button')?.focus();
    } catch { if (id === this.request) this.status(sentence(t(this.lang, 'searchError'))); }
    finally { if (id === this.request) submit.disabled = false; }
  }

  private updateTicket(): void {
    this.get('.flight-ticket').textContent = this.name(this.places.current) + '  /  ' + AIRCRAFT[this.cfg.aircraft].name;
  }

  private step(dir: number): void {
    const index = (AIRCRAFT_ORDER.indexOf(this.cfg.aircraft) + dir + AIRCRAFT_ORDER.length) % AIRCRAFT_ORDER.length;
    Object.assign(this.cfg, { aircraft: AIRCRAFT_ORDER[index], insignia: '', loadout: '' });
    this.renderAircraft();
    this.updateTicket();
  }

  private group<T extends string | number>(parent: HTMLElement, label: StringKey, items: readonly T[], current: T, name: (v: T) => string, select: (v: T) => void): void {
    const field = el('fieldset');
    field.append(el('legend', '', sentence(t(this.lang, label))));
    for (const item of items) {
      const b = button(name(item), () => {
        select(item);
        field.querySelectorAll('button').forEach(node => node.setAttribute('aria-pressed', String(node === b)));
        this.conditionSummary();
      });
      b.setAttribute('aria-pressed', String(item === current));
      field.append(b);
    }
    parent.append(field);
  }

  private conditionSummary(): void {
    const c = this.cfg;
    const items = [c.timeOfDay === 'real' ? this.label('now') : sentence(t(this.lang, TIME[c.timeOfDay])), c.weather === 'real' ? this.label('liveWeather') : sentence(t(this.lang, WX[c.weather])), '×' + c.timeAccel];
    this.get('.flight-conditions summary small').textContent = items.join(' · ');
  }

  private renderAircraft(): void {
    const c = this.cfg, ac = AIRCRAFT[c.aircraft];
    this.get('.aircraft-choice h2').textContent = ac.name;
    this.get('.aircraft-role').textContent = sentence(t(this.lang, `acRole_${c.aircraft}` as StringKey));
    const variants = this.get('.aircraft-variants');
    variants.replaceChildren();
    for (const [field, key, items] of [['insignia', 'insignia', ac.insignia], ['loadout', 'loadout', ac.loadouts]] as const) {
      if (items && items.length > 1) this.group(variants, key, items.map(i => i.id), c[field] || items[0].id, id => items.find(i => i.id === id)!.name, v => { c[field] = v; });
    }
    const mode = this.get('.launch-mode');
    mode.replaceChildren();
    this.group(mode, 'startMode', ['runway', 'air'] as const, c.startMode, k => this.label(k), v => { c.startMode = v; });
    const conditions = this.get('.flight-conditions > div');
    conditions.replaceChildren();
    this.group(conditions, 'timeOfDay', TIMES_OF_DAY, c.timeOfDay, k => sentence(t(this.lang, TIME[k])), v => { c.timeOfDay = v; });
    this.group(conditions, 'weather', WEATHER_PRESETS, c.weather, k => sentence(t(this.lang, WX[k])), v => { c.weather = v; });
    this.group(conditions, 'time', [1, 10, 60, 600], c.timeAccel, v => '×' + v, v => { c.timeAccel = v; });
    this.conditionSummary();
  }

  hide(): void {
    this.cancelSearch();
    this.root.hidden = true;
  }

  /** Read the native scroll layout in the same frame as the WebGL camera and map. */
  geometry(scale: number) {
    const rect = (element: HTMLElement): MenuRect => {
      const r = element.getBoundingClientRect();
      return { x: r.x * scale, y: r.y * scale, w: r.width * scale, h: r.height * scale };
    };
    return { banner: rect(this.hero), preview: rect(this.aircraftWindow), map: this.get<HTMLDetailsElement>('.map-disclosure').open ? rect(this.map) : null };
  }
}
