import type { AircraftConfig } from '../flight/aircraft';
import type { DepartureProgress } from '../world/departure';
import type { LatLon } from '../world/geodesy';
import { airframe, evening } from './departure-art';
import { t } from './i18n';
import type { Lang } from './settings';
import './departure-splash.css';

export class DepartureSplash {
  private root = document.createElement('section');
  private lang: Lang = 'en';
  private last = '';
  private started = 0;

  constructor() {
    this.root.className = 'departure';
    this.root.innerHTML = `
      <div class="scene" aria-hidden="true"><canvas class="sky"></canvas><canvas class="plane"></canvas></div>
      <header><div>SIM-UNLIMITED</div><span></span><small></small></header>
      <div class="sector" aria-hidden="true">${'<i></i>'.repeat(9)}</div>
      <div class="readout">
        <div class="phase" role="status"></div>
        <div class="track" role="progressbar" aria-valuemin="0" aria-valuemax="19"><div></div></div>
        <div class="counts"><span></span><span></span></div>
      </div>
      <div class="recovery" hidden><button></button><button></button></div>`;
    const [retry, back] = this.root.querySelectorAll('button');
    retry.onclick = () => location.reload();
    back.onclick = () => { location.hash = ''; location.reload(); };
    this.root.onkeydown = e => e.stopPropagation();
  }

  show(lang: Lang, cfg: AircraftConfig, at: LatLon): void {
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
    root.querySelector('.track')!.setAttribute('aria-label', t(lang, 'loading'));
    const [retry, back] = root.querySelectorAll('button');
    retry.textContent = t(lang, 'retry');
    back.textContent = t(lang, 'newPoint');
    if (!opening) return;
    this.last = '';
    this.update({ cells: Array(9).fill(0), osmCount: 0, terrainCount: 0, ready: false, missing: false, retrying: false }, false);
  }

  update(p: DepartureProgress, runway: boolean): void {
    const phase = p.missing ? 'noCoverage' : p.retrying ? 'tileRetry' : runway ? 'runwaySearch'
      : p.ready ? 'firstFrame' : p.terrainCount === 9 ? 'assembling' : 'loading';
    const recover = p.missing || p.retrying || performance.now() - this.started > 20000;
    const key = p.cells.join('') + phase + recover;
    if (this.last === key) return;
    this.last = key;
    const root = this.root;
    root.querySelector('.phase')!.textContent = t(this.lang, phase);
    const done = p.osmCount + p.terrainCount;
    root.querySelector('.track')!.setAttribute('aria-valuenow', String(done));
    // Two uploads per tile. Reserve the last step for presentation of the flight frame.
    root.style.setProperty('--progress', (100 * done / 19) + '%');
    root.querySelectorAll('.sector i').forEach((cell, i) => cell.className = ['empty', 'osm', 'built'][p.cells[i]]);
    const [osm, terrain] = root.querySelectorAll('.counts span');
    osm.textContent = `OSM  ${p.osmCount}/9`;
    terrain.textContent = `${t(this.lang, 'relief')}  ${p.terrainCount}/9`;
    root.querySelector<HTMLElement>('.recovery')!.hidden = !recover;
  }

  finish(): void {
    this.root.querySelector('.track')!.setAttribute('aria-valuenow', '19');
    this.root.style.setProperty('--progress', '100%');
  }

  hide(): void {
    this.root.remove();
  }
}
