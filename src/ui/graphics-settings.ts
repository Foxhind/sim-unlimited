import { DETAIL_MODES, type DetailMode } from '../world/detail';

export interface GraphicsOptions {
  detail: DetailMode;
  shadows: boolean;
  complexClouds: boolean;
  trafficDensity: number;
  treeDensity: number;
}

const STORAGE = 'sim-unlimited-graphics';
export const DENSITY_MAX = { trafficDensity: 4, treeDensity: 8 } as const;
export type DensitySetting = keyof typeof DENSITY_MAX;
export const DENSITY_STEP = 0.25;

const FULL: Readonly<GraphicsOptions> = { detail: 'auto', shadows: true, complexClouds: true, trafficDensity: 1, treeDensity: 1 };
const REDUCED: Readonly<GraphicsOptions> = { detail: 'auto', shadows: false, complexClouds: false, trafficDensity: 0.5, treeDensity: 0.5 };

interface GraphicsHardware {
  cores?: number;
  videoMemoryGiB?: number;
  systemMemoryGiB?: number;
}

function constrained({ cores, videoMemoryGiB, systemMemoryGiB }: GraphicsHardware): boolean {
  const memory = videoMemoryGiB ?? systemMemoryGiB;
  return (cores !== undefined && cores > 0 && cores <= 4)
    || (memory !== undefined && memory > 0 && memory <= (videoMemoryGiB === undefined ? 4 : 2));
}

function read(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function overrides(raw: unknown): Partial<GraphicsOptions> {
  if (!raw || typeof raw !== 'object') return {};
  const src = raw as Record<string, unknown>;
  const out: Partial<GraphicsOptions> = {};
  const mode = src.detail === 'phone' ? 'reduced' : src.detail;
  const detail = DETAIL_MODES.find((option) => option === mode);
  if (detail) out.detail = detail;
  if (typeof src.shadows === 'boolean') out.shadows = src.shadows;
  if (typeof src.complexClouds === 'boolean') out.complexClouds = src.complexClouds;
  for (const key of ['trafficDensity', 'treeDensity'] as const) {
    const value = src[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = Math.max(0, Math.min(DENSITY_MAX[key], value));
  }
  return out;
}

function load(): Partial<GraphicsOptions> {
  const saved = read(STORAGE);
  if (saved !== undefined) return overrides(saved);
  // Older versions kept the detail range in the game and the density controls in Relief.
  const { detail } = overrides(read('sim-unlimited-settings'));
  const { treeDensity, trafficDensity } = overrides(read('relief.display'));
  return overrides({ detail, treeDensity: treeDensity === 1 ? undefined : treeDensity, trafficDensity: trafficDensity === 1 ? undefined : trafficDensity });
}

type GpuMemoryInfo = { memoryHeaps?: readonly { size: number; properties: number }[] };
type GraphicsNavigator = Pick<Navigator, 'hardwareConcurrency'> & {
  deviceMemory?: number;
  gpu?: { requestAdapter(options: { powerPreference: 'high-performance' }): Promise<{ info?: GpuMemoryInfo } | null> };
};

/** Only query heap sizes on browsers that already expose them. No WebGL size limit measures VRAM. */
async function videoMemory(nav: GraphicsNavigator): Promise<number | undefined> {
  const local = (globalThis as typeof globalThis & { GPUHeapProperty?: { DEVICE_LOCAL?: number } }).GPUHeapProperty?.DEVICE_LOCAL;
  if (!nav.gpu || !local) return;
  try {
    const heaps = (await nav.gpu.requestAdapter({ powerPreference: 'high-performance' }))?.info?.memoryHeaps;
    const bytes = heaps?.reduce((total, h) => total + ((h.properties & local) && Number.isFinite(h.size) ? Math.max(0, h.size) : 0), 0);
    return bytes ? bytes / 2 ** 30 : undefined;
  } catch {
    return undefined;
  }
}

/** Shared by the game and Relief. Save explicit choices and resolve the rest from this device. */
export class GraphicsPreferences {
  private choices = load();
  private limited: boolean;
  private notify?: () => void;
  options: Readonly<GraphicsOptions>;

  constructor(private readonly nav: GraphicsNavigator = navigator) {
    this.limited = constrained({ cores: nav.hardwareConcurrency, systemMemoryGiB: nav.deviceMemory });
    this.options = this.resolve();
    if (read(STORAGE) === undefined && Object.keys(this.choices).length) this.save(this.choices);
  }

  get constrainedDevice(): boolean { return this.limited; }

  connect(notify: () => void): void {
    this.notify = notify;
    notify();
    window.addEventListener('storage', (event) => {
      if (event.key !== STORAGE && event.key !== null) return;
      this.choices = load();
      this.refresh();
    });
    void videoMemory(this.nav).then((videoMemoryGiB) => {
      const limited = constrained({ cores: this.nav.hardwareConcurrency, systemMemoryGiB: this.nav.deviceMemory, videoMemoryGiB });
      if (this.limited === limited) return;
      this.limited = limited;
      this.refresh();
    });
  }

  change(values: Partial<GraphicsOptions>): void {
    this.save({ ...this.choices, ...overrides(values) });
  }

  reset(): void {
    this.save({});
  }

  private save(choices: Partial<GraphicsOptions>): void {
    this.choices = choices;
    try {
      localStorage.setItem(STORAGE, JSON.stringify(choices));
    } catch {
      // Keep the choice for this session if storage is unavailable.
    }
    this.refresh();
  }

  private resolve(): Readonly<GraphicsOptions> {
    return { ...(this.limited ? REDUCED : FULL), ...this.choices };
  }

  private refresh(): void {
    this.options = this.resolve();
    this.notify?.();
  }
}
