import { describe, expect, it } from 'vitest';
import { Session } from './session';

const scenario = { name: 'web', dir: '/tmp/web' };

const fakeStarted = () => {
  const state = { closed: 0 };
  const started = {
    launcher: { url: 'https://localhost:1/#token=t', environment: { onChange: () => () => {}, view: () => null } },
    close: async () => void (state.closed += 1),
  };
  return { started, state };
};

describe('Session CA choice', () => {
  const browser = { newPage: async () => ({ goto: async () => {}, close: async () => {} }), close: async () => {} };

  it('regression: launch passes ca to the launcher: persistent by default, throwaway when set', async () => {
    for (const [deps, expected] of [[{}, 'persistent'], [{ ca: 'throwaway' as const }, 'throwaway']] as const) {
      const seen: Array<Record<string, unknown>> = [];
      const { started } = fakeStarted();
      const startLauncher = (async (options: Record<string, unknown>) => (seen.push(options), started)) as never;
      const session = new Session([], browser as never, () => {}, { startLauncher, ...deps });
      await session.launch(scenario);
      expect(seen[0]!.ca).toBe(expected);
      await session.shutdown();
    }
  });
});

describe('Session.launch', () => {
  it('regression: a launcher started before newPage() throws is closed, and the error is rethrown', async () => {
    const { started, state } = fakeStarted();
    const browser = { newPage: async () => { throw new Error('no page'); }, close: async () => {} };
    const session = new Session([], browser as never, () => {}, { startLauncher: (async () => started) as never });
    await expect(session.launch(scenario)).rejects.toThrow('no page');
    expect(state.closed).toBe(1);
    expect(session.active).toBeNull();
  });

  it('regression: a launcher started before the watch setup throws is closed too', async () => {
    const { started, state } = fakeStarted();
    started.launcher.environment.onChange = () => { throw new Error('no watch'); };
    let pageClosed = 0;
    const browser = { newPage: async () => ({ goto: async () => {}, close: async () => void (pageClosed += 1) }), close: async () => {} };
    const session = new Session([], browser as never, () => {}, { startLauncher: (async () => started) as never });
    await expect(session.launch(scenario)).rejects.toThrow('no watch');
    expect(state.closed).toBe(1);
    expect(pageClosed).toBe(1);
  });

  it('keeps the launcher open and active on success, and reports its URL', async () => {
    const { started, state } = fakeStarted();
    const visited: string[] = [];
    const browser = { newPage: async () => ({ goto: async (u: string) => void visited.push(u), close: async () => {} }), close: async () => {} };
    const session = new Session([], browser as never, () => {}, { startLauncher: (async () => started) as never });
    expect(await session.launch(scenario)).toBe(started.launcher.url);
    expect(visited).toEqual([started.launcher.url]);
    expect(state.closed).toBe(0);
    await session.shutdown();
    expect(state.closed).toBe(1);
  });
});
