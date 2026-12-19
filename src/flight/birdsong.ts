import { SOUND_CELL } from '../world/sound-map';
import { BIRD_RANGE, type ListeningPoint } from './ambient-mix';
import { gain, osc } from './sound-bank';

// Each note bends through three pitch ratios over its duration, followed by a rest.
// A low fluted call and a brighter, shorter reply share the same forest ambience.
const CALLS = [
  [[1, 1.28, 1.19, .17, .055], [1.22, 1.1, .81, .21, .09], [.92, 1.05, 1.34, .11, .05]],
  [[1.12, .82, .93, .12, .065], [1.14, .86, .94, .1, .044], [1.07, 1.31, .92, .15, .04]],
  [[.89, 1.18, 1.4, .088, .04], [1.2, 1.37, .88, .082, .045], [1.08, 1.27, .78, .07, .037], [.95, 1.22, .75, .075, .05]],
  [[1.35, .87, .75, .115, .11], [.91, 1.22, 1.07, .08, .03], [1.06, 1.32, 1.19, .068, .03]],
] as const;

/** Choose a point near trees once per phrase and keep it fixed in its tile. */
export class BirdPerch {
  private key = '';
  private localX = 0;
  private localY = 0;
  private localZ = 0;
  x = 0;
  y = 0;
  z = 0;

  pick({ chunks, osm, eye, agl }: ListeningPoint): boolean {
    this.key = '';
    if (!osm?.layers.trees) return false;
    // Sample occupied cells across tile seams, favouring nearby tree cover.
    let total = 0;
    const reach = BIRD_RANGE / SOUND_CELL;
    for (const key of chunks.shownDetail) {
      const tile = osm.chunks.get(key), trees = tile?.sound?.trees;
      if (!tile || !trees) continue;
      const o = tile.offset, c = Math.cos(o[3]), s = Math.sin(o[3]);
      const dx = eye[0] - o[0], dz = eye[2] - o[2], n = Math.sqrt(trees.length);
      const x = (c * dx + s * dz) / SOUND_CELL + n / 2;
      const z = (c * dz - s * dx) / SOUND_CELL + n / 2;
      for (let j = Math.max(0, Math.floor(z - reach)); j < Math.min(n, z + reach); j++) {
        for (let i = Math.max(0, Math.floor(x - reach)); i < Math.min(n, x + reach); i++) {
          const cover = trees[j * n + i];
          if (!cover) continue;
          const px = i + 0.2 + 0.6 * Math.random(), pz = j + 0.2 + 0.6 * Math.random();
          const d2 = (px - x) ** 2 + (pz - z) ** 2;
          if (d2 >= reach ** 2) continue;
          const weight = cover / (1 + d2) ** 2;
          total += weight;
          if (Math.random() * total >= weight) continue;
          this.key = key;
          this.localX = (px - n / 2) * SOUND_CELL;
          this.localY = eye[1] - agl - o[1] + 5 + Math.random() * 5;
          this.localZ = (pz - n / 2) * SOUND_CELL;
        }
      }
    }
    return total > 0;
  }

  /** Camera-relative coordinates for Web Audio's default listener and a soft distance cutoff. */
  locate({ chunks, osm, eye, view }: ListeningPoint): number {
    const tile = osm?.chunks.get(this.key);
    if (!tile?.sound?.trees || !chunks.shownDetail.has(this.key)) return 0;
    const o = tile.offset, c = Math.cos(o[3]), s = Math.sin(o[3]);
    const dx = o[0] - eye[0] + c * this.localX - s * this.localZ;
    const dy = o[1] - eye[1] + this.localY;
    const dz = o[2] - eye[2] + s * this.localX + c * this.localZ;
    this.x = view[0] * dx + view[4] * dy + view[8] * dz;
    this.y = view[1] * dx + view[5] * dy + view[9] * dz;
    this.z = view[2] * dx + view[6] * dy + view[10] * dz;
    const d2 = dx * dx + dy * dy + dz * dz;
    return Math.max(0, 1 - d2 / BIRD_RANGE ** 2) / Math.sqrt(1 + d2 / 35 ** 2);
  }
}

/** Schedule whole phrases on the audio clock so animation frame timing cannot chop up a note. */
export class Birdsong {
  private pitch: AudioParam;
  private envelope: AudioParam;
  private level: AudioParam;
  private pan: PannerNode;
  private perch = new BirdPerch();
  private next = 0;
  private until = 0;

  constructor(ctx: BaseAudioContext, dest: AudioNode, private high: boolean) {
    const voice = osc(ctx, 'sine', 1800);
    const envelope = gain(ctx, 0), level = gain(ctx, 0), pan = ctx.createPanner();
    pan.panningModel = 'HRTF';
    pan.rolloffFactor = 0; // BirdPerch handles distance.
    voice.connect(envelope).connect(level).connect(pan).connect(dest);
    this.pitch = voice.frequency;
    this.envelope = envelope.gain;
    this.level = level.gain;
    this.pan = pan;
  }

  set(p: ListeningPoint, activity: number, t: number): void {
    if (activity < 0.035) {
      if (this.next) this.level.setTargetAtTime(0, t, 0.04);
      this.next = 0;
      return;
    }
    if (!this.next) {
      if (t < this.until) return;
      this.next = t + (this.high ? 1.5 : 0.24) + Math.random() * 0.85;
    }
    const starting = t >= this.next;
    if (starting) {
      if (!this.perch.pick(p)) {
        this.next = t + 1;
        return;
      }
      const base = (this.high ? 2850 : 1720) * (0.9 + 0.2 * Math.random());
      const tempo = 0.83 + Math.random() * 0.35;
      const phrase = CALLS[(this.high ? 2 : 0) + Math.floor(Math.random() * 2)];
      let at = t + 0.035;
      for (const [from, peak, to, duration, rest] of phrase) {
        const hz = base * (0.97 + 0.06 * Math.random()), len = duration * tempo;
        this.pitch.setValueAtTime(from * hz, at);
        this.pitch.exponentialRampToValueAtTime(peak * hz, at + len * 0.55);
        this.pitch.exponentialRampToValueAtTime(to * hz, at + len);
        this.envelope.setValueAtTime(0, at);
        this.envelope.linearRampToValueAtTime(0.65 + 0.35 * Math.random(), at + len * 0.18);
        this.envelope.linearRampToValueAtTime(0.53, at + len * 0.59);
        this.envelope.exponentialRampToValueAtTime(0.001, at + len);
        this.envelope.setValueAtTime(0, at + len + 0.002);
        at += (duration + rest) * tempo;
      }
      this.until = at;
      this.next = at + 3.5 + Math.random() * 6;
    }
    if (t >= this.until) return;
    const distanceGain = this.perch.locate(p);
    // Settle on the new tree before the first note, then smooth camera motion.
    const tau = starting ? 0.003 : 0.025;
    this.level.setTargetAtTime(activity * distanceGain * (this.high ? 0.029 : 0.041), t, tau);
    this.pan.positionX.setTargetAtTime(this.perch.x, t, tau);
    this.pan.positionY.setTargetAtTime(this.perch.y, t, tau);
    this.pan.positionZ.setTargetAtTime(this.perch.z, t, tau);
  }
}
