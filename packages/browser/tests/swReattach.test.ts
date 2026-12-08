import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReattachWaiter } from '../src/swReattach.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function waiter(overrides: { inFlight?: () => boolean; requestReattach?: () => number | void | Promise<number | void> } = {}) {
  const state = { asked: 0, errors: [] as unknown[] };
  const w = createReattachWaiter<string>({
    requestReattach:
      overrides.requestReattach ??
      (() => {
        state.asked++;
        return 1;
      }),
    waitMs: 3_000,
    navigationWaitMs: 15_000,
    now: () => Date.now(),
    attachInFlight: overrides.inFlight ?? (() => false),
    onError: (_id, error) => state.errors.push(error),
  });
  return { w, state };
}

describe('the re-attach waiter', () => {
  it('regression: a navigation does not re-ask while an attach for the id is in flight', async () => {
    let inFlight = false;
    const { w, state } = waiter({ inFlight: () => inFlight });
    const done = w.wait('p1', true);
    expect(state.asked).toBe(1);
    inFlight = true;
    await vi.advanceTimersByTimeAsync(9_000);
    expect(state.asked).toBe(1);
    inFlight = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(state.asked).toBe(2); // the attach is over and no port came: ask again
    w.wake('p1', 'port');
    expect(await done).toBe('port');
  });

  it('regression: a navigation does not re-ask after an attach started since its last ask, even one that has finished', async () => {
    const { w, state } = waiter();
    const done = w.wait('p1', true);
    await vi.advanceTimersByTimeAsync(2_000);
    w.noteAttach();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.asked).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await done).toBeUndefined();
  });

  it('a subresource asks once and never re-asks', async () => {
    const { w, state } = waiter();
    const done = w.wait('p1', false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await done).toBeUndefined();
    expect(state.asked).toBe(1);
  });

  it('regression: a timed-out wait is taken out of the table (the key goes with its last waiter) and leaves no timer behind', async () => {
    const { w } = waiter();
    const first = w.wait('p1', false);
    const second = w.wait('p1', true);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await first).toBeUndefined();
    expect(w.waiting('p1')).toBe(true); // the navigation still waits
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await second).toBeUndefined();
    expect(w.waiting('p1')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('regression: waking a wait clears its timers', async () => {
    const { w } = waiter();
    const done = w.wait('p1', true);
    w.wake('p1', 'port');
    expect(await done).toBe('port');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('regression: a subresource whose first ask fails rejects and leaves nothing waiting; a navigation reports it and still waits', async () => {
    const boom = () => {
      throw new Error('boom');
    };
    const sub = waiter({ requestReattach: boom });
    await expect(sub.w.wait('p1', false)).rejects.toThrow('boom');
    expect(sub.w.waiting('p1')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    const nav = waiter({ requestReattach: boom });
    const done = nav.w.wait('p1', true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await done).toBeUndefined();
    expect(nav.state.errors.length).toBeGreaterThan(0);
  });
});
