import type { DepartureProgress } from '../world/departure';

/** Display milestones only. Flight readiness always comes from the live departure snapshot. */
export class DepartureMeter {
  readonly cells = Array<number>(9).fill(0);
  private searched = 0;
  private readonly searchSteps: number;
  readonly total: number;

  constructor(searchRunway: boolean) {
    // The runway search covers a provisional area. Only the final grid earns tile milestones.
    this.searchSteps = searchRunway ? this.cells.length : 0;
    this.total = this.searchSteps + 2 * this.cells.length + 1; // last step: resolved cockpit frame
  }

  update(p: DepartureProgress, searching: boolean) {
    if (searching) {
      this.searched = Math.max(this.searched, p.osmCount);
    } else {
      this.searched = this.searchSteps;
      for (let i = 0; i < this.cells.length; i++) {
        this.cells[i] = Math.max(this.cells[i], p.cells[i]);
      }
    }
    const osm = this.cells.filter(c => c >= 1).length;
    const terrain = this.cells.filter(c => c === 2).length;
    // Rebuilds can come in bursts. Keep the phase stable until all surfaces are current.
    const phase = p.missing ? 'noCoverage' : p.retrying ? 'tileRetry' : searching ? 'runwaySearch'
      : p.ready ? 'firstFrame' : terrain === this.cells.length ? 'assembling' : 'loading';
    return { phase, osm, terrain, done: this.searched + osm + terrain } as const;
  }
}
