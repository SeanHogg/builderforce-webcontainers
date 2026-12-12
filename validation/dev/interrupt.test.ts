import { describe, expect, it } from 'vitest';
import { createInterrupt } from './interrupt';

const make = () => {
  const state = { handler: (() => {}) as () => void, exits: [] as number[], logs: [] as string[] };
  const interrupt = createInterrupt({ onSignal: (h) => void (state.handler = h), exit: (c) => void state.exits.push(c), log: (m) => void state.logs.push(m) });
  return { interrupt, state };
};

describe('createInterrupt', () => {
  it('regression: the first signal aborts without exiting, and the exit code becomes 130', () => {
    const { interrupt, state } = make();
    expect(interrupt.signal.aborted).toBe(false);
    expect(interrupt.exitCodeFor(1)).toBe(1);
    state.handler();
    expect(interrupt.signal.aborted).toBe(true);
    expect(state.exits).toEqual([]);
    expect(state.logs).toHaveLength(1);
    expect(interrupt.exitCodeFor(0)).toBe(130);
  });

  it('regression: the second signal force-exits with 130', () => {
    const { state } = make();
    state.handler();
    state.handler();
    expect(state.exits).toEqual([130]);
  });
});
