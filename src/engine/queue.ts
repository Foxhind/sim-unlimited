export class RetryableError extends Error {
  constructor(readonly retryMs: number, message = 'retryable') {
    super(message);
  }
}

export class QueueEvictedError extends Error {
  constructor() {
    super('Evicted from the request queue');
  }
}

const MAX_SERVER_DELAY_MS = 600000;

interface Entry<T> {
  key: string;
  priority: number;
  run: () => Promise<T>;
  upload?: (data: T) => void;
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
  uploads?: UploadQueue;
  private entries = new Map<string, Entry<unknown>>();
  private waiting = new Set<Entry<unknown>>();
  private maxWaiting = Infinity;
  private active = 0;
  private batching = false;

  constructor(readonly concurrency: number, private baseBackoffMs = 1000, private maxBackoffMs = 30000) {}

  get pendingCount(): number {
    let pending = 0;
    for (const entry of this.entries.values()) if (!entry.running) pending++;
    return pending;
  }

  get activeCount(): number {
    return this.active;
  }

  /** Cap requests that have yet to start at the current tile count plus 20%. */
  updateTileBudget(tileCount: number, priority: (key: string) => number): void {
    this.maxWaiting = Math.ceil(tileCount * 6 / 5);
    for (const entry of this.entries.values()) {
      if (!entry.running) entry.priority = priority(entry.key);
    }
    this.trim();
  }

  /** Admit a frame's tiles together so a large change in coverage needs only one sort. */
  submitBatch(submit: () => void): void {
    this.batching = true;
    try {
      submit();
    } finally {
      this.batching = false;
      this.pump();
      this.trim();
    }
  }

  private trim(): void {
    if (this.waiting.size <= this.maxWaiting) return;
    const ordered = [...this.waiting].sort((a, b) => a.priority - b.priority);
    for (const entry of ordered.slice(this.maxWaiting)) this.evict(entry);
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  submit<T>(key: string, priority: number, run: () => Promise<T>, upload?: (data: T) => void): Promise<T> {
    const existing = this.entries.get(key);
    if (existing) {
      existing.priority = Math.min(existing.priority, priority);
      return existing.promise as Promise<T>;
    }
    if (!this.batching && this.active >= this.concurrency && this.waiting.size >= this.maxWaiting) {
      let farthest: Entry<unknown> | undefined;
      for (const entry of this.waiting) {
        if (!farthest || entry.priority >= farthest.priority) farthest = entry;
      }
      if (!farthest || priority >= farthest.priority) return Promise.reject(new QueueEvictedError());
      this.evict(farthest);
    }
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const entry: Entry<T> = { key, priority, run, upload, resolve, reject, promise, attempts: 0, running: false };
    const queued = entry as Entry<unknown>;
    this.entries.set(key, queued);
    this.waiting.add(queued);
    if (!this.batching) this.pump();
    return promise;
  }

  cancel(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    if (e.timer) clearTimeout(e.timer);
    this.entries.delete(key);
    this.waiting.delete(e);
    e.reject(new Error('cancelled'));
  }

  private evict(entry: Entry<unknown>): void {
    this.entries.delete(entry.key);
    this.waiting.delete(entry);
    entry.reject(new QueueEvictedError());
  }

  private pump(): void {
    while (this.active < this.concurrency) {
      let best: Entry<unknown> | undefined;
      for (const e of this.entries.values()) {
        if (e.running || e.timer !== undefined) continue;
        if (!best || e.priority < best.priority) best = e;
      }
      if (!best) return;
      this.waiting.delete(best);
      best.running = true;
      this.active++;
      void this.execute(best);
    }
  }

  private async execute(e: Entry<unknown>): Promise<void> {
    try {
      const result = await e.run();
      if (this.entries.get(e.key) !== e) return;
      if (e.upload) {
        if (this.uploads) {
          // Hold the concurrency slot until upload. Worker replies cannot accumulate unboundedly.
          await this.uploads.enqueue(() => {
            if (this.entries.get(e.key) === e) e.upload!(result);
          });
          if (this.entries.get(e.key) !== e) return;
        } else e.upload(result);
      }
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

/** A shared post-render time budget. One indivisible upload always makes progress. */
export class UploadQueue {
  private jobs: (() => void)[] = [];

  enqueue(upload: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      this.jobs.push(() => {
        try { upload(); resolve(); } catch (err) { reject(err); }
      });
    });
  }

  drain(budgetMs: number): void {
    if (!this.jobs.length) return;
    const deadline = performance.now() + budgetMs;
    do {
      this.jobs.shift()!();
    } while (this.jobs.length && performance.now() < deadline);
  }
}
