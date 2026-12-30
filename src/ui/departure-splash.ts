import type { AircraftConfig } from '../flight/aircraft';
import type { DepartureProgress } from '../world/departure';
import type { LatLon } from '../world/geodesy';
import { airframe, evening } from './departure-art';
import { DepartureMeter } from './departure-meter';
import { t } from './i18n';
import type { Lang } from './settings';
import './departure-splash.css';

export class DepartureSplash {
  private root = document.createElement('section');
  private readonly track: HTMLDivElement;
  private readonly fill: HTMLDivElement;
  private lang: Lang = 'en';
  private last = '';
  private started = 0;
  private meter = new DepartureMeter(false);

  constructor() {
    this.root.className = 'departure';
    this.root.innerHTML = `
      <div class="scene" aria-hidden="true"><canvas class="sky"></canvas><canvas class="plane"></canvas></div>
      <header><div>SIM-UNLIMITED</div><span></span><small></small></header>
      <div class="sector" aria-hidden="true">${'<i></i>'.repeat(9)}</div>
      <div class="readout">
        <div class="phase" role="status"></div>
        <div class="track" role="progressbar" aria-valuemin="0"><div></div></div>
        <div class="counts"><span></span><span></span></div>
      </div>
      <div class="recovery" hidden><button></button><button></button></div>`;
    this.track = this.root.querySelector<HTMLDivElement>('.track')!;
    this.fill = this.track.querySelector('div')!;
    const [retry, back] = this.root.querySelectorAll('button');
    retry.onclick = () => location.reload();
    back.onclick = () => { location.hash = ''; location.reload(); };
    this.root.onkeydown = e => e.stopPropagation();
  }

  show(lang: Lang, cfg: AircraftConfig, at: LatLon, runway: boolean): void {
    const root = this.root;
    this.lang = lang;
    const opening = !root.isConnected;
    if (opening) {
      document.body.append(root);
      this.started = performance.now();
      evening(root.querySelector('canvas.sky')!);
      airframe(root.querySelector('canvas.plane')!, cfg);
    }
    root.lang = lang === 'ua' ? 'uk' : lang;
    root.querySelector('header span')!.textContent = cfg.name;
    const lat = Math.abs(at.lat).toFixed(4) + '°' + (at.lat < 0 ? 'S' : 'N');
    const lon = Math.abs(at.lon).toFixed(4) + '°' + (at.lon < 0 ? 'W' : 'E');
    root.querySelector('small')!.textContent = lat + '  ' + lon;
    this.track.setAttribute('aria-label', t(lang, 'loading'));
    const [retry, back] = root.querySelectorAll('button');
    retry.textContent = t(lang, 'retry');
    back.textContent = t(lang, 'newPoint');
    if (!opening) return;
    this.meter = new DepartureMeter(runway);
    this.track.setAttribute('aria-valuemax', String(this.meter.total));
    this.last = '';
    this.update({ cells: Array(9).fill(0), osmCount: 0, terrainCount: 0, ready: false, missing: false, retrying: false }, runway);
  }

  update(p: DepartureProgress, runway: boolean, searchingIndex = false): void {
    const { phase, osm, terrain, done } = this.meter.update(p, runway);
    const recover = p.missing || p.retrying || performance.now() - this.started > 20000;
    const key = `${done}/${phase}/${runway}/${recover}/${searchingIndex}`;
    if (this.last === key) return;
    this.last = key;
    const root = this.root;
    const searchCount = phase === 'runwaySearch' && !searchingIndex ? `  ${done}/9` : '';
    root.querySelector('.phase')!.textContent = t(this.lang, phase) + searchCount;
    this.setProgress(done);
    root.querySelectorAll('.sector i').forEach((cell, i) => cell.className = ['empty', 'osm', 'built'][this.meter.cells[i]]);
    const [osmLabel, terrainLabel] = root.querySelectorAll('.counts span');
    osmLabel.textContent = `OSM  ${runway ? '–' : osm}/9`;
    terrainLabel.textContent = `${t(this.lang, 'relief')}  ${runway ? '–' : terrain}/9`;
    root.querySelector<HTMLElement>('.recovery')!.hidden = !recover;
  }

  private setProgress(done: number): void {
    this.track.setAttribute('aria-valuenow', String(done));
    this.track.classList.toggle('complete', done === this.meter.total);
    this.fill.style.transform = `scaleX(${done / this.meter.total})`;
  }

  finish(): void {
    this.setProgress(this.meter.total);
  }

  get finishing(): boolean {
    return this.fill.getAnimations?.().some(animation => animation.playState === 'running') ?? false;
  }

  hide(): void {
    this.root.remove();
  }
}
