import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueueEvictedError, RequestQueue, RetryableError } from '../src/engine/queue';

describe('RequestQueue', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs higher priority (lower number) first', async () => {
    const q = new RequestQueue(1);
    const order: string[] = [];
    const job = (name: string) => async () => {
      order.push(name);
    };
    const p1 = q.submit('low', 10, job('low'));
    const p2 = q.submit('high', 1, job('high'));
    const p3 = q.submit('mid', 5, job('mid'));
    await vi.advanceTimersByTimeAsync(10);
    await Promise.all([p1, p2, p3]);
    expect(order[0]).toBe('low'); // first submit starts immediately
    expect(order.slice(1)).toEqual(['high', 'mid']);
  });

  it('caps concurrency', async () => {
    const q = new RequestQueue(2);
    let running = 0;
    let peak = 0;
    const job = () => async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 50));
      running--;
    };
    const ps = Array.from({ length: 6 }, (_, i) => q.submit(`j${i}`, i, job()));
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all(ps);
    expect(peak).toBe(2);
  });

  it('dedups by key and keeps the better priority', async () => {
    const q = new RequestQueue(1);
    let calls = 0;
    const run = async () => {
      calls++;
      return 42;
    };
    const blocker = q.submit('block', 0, async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const a = q.submit('same', 10, run);
    const b = q.submit('same', 2, run);
    expect(a).toBe(b);
    await vi.advanceTimersByTimeAsync(100);
    await Promise.all([blocker, a, b]);
    expect(calls).toBe(1);
  });

  it('keeps the nearest waiting tiles after the camera moves and fills the queue', async () => {
    const q = new RequestQueue(1);
    q.updateTileBudget(2, () => 0); // ceil(2 × 1.2) = 3 waiting slots
    const order: string[] = [];
    const job = (key: string) => async () => { order.push(key); };
    const active = q.submit('active', 100, async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push('active');
    });
    const far = q.submit('far', 1, job('far'));
    const evicted = expect(far).rejects.toBeInstanceOf(QueueEvictedError);
    const mid = q.submit('mid', 2, job('mid'));
    const close = q.submit('close', 3, job('close'));
    expect(q.pendingCount).toBe(3);

    const distances = new Map([['far', 20], ['mid', 9], ['close', 5]]);
    q.updateTileBudget(2, (key) => distances.get(key)!);
    await expect(q.submit('too-far', 25, job('too-far'))).rejects.toBeInstanceOf(QueueEvictedError);
    const nearest = q.submit('nearest', 1, job('nearest'));
    await evicted;
    expect(q.pendingCount).toBe(3);
    expect(q.activeCount).toBe(1);

    await vi.advanceTimersByTimeAsync(10);
    await Promise.all([active, mid, close, nearest]);
    expect(order).toEqual(['active', 'nearest', 'close', 'mid']);
  });

  it('trims waiting tiles when coverage shrinks and preserves an already-started retry', async () => {
    const q = new RequestQueue(1);
    q.updateTileBudget(3, () => 0);
    const build = vi.fn(async () => {
      if (build.mock.calls.length === 1) throw new RetryableError(50);
      return 'retried';
    });
    const retry = q.submit('retry', 100, build);
    const active = q.submit('active', 1, async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const waiting = vi.fn(async () => 'obsolete');
    const dropped = expect(q.submit('obsolete', 2, waiting)).rejects.toBeInstanceOf(QueueEvictedError);
    await vi.advanceTimersByTimeAsync(0);

    q.updateTileBudget(0, () => 100);
    await dropped;
    await vi.advanceTimersByTimeAsync(50);
    await active;
    await expect(retry).resolves.toBe('retried');
    expect(waiting).not.toHaveBeenCalled();
    expect(q.pendingCount).toBe(0);
  });

  it('backs off exponentially on RetryableError then succeeds', async () => {
    const q = new RequestQueue(1, 100, 10000);
    let attempts = 0;
    const p = q.submit('flaky', 0, async () => {
      attempts++;
      if (attempts < 3) throw new RetryableError(0);
      return 'ok';
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(200); // 100*2^1
    expect(attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(400); // 100*2^2
    expect(attempts).toBe(3);
    await expect(p).resolves.toBe('ok');
  });

  it('keeps the replacement tile queued when a cancelled in-flight build fails and would retry', async () => {
    const q = new RequestQueue(1, 100);
    const superseded = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw new RetryableError(0);
    });
    const old = q.submit('14/9902/5123', 0, superseded);
    const rejected = old.catch((err: unknown) => err);
    q.cancel('14/9902/5123');
    const build = vi.fn(async () => 'new mesh');
    const replacement = q.submit('14/9902/5123', 0, build);
    expect(q.activeCount).toBe(1);
    expect(build).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(superseded).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledTimes(1);
    await expect(rejected).resolves.toMatchObject({ message: 'cancelled' });
    await expect(replacement).resolves.toBe('new mesh');
    expect(q.activeCount).toBe(0);
    expect(q.pendingCount).toBe(0);
  });

  it('rejects non-retryable errors and frees the slot', async () => {
    const q = new RequestQueue(1);
    const p = q.submit('bad', 0, async () => {
      throw new Error('fatal');
    });
    await expect(p).rejects.toThrow('fatal');
    expect(q.activeCount).toBe(0);
    expect(q.pendingCount).toBe(0);
  });

  it('gives up after max attempts', async () => {
    const q = new RequestQueue(1, 10, 100);
    let attempts = 0;
    const p = q.submit('always', 0, async () => {
      attempts++;
      throw new RetryableError(0);
    });
    const expectation = expect(p).rejects.toBeInstanceOf(RetryableError);
    await vi.advanceTimersByTimeAsync(100000);
    await expectation;
    expect(attempts).toBe(7); // initial + 6 retries
  });

  it('waits the full delay the server asked for, beyond the backoff ceiling', async () => {
    const q = new RequestQueue(1, 10, 100);
    let attempts = 0;
    const p = q.submit('limited', 0, async () => {
      if (++attempts === 1) throw new RetryableError(60000);
      return 'ok';
    });
    await vi.advanceTimersByTimeAsync(59000);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await p).toBe('ok');
  });
});
