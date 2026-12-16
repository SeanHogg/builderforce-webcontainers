/** The pnpm command line: --dir anywhere it belongs, install's filters and flags, run/exec, and unknown options named. */
import { describe, expect, it } from 'vitest';
import { parsePnpmArgs } from '../../src/shell/pnpmArgs.js';

const install = (extra: object = {}) => ({ kind: 'install', filters: [], frozenLockfile: false, ignoreScripts: false, prod: false, operands: [], dir: undefined, ...extra });

describe('parsePnpmArgs', () => {
  it('regression: reads the Builderforce setup line (repeated {./path}... filters are selectors, never packages)', () => {
    expect(parsePnpmArgs(['install', '--frozen-lockfile', '--ignore-scripts', '--filter', '{./frontend}...', '--filter', '{./api}...', '--filter={./documents}...'])).toEqual(
      install({ frozenLockfile: true, ignoreScripts: true, filters: ['{./frontend}...', '{./api}...', '{./documents}...'] }),
    );
  });

  it('takes --filter / -F before the subcommand too, and i for install', () => {
    expect(parsePnpmArgs(['--filter', '@acme/web', 'i', '-F', 'api', '--prod'])).toEqual(install({ filters: ['@acme/web', 'api'], prod: true }));
    expect(parsePnpmArgs([])).toEqual(install());
    expect(parsePnpmArgs(['install', '--production', '-P', '--prefer-offline', '--no-frozen-lockfile'])).toEqual(install({ prod: true }));
  });

  it('regression: reads --dir / -C before or after the subcommand, in every spelling', () => {
    expect(parsePnpmArgs(['--dir', 'api', 'run', 'gen:container'])).toEqual({ kind: 'run', dir: 'api', script: 'gen:container', args: [] });
    expect(parsePnpmArgs(['-C', 'api', 'install'])).toEqual(install({ dir: 'api' }));
    expect(parsePnpmArgs(['-Capi', 'install'])).toEqual(install({ dir: 'api' }));
    expect(parsePnpmArgs(['--dir=api', 'install'])).toEqual(install({ dir: 'api' }));
    expect(parsePnpmArgs(['install', '--dir', 'api'])).toEqual(install({ dir: 'api' }));
    expect(parsePnpmArgs(['run', '--dir=api', 'build'])).toEqual({ kind: 'run', dir: 'api', script: 'build', args: [] });
    expect(parsePnpmArgs(['add', '-D', 'zod', '--dir', 'web'])).toEqual({ kind: 'other', dir: 'web', args: ['add', '-D', 'zod'] });
  });

  it('gives everything after the script or command name to it', () => {
    expect(parsePnpmArgs(['run', 'dev', '--port', '3000', '--dir', 'x'])).toEqual({ kind: 'run', dir: undefined, script: 'dev', args: ['--port', '3000', '--dir', 'x'] });
    expect(parsePnpmArgs(['run', 'dev', '--', '--port', '3000'])).toEqual({ kind: 'run', dir: undefined, script: 'dev', args: ['--port', '3000'] });
    expect(parsePnpmArgs(['-C', 'api', 'exec', 'tsc', '--noEmit'])).toEqual({ kind: 'exec', dir: 'api', args: ['tsc', '--noEmit'] });
    expect(parsePnpmArgs(['run'])).toEqual({ kind: 'run', dir: undefined, script: undefined, args: [] });
    expect(parsePnpmArgs(['-C', 'api', 'dev', '--host'])).toEqual({ kind: 'other', dir: 'api', args: ['dev', '--host'] });
  });

  it('answers the version', () => {
    expect(parsePnpmArgs(['-v'])).toEqual({ kind: 'version' });
    expect(parsePnpmArgs(['--version'])).toEqual({ kind: 'version' });
  });

  it('regression: an unknown option is an error naming it, never a package or a selector', () => {
    expect(parsePnpmArgs(['install', '--bogus', 'x'])).toEqual({ kind: 'error', message: 'unknown option "--bogus" for install' });
    expect(parsePnpmArgs(['-r', 'install'])).toEqual({ kind: 'error', message: 'unknown option "-r"' });
    expect(parsePnpmArgs(['run', '--if-present', 'build'])).toEqual({ kind: 'error', message: 'unknown option "--if-present" for run' });
    expect(parsePnpmArgs(['install', '--filter'])).toEqual({ kind: 'error', message: '--filter needs a value' });
    expect(parsePnpmArgs(['--dir', '--filter', 'x'])).toEqual({ kind: 'error', message: '--dir needs a value' });
  });

  it('refuses --filter with a command other than install', () => {
    expect(parsePnpmArgs(['--filter', 'api', 'run', 'build'])).toEqual({ kind: 'error', message: '--filter is supported with install only, not "run"' });
    expect(parsePnpmArgs(['add', 'zod', '--filter', 'api'])).toEqual({ kind: 'error', message: '--filter is supported with install only, not "add"' });
  });
});
