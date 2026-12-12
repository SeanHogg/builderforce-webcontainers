import { describe, expect, it } from 'vitest';
import { createCaTrust, type TrustStatus } from '../lib/caTrust';
import { openerFor } from '../lib/openExternal';
import { parseDevArgs } from './args';
import { commands } from './commands';
import { TRUST_HINT } from './commands/launch';
import { dispatch } from './dispatch';
import { Session } from './session';

const command = { command: 'C:\\Windows\\System32\\certutil.exe', args: ['-user', '-addstore', 'Root', 'ca.cer'], cwd: 'C:\\ca', display: 'certutil -user -addstore Root ca.cer' };

const trustCtx = (status: TrustStatus, answer: boolean) => {
  const seen = { printed: [] as string[], asked: [] as string[], ran: [] as unknown[] };
  const ctx = {
    session: { print: (l: string) => void seen.printed.push(l) },
    caTrust: { status: async () => status, run: async (c: unknown) => (seen.ran.push(c), 0) },
    confirm: async (q: string) => (seen.asked.push(q), answer),
  };
  return { ctx: ctx as never, seen };
};

describe('trust', () => {
  it('regression: already trusted says so and asks nothing', async () => {
    const { ctx, seen } = trustCtx({ trusted: true, plan: { kind: 'command', trust: command } }, true);
    expect(await dispatch(commands, ctx, '/trust')).toEqual({ kind: 'ran', output: 'The launcher CA is already trusted.' });
    expect(seen.asked).toEqual([]);
    expect(seen.ran).toEqual([]);
  });

  it('regression: declined prints the command, asks, and runs nothing', async () => {
    const { ctx, seen } = trustCtx({ trusted: false, plan: { kind: 'command', trust: command } }, false);
    const outcome = await dispatch(commands, ctx, 'trust');
    expect(outcome.kind === 'ran' && outcome.output).toContain('Not trusted');
    expect(seen.printed.join('\n')).toContain(command.display);
    expect(seen.asked).toHaveLength(1);
    expect(seen.ran).toEqual([]);
  });

  it('regression: accepted runs the launcher\'s command and reports the outcome', async () => {
    const { ctx, seen } = trustCtx({ trusted: false, plan: { kind: 'command', trust: command } }, true);
    expect(await dispatch(commands, ctx, 'trust')).toEqual({ kind: 'ran', output: 'Trusted.' });
    expect(seen.ran).toEqual([command]);
  });

  it('an unsupported platform prints the plan\'s instructions and runs nothing', async () => {
    const { ctx, seen } = trustCtx({ trusted: null, plan: { kind: 'manual', instructions: 'do it by hand' } }, true);
    const outcome = await dispatch(commands, ctx, 'trust');
    expect(outcome.kind === 'ran' && outcome.output).toContain('do it by hand');
    expect(seen.asked).toEqual([]);
  });
});

describe('createCaTrust', () => {
  it('asks the launcher for the CA, the plan and the check, and runs the check silently', async () => {
    const ca = { certPem: 'p', certPath: 'a', derPath: 'b' };
    const launcher = {
      defaultCaStoreDir: () => '/store',
      loadOrCreateLocalCa: async (dir: string) => (dir === '/store' ? ca : (() => { throw new Error('wrong store'); })()),
      caTrustCommand: () => ({ kind: 'command' as const, trust: command }),
      caTrustCheckCommand: () => ({ ...command, display: 'check' }),
    };
    const runs: string[] = [];
    const trust = createCaTrust({ load: async () => launcher as never, exec: async (c, stdio) => (runs.push(`${c.display}:${stdio}`), 0) });
    expect((await trust.status()).trusted).toBe(true);
    expect(runs).toEqual(['check:ignore']);
    await trust.run(command);
    expect(runs[1]).toBe(`${command.display}:inherit`);
  });

  it('trusted is null where the platform has no cheap check', async () => {
    const launcher = {
      defaultCaStoreDir: () => '/s',
      loadOrCreateLocalCa: async () => ({}),
      caTrustCommand: () => ({ kind: 'manual' as const, instructions: 'x' }),
      caTrustCheckCommand: () => null,
    };
    expect((await createCaTrust({ load: async () => launcher as never }).status()).trusted).toBeNull();
  });
});

describe('open', () => {
  const active = { started: { launcher: { url: 'https://localhost:9/#token=t' } } };

  it('opens the active launcher URL, with or without "external"', async () => {
    for (const line of ['open', '/open external']) {
      const opened: string[] = [];
      const ctx = { session: { active }, openExternal: async (u: string) => void opened.push(u) };
      expect((await dispatch(commands, ctx as never, line)).kind).toBe('ran');
      expect(opened).toEqual([active.started.launcher.url]);
    }
  });

  it('regression: no active launcher gives a clear message and opens nothing', async () => {
    const opened: string[] = [];
    const ctx = { session: { active: null }, openExternal: async (u: string) => void opened.push(u) };
    expect(await dispatch(commands, ctx as never, 'open')).toEqual({ kind: 'failed', message: 'open: nothing is launched: use "launch <name|path>" first' });
    expect(opened).toEqual([]);
  });

  it('rejects an unknown argument', async () => {
    const ctx = { session: { active }, openExternal: async () => {} };
    expect((await dispatch(commands, ctx as never, 'open internal')).kind).toBe('failed');
  });

  it('the platform opener passes the URL as one argument, never through a shell line', () => {
    const url = 'https://localhost:9/#token=a&b';
    expect(openerFor(url, 'win32')).toEqual({ command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] });
    expect(openerFor(url, 'darwin')).toEqual({ command: 'open', args: [url] });
    expect(openerFor(url, 'linux')).toEqual({ command: 'xdg-open', args: [url] });
  });
});

describe('launch hint and scenario suggestions', () => {
  const browser = { newPage: async () => ({ goto: async () => {}, close: async () => {} }), close: async () => {} };
  const started = { launcher: { url: 'https://localhost:1/#token=t', environment: { onChange: () => () => {}, view: () => null } }, close: async () => {} };
  const make = (ca: 'persistent' | 'throwaway', scenarios: { name: string; dir: string }[] = [{ name: 'web', dir: '/tmp/web' }]) =>
    new Session(scenarios, browser as never, () => {}, { startLauncher: (async () => started) as never, ca });
  const status = (trusted: boolean | null) => ({ trusted, plan: { kind: 'manual' as const, instructions: '' } });

  it('regression: an untrusted persistent CA adds the one-line /trust hint after the launch line', async () => {
    const ctx = { session: make('persistent'), caTrust: { status: async () => status(false) } };
    const outcome = await dispatch(commands, ctx as never, 'launch web');
    expect(outcome.kind === 'ran' && outcome.output?.split('\n')).toEqual([`launched web: ${started.launcher.url}`, TRUST_HINT]);
  });

  it('no hint when trusted or with a throwaway CA; a failing check is reported', async () => {
    const trusted = { session: make('persistent'), caTrust: { status: async () => status(true) } };
    expect(await dispatch(commands, trusted as never, 'launch web')).toEqual({ kind: 'ran', output: `launched web: ${started.launcher.url}` });
    const throwaway = { session: make('throwaway'), caTrust: { status: async () => { throw new Error('should not be asked'); } } };
    expect(await dispatch(commands, throwaway as never, 'launch web')).toEqual({ kind: 'ran', output: `launched web: ${started.launcher.url}` });
    const broken = { session: make('persistent'), caTrust: { status: async () => { throw new Error('certutil missing'); } } };
    const outcome = await dispatch(commands, broken as never, 'launch web');
    expect(outcome.kind === 'ran' && outcome.output).toContain('certutil missing');
  });

  it('regression: an unknown scenario name suggests the closest, or says how to load kits when none are loaded', () => {
    const named = make('persistent', [{ name: 'growth-workforce', dir: '/x' }]);
    expect(() => named.resolve('growth-workers')).toThrow('Did you mean "growth-workforce"?');
    expect(() => make('persistent', []).resolve('growth-workers')).toThrow(/pnpm kits:dev.*--scenarios <dir>/);
  });
});

describe('--throwaway-ca', () => {
  it('is parsed, and absent by default', () => {
    expect(parseDevArgs(['--throwaway-ca', 'list'])).toEqual({ noBuild: false, scenarioFlags: [], throwawayCa: true, command: ['list'] });
    expect(parseDevArgs(['list'])).toEqual({ noBuild: false, scenarioFlags: [], command: ['list'] });
  });
});
