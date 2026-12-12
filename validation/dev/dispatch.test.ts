import { describe, expect, it } from 'vitest';
import { parseDevArgs } from './args';
import { commands } from './commands';
import { parseLogsArgs } from './commands/logs';
import { commandKey, dispatch, tokenize, type CommandTable } from './dispatch';

describe('commandKey', () => {
  it('regression: aliases resolve with or without the slash and in any case; inherited names are not aliases', () => {
    expect(commandKey('/cls')).toBe('clear');
    expect(commandKey('/?')).toBe('help');
    expect(commandKey('CLS')).toBe('clear');
    expect(commandKey('constructor')).toBe('constructor');
    expect(commandKey('/toString')).toBe('tostring');
  });
});

describe('logs', () => {
  const ctx = { session: { environment: { logs: () => [{ serviceId: 'api', text: 'a' }, { serviceId: 'api', text: 'b' }] } } } as never;

  it('regression: a count of 0 prints no log lines (slice(-0) would print them all)', async () => {
    expect(await dispatch(commands, ctx, 'logs 0')).toEqual({ kind: 'ran', output: 'no log lines' });
    expect(await dispatch(commands, ctx, 'logs 1')).toEqual({ kind: 'ran', output: '[api] b' });
  });
});

describe('tokenize', () => {
  it('splits on whitespace and keeps quoted paths whole', () => {
    expect(tokenize('launch   web  browser')).toEqual(['launch', 'web', 'browser']);
    expect(tokenize('launch "C:\\my kits\\web" env')).toEqual(['launch', 'C:\\my kits\\web', 'env']);
    expect(tokenize('   ')).toEqual([]);
  });
});

describe('dispatch', () => {
  const seen: string[][] = [];
  const table: CommandTable<null> = {
    echo: { summary: '', usage: 'echo', run: async (_ctx, args) => (seen.push(args), `said ${args.join(',')}`) },
    boom: { summary: '', usage: 'boom', run: async () => { throw new Error('nope'); } },
  };

  it('runs a known command with its arguments, case-insensitively', async () => {
    expect(await dispatch(table, null, 'ECHO a "b c"')).toEqual({ kind: 'ran', output: 'said a,b c' });
  });

  it('answers an unknown command with a help hint (and never reaches Object.prototype)', async () => {
    expect(await dispatch(table, null, 'frobnicate')).toEqual({ kind: 'unknown', message: 'Unknown command "frobnicate". Type /help for the commands.' });
    expect((await dispatch(table, null, 'constructor')).kind).toBe('unknown');
  });

  it('ignores an empty line and reports a thrown error as a failure', async () => {
    expect(await dispatch(table, null, '  ')).toEqual({ kind: 'empty' });
    expect(await dispatch(table, null, 'boom')).toEqual({ kind: 'failed', message: 'boom: nope' });
  });
});

describe('slash commands', () => {
  const ctx = (table: CommandTable<never>) => ({ table }) as never;

  it('regression: /help and help give the same output, generated from the table with "/" prefixes', async () => {
    const withSlash = await dispatch(commands, ctx(commands as never), '/help');
    const bare = await dispatch(commands, ctx(commands as never), 'help');
    expect(withSlash).toEqual(bare);
    expect(withSlash.kind).toBe('ran');
    const output = withSlash.kind === 'ran' ? output_(withSlash) : '';
    expect(output).toContain('/launch');
    expect(output).toContain('optional');
  });

  it('regression: /launch x dispatches to launch with args ["x"]', async () => {
    const seen: string[][] = [];
    const table: CommandTable<null> = { launch: { summary: '', usage: 'launch', run: async (_c, args) => void seen.push(args) } };
    expect((await dispatch(table, null, '/launch x')).kind).toBe('ran');
    expect(seen).toEqual([['x']]);
  });

  it('regression: ? gives help', async () => {
    const help = await dispatch(commands, ctx(commands as never), 'help');
    expect(await dispatch(commands, ctx(commands as never), '?')).toEqual(help);
  });

  it('regression: //help and a bare / are unknown commands pointing at /help', async () => {
    for (const line of ['//help', '/']) {
      const outcome = await dispatch(commands, null as never, line);
      expect(outcome).toEqual({ kind: 'unknown', message: `Unknown command "${line}". Type /help for the commands.` });
    }
  });
});

const output_ = (outcome: { kind: 'ran'; output?: string }) => outcome.output ?? '';

describe('clear', () => {
  const make = () => {
    const written: string[] = [];
    const touched: string[] = [];
    const session = new Proxy({}, { get: (_t, prop) => (touched.push(String(prop)), undefined) });
    const history = { cleared: 0 };
    const ctx = { session, write: (t: string) => void written.push(t), clearHistory: () => void (history.cleared += 1) };
    return { ctx: ctx as never, written, touched, history };
  };

  it('regression: clear, /clear and cls write the clear sequence (screen + scrollback) and leave the session untouched', async () => {
    for (const line of ['clear', '/clear', 'cls']) {
      const { ctx, written, touched, history } = make();
      expect((await dispatch(commands, ctx, line)).kind).toBe('ran');
      expect(written).toEqual(['\x1b[2J\x1b[3J\x1b[H']);
      expect(touched).toEqual([]);
      expect(history.cleared).toBe(0);
    }
  });

  it('regression: clear --history also empties the typed-line history; an unknown flag fails', async () => {
    const { ctx, history } = make();
    await dispatch(commands, ctx, 'clear --history');
    expect(history.cleared).toBe(1);
    expect((await dispatch(commands, make().ctx, 'clear --bogus')).kind).toBe('failed');
  });
});

describe('the registered table', () => {
  it('has every console command, each with a summary and usage', () => {
    expect(Object.keys(commands).sort()).toEqual(['check', 'clear', 'help', 'launch', 'list', 'logs', 'open', 'quit', 'rebuild', 'restart', 'start', 'status', 'stop', 'stopall', 'trust', 'url']);
    for (const c of Object.values(commands)) expect(c.summary && c.usage).toBeTruthy();
  });

  it('a command that needs an active launch fails with a clear message', async () => {
    const session = { get environment(): never { throw new Error('nothing is launched: use "launch <name|path>" first'); } };
    const outcome = await dispatch(commands, { session } as never, 'status');
    expect(outcome).toEqual({ kind: 'failed', message: 'status: nothing is launched: use "launch <name|path>" first' });
  });
});

describe('argument parsing', () => {
  it('logs: [service] [n]', () => {
    expect(parseLogsArgs([])).toEqual({ count: 40 });
    expect(parseLogsArgs(['10'])).toEqual({ count: 10 });
    expect(parseLogsArgs(['api'])).toEqual({ service: 'api', count: 40 });
    expect(parseLogsArgs(['api', '5'])).toEqual({ service: 'api', count: 5 });
    expect(() => parseLogsArgs(['api', 'x'])).toThrow(/usage/);
  });

  it('dev command line: flags, --scenarios (both forms) and the one-shot command', () => {
    expect(parseDevArgs(['check', 'all', '--scenarios', 'kits', '--no-build'])).toEqual({ noBuild: true, scenarioFlags: ['kits'], command: ['check', 'all'] });
    expect(parseDevArgs(['--scenarios=a', '--scenarios', 'b'])).toEqual({ noBuild: false, scenarioFlags: ['a', 'b'], command: [] });
    expect(parseDevArgs(['--scenarios'])).toBe('--scenarios needs a folder.');
  });
});
