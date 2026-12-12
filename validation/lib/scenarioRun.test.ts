import { describe, expect, it } from 'vitest';
import { runScenario } from './scenarioRun';

const scenario = { name: 'web', dir: '/tmp/web' };

const fakeLauncher = () => {
  const state = { closed: 0, listeners: 0 };
  const started = {
    launcher: {
      url: 'https://localhost:1/#token=t',
      environment: {
        view: () => ({ services: [{ id: 'api', state: 'starting' }] }),
        onChange: () => (state.listeners++, () => void state.listeners--),
      },
    },
    reports: [],
    errors: [],
    close: async () => void (state.closed += 1),
  };
  return { started, state };
};

describe('runScenario abort', () => {
  it('regression: aborting during the wait closes the launcher and releases the subscription', async () => {
    const { started, state } = fakeLauncher();
    const controller = new AbortController();
    const run = runScenario({
      scenario,
      page: { goto: async () => void setTimeout(() => controller.abort(), 5) },
      timeoutMs: 60_000,
      signal: controller.signal,
      deps: { startLauncher: (async () => started) as never },
    });
    const result = await run;
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual(['aborted']);
    expect(state.closed).toBe(1);
    expect(state.listeners).toBe(0);
  });

  it('regression: aborting while the launcher is still starting closes it once it is up and never opens the page', async () => {
    const { started, state } = fakeLauncher();
    const controller = new AbortController();
    let gotos = 0;
    const result = await runScenario({
      scenario,
      page: { goto: async () => void gotos++ },
      timeoutMs: 60_000,
      signal: controller.signal,
      deps: { startLauncher: (async () => (controller.abort(), started)) as never },
    });
    expect(result.problems).toEqual(['aborted']);
    expect(gotos).toBe(0);
    expect(state.closed).toBe(1);
  });

  it('regression: a scenario run (check) asks for the default throwaway CA, never the persistent one', async () => {
    const { started } = fakeLauncher();
    const seen: Record<string, unknown>[] = [];
    const controller = new AbortController();
    await runScenario({
      scenario,
      page: { goto: async () => {} },
      timeoutMs: 10,
      signal: controller.signal,
      deps: { startLauncher: (async (options: Record<string, unknown>) => (seen.push(options), started)) as never },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.ca).toBeUndefined();
  });

  it('regression: an already-aborted signal starts nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    let started = 0;
    const result = await runScenario({ scenario, page: { goto: async () => {} }, timeoutMs: 1000, signal: controller.signal, deps: { startLauncher: (async () => void started++) as never } });
    expect(result.problems).toEqual(['aborted']);
    expect(started).toBe(0);
  });
});
