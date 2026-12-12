export class RetryableError extends Error {
  constructor(readonly retryMs: number, message = 'retryable') {
    super(message);
  }
}

const MAX_SERVER_DELAY_MS = 600000;

interface Entry<T> {
  key: string;
  priority: number;
  run: () => Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
  promise: Promise<T>;
  attempts: number;
  running: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/** tile workers of a kind (terrain, OSM): half the cores, 2 to TILE_WORKERS.MAX (2 alike everywhere left a dense city centre minutes behind) */
export const TILE_WORKERS = { MIN: 2, MAX: 4 } as const;
export function tileWorkerCount(cores: number | undefined = globalThis.navigator?.hardwareConcurrency): number {
  return Math.max(TILE_WORKERS.MIN, Math.min(TILE_WORKERS.MAX, Math.floor((cores ?? 4) / 2)));
}

/**
 * Priority queue with capped concurrency, key dedup and exponential backoff
 * for RetryableError (429/504). Lower priority number runs first.
 */
export class RequestQueue {
  private entries = new Map<string, Entry<unknown>>();
  private active = 0;

  constructor(readonly concurrency: number, private baseBackoffMs = 1000, private maxBackoffMs = 30000) {}

  get pendingCount(): number {
    let pending = 0;
    for (const entry of this.entries.values()) if (!entry.running) pending++;
    return pending;
  }

  get activeCount(): number {
    return this.active;
  }

  submit<T>(key: string, priority: number, run: () => Promise<T>): Promise<T> {
    const existing = this.entries.get(key);
    if (existing) {
      existing.priority = Math.min(existing.priority, priority);
      return existing.promise as Promise<T>;
    }
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const entry: Entry<T> = { key, priority, run, resolve, reject, promise, attempts: 0, running: false };
    this.entries.set(key, entry as Entry<unknown>);
    this.pump();
    return promise;
  }

  cancel(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    if (e.timer) clearTimeout(e.timer);
    this.entries.delete(key);
    e.reject(new Error('cancelled'));
  }

  private pump(): void {
    while (this.active < this.concurrency) {
      let best: Entry<unknown> | undefined;
      for (const e of this.entries.values()) {
        if (e.running || e.timer !== undefined) continue;
        if (!best || e.priority < best.priority) best = e;
      }
      if (!best) return;
      best.running = true;
      this.active++;
      void this.execute(best);
    }
  }

  private async execute(e: Entry<unknown>): Promise<void> {
    try {
      const result = await e.run();
      if (this.entries.get(e.key) !== e) return;
      this.entries.delete(e.key);
      e.resolve(result);
    } catch (err) {
      // A reset may have submitted a replacement under this key while the old job was still running.
      if (this.entries.get(e.key) !== e) return;
      if (err instanceof RetryableError && e.attempts < 6) {
        e.attempts++;
        // a delay the server asked for (Retry-After) is honoured, not capped by the backoff ceiling
        const delay = err.retryMs > 0 ? Math.min(MAX_SERVER_DELAY_MS, err.retryMs) : Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** e.attempts);
        e.running = false;
        e.timer = setTimeout(() => {
          e.timer = undefined;
          this.pump();
        }, delay);
      } else {
        this.entries.delete(e.key);
        e.reject(err);
      }
    } finally {
      this.active--;
      this.pump();
    }
  }
}
