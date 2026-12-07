import { describe, expect, it } from 'vitest';
import { createChannelPair } from '../../src/system/byteChannel.js';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('host scheduling', () => {
  it('regression: final bytes and the close of two peers are delivered although the guest replaced the global queueMicrotask', async () => {
    const original = globalThis.queueMicrotask;
    const dropped: Array<() => void> = [];
    // A stopped guest loop's queueMicrotask runs nothing; host delivery must not go through it.
    globalThis.queueMicrotask = (callback: () => void) => void dropped.push(callback);
    try {
      const seen: string[] = [];
      const pairs = [createChannelPair(), createChannelPair()];
      pairs.forEach(([a, b], index) => {
        b.onData((d) => seen.push(`data${index}:${d[0]}`));
        b.onClose(() => seen.push(`close${index}`));
        a.send(new Uint8Array([index]));
        a.close();
      });
      await tick();
      expect(seen).toEqual(['data0:0', 'close0', 'data1:1', 'close1']);
      expect(dropped).toHaveLength(0);
    } finally {
      globalThis.queueMicrotask = original;
    }
  });
});
