import { rimLab } from '../src/engine/rim.ts';

// Run in the dev page after the scene loads. Count actual scene resolves, not
// animation callbacks (a callback can be skipped by the frame pacer).
export async function benchmark({ moving = true, durationMs = 5000 } = {}) {
  const sim = window.__sim;
  if (sim?.state !== 'flying' || document.hidden) throw new Error('Run in a visible flight after loading');
  const { model, renderer } = sim;
  const original = renderer.resolve;
  const lab = { ...rimLab };
  const saved = { pos: model.pos.slice(), quat: model.quat.slice(), vel: model.vel.slice(), omega: model.omega.slice() };
  const times = [], triangles = [];
  try {
    rimLab.active = rimLab.frozen = true;
    model.quat.set([0, 0, 0, 1]);
    model.vel.set([0, 0, -51]);
    model.omega.fill(0);
    await new Promise(resolve => setTimeout(resolve, 1000));
    renderer.resolve = function () {
      original.call(this);
      const now = performance.now();
      times.push(now);
      triangles.push(this.trianglesDrawn);
      if (moving) {
        const seconds = (now - times[0]) / 1000;
        model.pos[2] = saved.pos[2] - seconds * 51;
        const yaw = 0.05 * Math.sin(1.3 * seconds);
        model.quat[1] = Math.sin(yaw);
        model.quat[3] = Math.cos(yaw);
      }
    };
    await new Promise(resolve => setTimeout(resolve, durationMs));
    if (times.length < 2 || sim.state !== 'flying' || document.hidden) throw new Error('Flight interrupted');
    const intervals = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
    const percentile = q => intervals[Math.ceil(intervals.length * q) - 1];
    const ms = (times.at(-1) - times[0]) / intervals.length;
    return {
      moving, width: renderer.width, height: renderer.height, frames: times.length,
      fps: 1000 / ms, ms, medianMs: percentile(0.5), p95Ms: percentile(0.95),
      triangles: [Math.min(...triangles), Math.max(...triangles)],
      detail: sim.settings.detail, osmErrors: sim.osm.stats.errors, farErrors: sim.farOsm.stats.errors,
    };
  } finally {
    renderer.resolve = original;
    for (const [key, value] of Object.entries(saved)) model[key].set(value);
    Object.assign(rimLab, lab);
  }
}
