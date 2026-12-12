import { expect, it, vi } from 'vitest';
import { RequestQueue } from '../src/engine/queue';
import type { Tile } from '../src/world/geodesy';
import { TileWorker } from '../src/world/tile-worker';

type TileRequest = { id: number; tile: Tile };

it('starts the next tile on a fresh worker when the current build never replies', async () => {
  vi.useFakeTimers();
  try {
    class FakeWorker {
      onmessage?: (event: { data: { id: number; type: 'mesh' } }) => void;
      postMessage = vi.fn<(request: TileRequest) => void>();
      terminate = vi.fn();
    }
    const first = new FakeWorker(), second = new FakeWorker();
    const create = vi.fn(() => second as unknown as Worker).mockReturnValueOnce(first as unknown as Worker);
    const slot = new TileWorker<TileRequest, { id: number; type: 'mesh' }>(create, 100);
    const queue = new RequestQueue(1);
    const failed = expect(queue.submit('14/9902/5123', 0, () => slot.request({ tile: { z: 14, x: 9902, y: 5123 } })))
      .rejects.toThrow('Tile 14/9902/5123 build timed out');
    const next = queue.submit('14/9903/5123', 1, () => slot.request({ tile: { z: 14, x: 9903, y: 5123 } }));

    await vi.advanceTimersByTimeAsync(100);
    await failed;
    expect(first.terminate).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledTimes(2);
    const id = second.postMessage.mock.calls[0][0].id;
    second.onmessage?.({ data: { id, type: 'mesh' } });
    await expect(next).resolves.toEqual({ id, type: 'mesh' });
    expect(slot.pendingCount).toBe(0);
    expect(queue.activeCount).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
