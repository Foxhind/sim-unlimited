import { describe, expect, it } from 'vitest';
import { isMinorRoad, LENS, redElapsed, SIGNAL, signalAspect, signalAspects, signalPlan, type SignalApproach } from '../src/world/traffic-signals';

function ap(deg: number, prio = 5, lanes = 1, tags = {}): SignalApproach {
  const a = deg * Math.PI / 180;
  return { facing: [Math.cos(a), Math.sin(a)], prio, lanes, tags };
}
const plan = (arms: SignalApproach[], tags = {}, width = 0) => signalPlan(arms, 'junction', false, tags, width);

describe('signalPlan', () => {
  it('pairs opposing traffic, serving the busier road first and for longer', () => {
    const [a, b, c, d] = plan([ap(90), ap(0, 7, 3), ap(270), ap(190, 7, 2)], { 'traffic_signals:offset': '0' }).vehicles;
    expect(a).toEqual(c);
    expect(b).toEqual(d);
    expect(b.start).toBe(0);
    expect(b.green).toBeGreaterThan(a.green);
    expect(a.start).toBe(b.green + SIGNAL.YELLOW_S + SIGNAL.ALL_RED_S + SIGNAL.RED_YELLOW_S);
    expect(plan([ap(0, 7, 1), ap(90)]).vehicles[0].green).toBeLessThan(b.green);
  });

  it('keeps oblique branches separate and gives every direction a turn', () => {
    for (const angles of [[0], [0, 60, 120], [0, 36, 72, 108, 144]]) {
      const windows = plan(angles.map(a => ap(a))).vehicles;
      const cycle = windows[0].cycle;
      expect(new Set(windows.map(w => w.start)).size).toBe(angles.length);
      for (const w of windows) {
        expect(w.cycle).toBe(cycle);
        expect(signalAspect(w, w.start, 12)).toBe(LENS.GREEN);
      }
      for (let t = 0; t < cycle; t += 0.5) {
        expect(windows.filter(w => !(signalAspect(w, t, 12) & LENS.RED)).length).toBeLessThanOrEqual(1);
      }
    }
  });

  it('is stable across way order and varies its offset between junctions', () => {
    const arms = [ap(0, 6), ap(93), ap(181, 6), ap(268), ap(45)];
    const ref = plan(arms).vehicles;
    expect(plan([...arms].reverse()).vehicles.reverse()).toEqual(ref);
    const offsets = Array.from({ length: 10 }, (_, k) => signalPlan(arms, String(k), false, {}).vehicles[0].start);
    expect(new Set(offsets).size).toBeGreaterThan(1);
  });

  it('honours a mapped order, green, offset and cycle, reserving time to walk', () => {
    const arms = [ap(0, 7, 3, { 'traffic_signals:phase': '2' }), ap(90, 4, 1, { 'traffic_signals:phase': '1', 'traffic_signals:green': '17 s' })];
    const { vehicles: [a, b], pedestrian } = plan(arms, { 'traffic_signals:cycle': '1:30', 'traffic_signals:offset': '8' }, 18);
    expect(b).toMatchObject({ cycle: 90, start: 8, green: 17 });
    expect(a.start).toBe(8 + 17 + 7);
    expect(a.green).toBe(90 - 17 - 14 - 18 - 2);
    expect(pedestrian.green).toBe(18);
    expect(plan(arms, {}, 6).pedestrian.green).toBeLessThan(pedestrian.green);
    for (let t = pedestrian.start; t < pedestrian.start + pedestrian.green; t++) {
      for (const w of [a, b]) expect(signalAspect(w, t, 12)).toBe(LENS.RED);
    }
    for (const invalid of ['10', 'Fr 17:30: 01:15', 'NaN', '-30']) {
      expect(plan(arms, { 'traffic_signals:cycle': invalid })).toEqual(plan(arms));
    }
  });
});

describe('signals by the clock', () => {
  const signal = { start: 11, cycle: 73, green: 23, duty: false };
  it('changes at exact boundaries, including before the epoch and after a seek', () => {
    for (const base of [-73, 0, 73 * 22000000]) {
      const asp = (t: number) => signalAspect(signal, base + t, 12);
      expect(asp(9)).toBe(LENS.RED | LENS.YELLOW);
      expect(asp(11)).toBe(LENS.GREEN);
      expect(asp(33.99)).toBe(LENS.GREEN);
      expect(asp(34)).toBe(LENS.YELLOW);
      expect(asp(37)).toBe(LENS.RED);
      expect(redElapsed(signal, base + 42.25, 12)).toBe(5.25);
      expect(redElapsed(signal, base + 10, 12)).toBe(46);
    }
  });
  it('flashes only vehicle heads on minor roads and resumes the cycle at 05:00', () => {
    for (const highway of ['residential', 'service', 'track']) expect(isMinorRoad({ highway })).toBe(true);
    for (const highway of ['trunk', 'primary', 'tertiary_link']) expect(isMinorRoad({ highway })).toBe(false);
    const row = [0, 0, 0, 0, 73, 11, 23, 1];
    const heads = new Float32Array([...row, 0, ...row, 1]), out = new Uint8Array(2);
    expect(signalAspects(heads, 20, 2, 0.2, out)).toBe(true);
    expect([...out]).toEqual([LENS.YELLOW, 0]);
    expect(signalAspects(heads, 20, 2, 0.3, out)).toBe(false);
    signalAspects(heads, 20, 2, 0.7, out);
    expect([...out]).toEqual([0, 0]);
    signalAspects(heads, 34, 5, 0.7, out);
    expect([...out]).toEqual([LENS.YELLOW, LENS.RED]);
    expect(redElapsed({ ...signal, duty: true }, 55, 2)).toBe(0);
  });
});
