import { describe, expect, it, vi } from 'vitest';

const written: unknown[][] = [];
vi.mock('./results', () => ({ writeScenarioResults: (results: unknown[]) => (written.push(results), 'results.json') }));

import { commands } from './commands';
import { dispatch } from './dispatch';

describe('check with an aborted signal', () => {
  it('regression: starts nothing, still writes the results file and fails the run', async () => {
    const controller = new AbortController();
    controller.abort();
    let pages = 0;
    const ctx = {
      signal: controller.signal,
      exitCode: 0,
      timeoutMs: 1000,
      session: {
        scenarios: [{ name: 'a', dir: '/x' }],
        generation: 0,
        print: () => {},
        resolve: (n: string) => ({ name: n, dir: '/x' }),
        browser: { newPage: async () => void pages++ },
      },
    };
    const outcome = await dispatch(commands, ctx as never, 'check all');
    expect(outcome.kind).toBe('ran');
    expect(pages).toBe(0);
    expect(written).toEqual([[]]);
    expect(ctx.exitCode).toBe(1);
  });
});
