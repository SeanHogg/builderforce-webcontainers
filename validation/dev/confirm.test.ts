import { describe, expect, it } from 'vitest';
import { createConfirm } from './confirm';

/** A readline stand-in: `answer` calls the pending question back, `close` fires 'close' (and never answers, as readline does). */
const fakeRl = () => {
  const state = { callback: undefined as undefined | ((a: string) => void), signal: undefined as AbortSignal | undefined, closers: new Set<() => void>(), asked: [] as string[] };
  const rl = {
    question: (q: string, options: { signal: AbortSignal }, cb: (a: string) => void) => void ((state.asked.push(q), (state.callback = cb), (state.signal = options.signal))),
    once: (_e: 'close', l: () => void) => void state.closers.add(l),
    off: (_e: 'close', l: () => void) => void state.closers.delete(l),
  };
  return { rl, state, close: () => [...state.closers].forEach((l) => l()) };
};

describe('createConfirm', () => {
  it('asks "<question> [y/N] " and resolves true only for y / yes', async () => {
    for (const [answer, expected] of [['y', true], [' YES ', true], ['n', false], ['', false], ['yep', false]] as const) {
      const { rl, state } = fakeRl();
      const pending = createConfirm(rl)('Run it?');
      expect(state.asked).toEqual(['Run it? [y/N] ']);
      state.callback!(answer);
      expect(await pending).toBe(expected);
      expect(state.closers.size).toBe(0);
    }
  });

  it('regression: closing readline while a question is pending resolves false instead of hanging', async () => {
    const { rl, state, close } = fakeRl();
    const pending = createConfirm(rl)('Run it?');
    close();
    expect(await pending).toBe(false);
    expect(state.signal!.aborted).toBe(true);
  });

  it('regression: interrupting the running command resolves a pending question false; an already-aborted one never asks', async () => {
    const { rl, state } = fakeRl();
    const controller = new AbortController();
    const pending = createConfirm(rl, () => controller.signal)('Run it?');
    controller.abort();
    expect(await pending).toBe(false);

    const again = fakeRl();
    expect(await createConfirm(again.rl, () => controller.signal)('Run it?')).toBe(false);
    expect(again.state.asked).toEqual([]);
    expect(state.closers.size).toBe(0);
  });

  it('a readline that is already closed (question throws) resolves false', async () => {
    const { rl } = fakeRl();
    rl.question = () => { throw new Error('closed'); };
    expect(await createConfirm(rl)('Run it?')).toBe(false);
  });
});
