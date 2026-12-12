import { RetryableError } from '../engine/queue';
import type { Tile } from './geodesy';

const TILE_BUILD_TIMEOUT_MS = 45_000;

interface PendingTile<T> {
  resolve: (reply: T) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** A tile build always releases its queue slot, even if its worker never posts a reply. */
export class TileWorker<Request extends { id: number; tile: Tile }, Reply> {
  private worker?: Worker;
  private nextId = 1;
  private waiting = new Map<number, PendingTile<Reply>>();

  constructor(private readonly createWorker: () => Worker, private readonly timeoutMs = TILE_BUILD_TIMEOUT_MS) {
    this.worker = this.open();
  }

  get pendingCount(): number {
    return this.waiting.size;
  }

  request(request: Omit<Request, 'id'>): Promise<Reply> {
    const worker = this.worker ??= this.open();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const { z, x, y } = request.tile;
      const timer = setTimeout(() => this.reset(new Error(`Tile ${z}/${x}/${y} build timed out`)), this.timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      try {
        worker.postMessage({ ...request, id });
      } catch (err) {
        this.take(id);
        reject(err);
      }
    });
  }

  reset(reason = new Error('Tile worker reset')): void {
    this.worker?.terminate();
    this.worker = undefined;
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer);
      reject(reason);
    }
    this.waiting.clear();
  }

  private open(): Worker {
    const worker = this.createWorker();
    worker.onmessage = ({ data }) => {
      if (this.worker !== worker) return;
      const pending = this.take(data.id);
      if (!pending) return;
      if (data.type !== 'error') pending.resolve(data as Reply);
      else pending.reject(data.retryable ? new RetryableError(0, data.message) : new Error(data.message));
    };
    worker.onerror = ({ message }) => {
      if (this.worker === worker) this.reset(new Error(message));
    };
    worker.onmessageerror = () => {
      if (this.worker === worker) this.reset(new Error('Unable to read tile worker reply'));
    };
    return worker;
  }

  private take(id: number): PendingTile<Reply> | undefined {
    const pending = this.waiting.get(id);
    if (pending) {
      this.waiting.delete(id);
      clearTimeout(pending.timer);
    }
    return pending;
  }
}
