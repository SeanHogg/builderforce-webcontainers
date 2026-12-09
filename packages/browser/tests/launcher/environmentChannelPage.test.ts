/** The page half of the environment channel: coalesced frames out, host commands run on a fake runtime, flushed and acked. */
import { describe, expect, it, vi } from 'vitest';
import { createCommandExecutor, createFrameSender, openEnvironmentChannel } from '../../src/launcher/page/environmentChannel.js';
import type { CommandHooks } from '../../src/launcher/page/launchConfig.js';
import type { EnvironmentCommand, EnvironmentPost } from '../../src/launcher/environmentProtocol.js';

const frame = (n: number) => ({ kind: 'frame' as const, pageId: 'p', seq: n, view: { id: String(n), name: null, environment: null, tier: null, services: [], edges: [], issues: [], freshness: { updatedAt: n } } });

/** A timer the test fires by hand. */
function manualTimer() {
  const pending: (() => void)[] = [];
  return {
    setTimer: (run: () => void) => {
      pending.push(run);
      return pending.length;
    },
    clearTimer: () => void pending.splice(0),
    fire: () => pending.splice(0).forEach((run) => run()),
    count: () => pending.length,
  };
}

/** A command stream that stays open until the page goes. */
const untilAborted = (signal: AbortSignal) => new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
const flushPromises = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('createFrameSender', () => {
  it('regression: frames coalesce — many changes in an interval send one frame, built when sent', () => {
    const timer = manualTimer();
    const post = vi.fn(async () => undefined);
    let n = 0;
    const sender = createFrameSender({ post, build: () => frame(++n), setTimer: timer.setTimer, clearTimer: timer.clearTimer });
    sender.schedule();
    sender.schedule();
    sender.schedule();
    expect(timer.count()).toBe(1);
    expect(post).not.toHaveBeenCalled();
    timer.fire();
    expect(post).toHaveBeenCalledTimes(1);
    expect((post.mock.calls[0] as unknown as [EnvironmentPost])[0]).toMatchObject({ kind: 'frame', view: { id: '1' } });
    sender.schedule();
    timer.fire();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('regression: the first failed post is reported once, not per frame, and a success re-arms it', async () => {
    const post = vi.fn<(post: EnvironmentPost) => Promise<void>>(async () => {
      throw new Error('down');
    });
    const onError = vi.fn();
    const sender = createFrameSender({ post, build: () => frame(1), onError });
    await sender.flush();
    await sender.flush();
    await sender.flush();
    expect(onError).toHaveBeenCalledTimes(1);
    post.mockResolvedValueOnce(undefined);
    await sender.flush();
    await sender.flush();
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('a build that throws is reported; a stopped sender sends nothing', async () => {
    const timer = manualTimer();
    const post = vi.fn(async () => undefined);
    const onError = vi.fn();
    const broken = createFrameSender({ post, build: () => { throw new Error('no state'); }, onError });
    await broken.flush();
    expect(onError).toHaveBeenCalledTimes(1);
    const sender = createFrameSender({ post, build: () => frame(1), setTimer: timer.setTimer, clearTimer: timer.clearTimer });
    sender.stop();
    sender.schedule();
    await sender.flush();
    expect(timer.count()).toBe(0);
    expect(post).not.toHaveBeenCalled();
  });
});

describe('createCommandExecutor', () => {
  const runtime = () => ({ restart: vi.fn(async () => undefined), stopService: vi.fn(async () => undefined), startService: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) });

  it('runs each command on the runtime and acks ok', async () => {
    const target = runtime();
    const acks: EnvironmentPost[] = [];
    const execute = createCommandExecutor(target, { ack: (post) => void acks.push(post), flush: async () => undefined, pageId: 'p' });
    await execute({ id: 'a', kind: 'restart', serviceId: 'api' });
    await execute({ id: 'b', kind: 'stopService', serviceId: 'api' });
    await execute({ id: 'c', kind: 'startService', serviceId: 'api' });
    await execute({ id: 'd', kind: 'stopAll' });
    expect(target.restart).toHaveBeenCalledWith('api');
    expect(target.stopService).toHaveBeenCalledWith('api');
    expect(target.startService).toHaveBeenCalledWith('api');
    expect(target.stop).toHaveBeenCalledTimes(1);
    expect(acks.map((ack) => ack.kind === 'ack' && [ack.id, ack.ok, ack.pageId])).toEqual([['a', true, 'p'], ['b', true, 'p'], ['c', true, 'p'], ['d', true, 'p']]);
  });

  it('regression: the frame is flushed and posted BEFORE the ack', async () => {
    const order: string[] = [];
    const execute = createCommandExecutor(runtime(), {
      ack: () => void order.push('ack'),
      flush: async () => {
        await flushPromises();
        order.push('frame');
      },
      pageId: 'p',
    });
    await execute({ id: 'a', kind: 'stopAll' });
    expect(order).toEqual(['frame', 'ack']);
  });

  it('acks the runtime\'s failure reason, and reports an ack that cannot be posted', async () => {
    const target = runtime();
    target.stopService.mockRejectedValue(new Error('Unknown service: x'));
    const acks: EnvironmentPost[] = [];
    await createCommandExecutor(target, { ack: (post) => void acks.push(post), flush: async () => undefined, pageId: 'p' })({ id: 'a', kind: 'stopService', serviceId: 'x' });
    expect(acks).toEqual([{ kind: 'ack', pageId: 'p', id: 'a', ok: false, reason: 'Unknown service: x' }]);
    const onError = vi.fn();
    await createCommandExecutor(target, { ack: () => { throw new Error('down'); }, flush: async () => undefined, pageId: 'p', onError })({ id: 'b', kind: 'stopAll' });
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe('openEnvironmentChannel', () => {
  function setup(follow?: (pageId: string, onCommand: (c: EnvironmentCommand) => void, signal: AbortSignal, hooks?: CommandHooks) => Promise<void>) {
    const timer = manualTimer();
    const posts: EnvironmentPost[] = [];
    const reports: string[] = [];
    const abort = new AbortController();
    const listeners: ((c: EnvironmentCommand) => void)[] = [];
    const application = { listServices: () => [], restart: vi.fn(async () => undefined), stopService: vi.fn(async () => undefined), startService: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) };
    const channel = openEnvironmentChannel({
      client: {
        postEnvironment: async (post) => void posts.push(post),
        followCommands: follow ?? ((_id, onCommand, signal) => (listeners.push(onCommand), untilAborted(signal))),
      },
      report: (message) => void reports.push(message),
      signal: abort.signal,
      pageId: 'page-1',
      sleep: async () => undefined,
      frames: { setTimer: timer.setTimer, clearTimer: timer.clearTimer },
    });
    const attachment = { application: application as never, planned: [], name: 'p', environment: null, logs: () => [] };
    return { channel, timer, posts, reports, abort, listeners, application, attachment };
  }

  it('regression: a command that arrives before the runtime exists waits for it', async () => {
    const { channel, listeners, application, attachment, posts } = setup();
    await flushPromises();
    listeners[0]!({ id: 'c1', kind: 'restart', serviceId: 'api' });
    expect(application.restart).not.toHaveBeenCalled();
    channel.attach(attachment);
    await flushPromises();
    expect(application.restart).toHaveBeenCalledWith('api');
    // The frame goes before the ack, and frames carry this page's id and a rising seq.
    expect(posts.map((p) => p.kind)).toEqual(['frame', 'ack']);
    expect(posts[0]).toMatchObject({ pageId: 'page-1', seq: 1 });
  });

  it('regression: notify coalesces, seq rises, and abort stops the sender', async () => {
    const { channel, timer, posts, abort, attachment } = setup();
    channel.attach(attachment);
    channel.notify();
    channel.notify();
    expect(timer.count()).toBe(1);
    timer.fire();
    await flushPromises();
    channel.notify();
    timer.fire();
    await flushPromises();
    expect(posts.map((p) => p.kind === 'frame' && p.seq)).toEqual([1, 2]);
    abort.abort();
    channel.notify();
    expect(timer.count()).toBe(0);
  });

  it('regression: the command stream reconnects with backoff while the page lives, and a failure is reported once', async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    const abort = new AbortController();
    const reports: string[] = [];
    openEnvironmentChannel({
      client: {
        postEnvironment: async () => undefined,
        followCommands: async () => {
          attempts += 1;
          if (attempts === 4) abort.abort();
          throw new Error('stream broke');
        },
      },
      report: (message) => void reports.push(message),
      signal: abort.signal,
      pageId: 'p',
      sleep: async (ms) => void sleeps.push(ms),
    });
    await flushPromises();
    expect(attempts).toBe(4);
    expect(sleeps).toEqual([500, 1000, 2000]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain('stream broke');
  });

  it('reports an event that is not a command, once', async () => {
    const { reports } = setup((_id, _on, _signal, hooks) => {
      hooks?.onUnreadable?.('garbage');
      hooks?.onUnreadable?.('garbage again');
      return untilAborted(_signal);
    });
    await flushPromises();
    expect(reports.filter((r) => r.includes('cannot read'))).toHaveLength(1);
  });
});
