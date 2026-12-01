import { describe, expect, it } from 'vitest';
import { createChannelPair } from '../../src/system/byteChannel.js';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('byte channel', () => {
  it('delivers bytes in order to a listener that is already attached', async () => {
    const [a, b] = createChannelPair();
    const seen: number[] = [];
    b.onData((d) => seen.push(d[0]!));
    a.send(new Uint8Array([1]));
    a.send(new Uint8Array([2]));
    await tick();
    expect(seen).toEqual([1, 2]);
  });

  it('regression: bytes sent before the far end listens are held and delivered on the first listener', async () => {
    const [a, b] = createChannelPair();
    a.send(new Uint8Array([7]));
    await tick();
    const seen: number[] = [];
    b.onData((d) => seen.push(d[0]!));
    await tick();
    expect(seen).toEqual([7]);
  });

  it('regression: a hang-up heard before a listener attached is still reported to every later listener', async () => {
    const [a, b] = createChannelPair();
    a.close();
    await tick();
    const heard: string[] = [];
    b.onClose(() => heard.push('first'));
    b.onClose(() => heard.push('second'));
    await tick();
    expect(heard).toEqual(['first', 'second']);
  });

  it('a hang-up is not reported to the end that closed', async () => {
    const [a] = createChannelPair();
    let heard = false;
    a.close();
    a.onClose(() => (heard = true));
    await tick();
    expect(heard).toBe(false);
  });

  it('data sent before a close still arrives before the close is heard', async () => {
    const [a, b] = createChannelPair();
    a.send(new Uint8Array([9]));
    a.close();
    const order: string[] = [];
    await tick();
    b.onData(() => order.push('data'));
    b.onClose(() => order.push('close'));
    await tick();
    expect(order).toEqual(['data', 'close']);
  });

  it("regression: bytes held for a late reader are not overtaken by bytes sent after it attaches", async () => {
    const [a, b] = createChannelPair();
    a.send(new Uint8Array([1]));
    await tick();
    a.send(new Uint8Array([2]));
    await tick();
    const seen: number[] = [];
    b.onData((d) => seen.push(d[0]!));
    a.send(new Uint8Array([3]));
    await tick();
    expect(seen).toEqual([1, 2, 3]);
  });

  it("regression: a close listener attached first does not hear the hang-up before the held bytes are read", async () => {
    const [a, b] = createChannelPair();
    const order: string[] = [];
    b.onClose(() => order.push("close"));
    a.send(new Uint8Array([5]));
    a.close();
    await tick();
    expect(order).toEqual([]); // bytes are held for a reader, so is the hang-up
    b.onData(() => order.push("data"));
    await tick();
    expect(order).toEqual(["data", "close"]);
  });

  it("a hang-up with nothing held is heard without any data listener", async () => {
    const [a, b] = createChannelPair();
    let heard = false;
    b.onClose(() => (heard = true));
    a.close();
    await tick();
    expect(heard).toBe(true);
  });

  it("regression: bytes arriving after the only reader detached are held for the next one", async () => {
    const [a, b] = createChannelPair();
    const first: number[] = [];
    const stop = b.onData((d) => first.push(d[0]!));
    a.send(new Uint8Array([1]));
    await tick();
    stop();
    a.send(new Uint8Array([2]));
    await tick();
    const second: number[] = [];
    b.onData((d) => second.push(d[0]!));
    await tick();
    expect([first, second]).toEqual([[1], [2]]);
  });

  it("regression: a backlog past its cap is reported and the channel closed instead of growing", async () => {
    const reports: string[] = [];
    const [a, b] = createChannelPair({ maxBacklogBytes: 4, onOverflow: (m) => reports.push(m) });
    let closed = false;
    a.onClose(() => (closed = true));
    a.send(new Uint8Array(3));
    a.send(new Uint8Array(3));
    await tick();
    expect(reports).toHaveLength(1);
    expect(b.closed).toBe(true);
    expect(closed).toBe(true);
    const seen: number[] = [];
    b.onData((d) => seen.push(d.length));
    await tick();
    expect(seen).toEqual([]);
  });

  it('regression: a writer is credited for bytes held for a reader that has not attached, and not twice when it does', async () => {
    const [a, b] = createChannelPair();
    const credits: number[] = [];
    a.onConsumed((n) => credits.push(n));
    a.send(new Uint8Array(5));
    await tick();
    expect(credits).toEqual([5]);
    b.onData(() => {});
    await tick();
    expect(credits).toEqual([5]);
  });

  it('regression: bytes backlogged on a default end, then manualFlowControl() and consumed(n), credit the writer once', async () => {
    const [a, b] = createChannelPair();
    const credits: number[] = [];
    a.onConsumed((n) => credits.push(n));
    a.send(new Uint8Array(5));
    a.send(new Uint8Array(3));
    await tick();
    expect(credits).toEqual([5, 3]);
    b.manualFlowControl();
    b.onData((d) => b.consumed(d.length));
    await tick();
    expect(credits.reduce((x, y) => x + y, 0)).toBe(8);
  });

  it('regression: once the precredited bytes are paid down, consumed() credits normally', async () => {
    const [a, b] = createChannelPair();
    const credits: number[] = [];
    a.onConsumed((n) => credits.push(n));
    a.send(new Uint8Array(5));
    await tick();
    b.manualFlowControl();
    b.consumed(3);
    b.consumed(4); // 2 left of the precredit, 2 genuinely new
    await tick();
    expect(credits).toEqual([5, 2]);
  });

  it('regression: overflowing a backlog of credited entries closes via onOverflow and credits nothing more', async () => {
    const reports: string[] = [];
    const [a, b] = createChannelPair({ maxBacklogBytes: 4, onOverflow: (m) => reports.push(m) });
    const credits: number[] = [];
    a.onConsumed((n) => credits.push(n));
    a.send(new Uint8Array(3));
    a.send(new Uint8Array(3));
    await tick();
    expect(reports).toHaveLength(1);
    expect(b.closed).toBe(true);
    expect(credits).toEqual([3]);
  });
});
