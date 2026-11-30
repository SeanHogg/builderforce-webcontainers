import { describe, expect, it } from 'vitest';
import { Buffer as RuntimeBuffer } from '../../src/node/buffer.js';
import { createSyncChild, SyncChildUnavailableError } from '../../src/node/syncChild.js';
import { createChildProcessModule } from '../../src/node/childProcess.js';
import type { ChildProcessDeps } from '../../src/node/childProcess.js';
import type { SyncSpawnOutcome } from '../../src/system/syncSpawn.js';

const bytes = (s: string) => new TextEncoder().encode(s);
const ok = (stdout = '', stderr = '', status: number | null = 0): SyncSpawnOutcome => ({ status, signal: null, stdout: bytes(stdout), stderr: bytes(stderr) });

function harness(outcome?: SyncSpawnOutcome | Error) {
  const calls: { file: string; args: string[]; options: Record<string, unknown> }[] = [];
  const parentStderr: string[] = [];
  const system = {
    spawnSync:
      outcome === undefined
        ? undefined
        : (file: string, args: string[], options: Record<string, unknown>) => {
            calls.push({ file, args, options });
            if (outcome instanceof Error) throw outcome;
            return outcome;
          },
  };
  const deps = {
    system,
    cwd: () => '/work',
    env: () => ({ A: '1', B: undefined }),
    stdout: () => undefined,
    stderr: (c: string | Uint8Array) => void parentStderr.push(typeof c === 'string' ? c : new TextDecoder().decode(c)),
  } as unknown as ChildProcessDeps;
  return { api: createSyncChild(deps), calls, parentStderr };
}

describe('sync child processes: not isolated', () => {
  it('regression: without a host spawnSync, every sync call throws a typed error that names the fix', () => {
    const { api } = harness();
    for (const call of [() => api.execSync('ls'), () => api.execFileSync('ls'), () => api.spawnSync('ls')]) {
      let caught: unknown;
      try {
        call();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SyncChildUnavailableError);
      expect(caught).toMatchObject({ code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM', requires: 'cross-origin-isolation' });
      expect((caught as Error).message).toMatch(/cross-origin isolated/);
      expect((caught as Error).message).toMatch(/README\.md#synchronous-child-processes/);
    }
  });

  it('the module exposes the sync functions either way', () => {
    const cp = createChildProcessModule({ system: {}, cwd: () => '/', env: () => ({}) } as unknown as ChildProcessDeps);
    expect(typeof cp.execSync).toBe('function');
    expect(typeof cp.spawnSync).toBe('function');
    expect(typeof cp.execFileSync).toBe('function');
  });
});

describe('sync child processes: isolated host', () => {
  it('execSync returns a Buffer by default and a string with an encoding, through bfsh -c', () => {
    const { api, calls } = harness(ok('hello\n'));
    const buffer = api.execSync('echo hello') as InstanceType<typeof RuntimeBuffer>;
    expect(buffer instanceof RuntimeBuffer).toBe(true);
    expect(buffer.toString()).toBe('hello\n');
    expect(api.execSync('echo hello', { encoding: 'utf8' })).toBe('hello\n');
    expect(calls[0]).toMatchObject({ file: 'bfsh', args: ['-c', 'echo hello'], options: { cwd: '/work', env: { A: '1' } } });
  });

  it('execSync throws on a non-zero exit with status, stderr and stdout on the error', () => {
    const { api, parentStderr } = harness(ok('partial', 'boom\n', 3));
    let error: (Error & Record<string, unknown>) | undefined;
    try {
      api.execSync('fail', { encoding: 'utf8' });
    } catch (e) {
      error = e as Error & Record<string, unknown>;
    }
    expect(error?.message).toBe('Command failed: fail\nboom\n');
    expect(error).toMatchObject({ status: 3, signal: null, stdout: 'partial', stderr: 'boom\n' });
    expect(parentStderr.join('')).toBe('boom\n'); // Node: stderr goes to the parent unless piped
  });

  it('execSync with stdio pipe keeps stderr off the parent', () => {
    const { api, parentStderr } = harness(ok('', 'quiet\n', 1));
    expect(() => api.execSync('x', { stdio: 'pipe' })).toThrow();
    expect(parentStderr).toEqual([]);
  });

  it('timeout and input reach the host; a timeout throws ETIMEDOUT with its signal', () => {
    const { api, calls } = harness({ ...ok(), status: null, signal: 'SIGTERM', error: { code: 'ETIMEDOUT', message: 'spawnSync sh ETIMEDOUT' } });
    let error: (Error & Record<string, unknown>) | undefined;
    try {
      api.execSync('sleep 9', { timeout: 50, input: 'data' });
    } catch (e) {
      error = e as Error & Record<string, unknown>;
    }
    expect(error).toMatchObject({ code: 'ETIMEDOUT', signal: 'SIGTERM', status: null });
    expect(calls[0]!.options).toMatchObject({ timeout: 50, maxBuffer: 1024 * 1024 });
    expect(new TextDecoder().decode(calls[0]!.options.input as Uint8Array)).toBe('data');
  });

  it('execFileSync runs the file directly and quotes it in the failure message', () => {
    const { api, calls } = harness(ok('', '', 1));
    expect(() => api.execFileSync('git', ['commit', '-m', 'a b'])).toThrow('Command failed: git commit -m \'a b\'');
    expect(calls[0]).toMatchObject({ file: 'git', args: ['commit', '-m', 'a b'] });
  });

  it('spawnSync returns the Node result shape and never throws for a non-zero exit', () => {
    const { api } = harness(ok('o', 'e', 2));
    const result = api.spawnSync('tool', ['x'], { encoding: 'utf8' });
    expect(result).toMatchObject({ status: 2, signal: null, stdout: 'o', stderr: 'e' });
    expect(result.output).toEqual([null, 'o', 'e']);
    expect('error' in result).toBe(false);
    expect(api.spawnSync('tool').stdout instanceof RuntimeBuffer).toBe(true);
  });

  it('spawnSync reports a missing command as result.error with code ENOENT', () => {
    const { api } = harness(Object.assign(new Error('x'), { code: 'ENOENT' }));
    const result = api.spawnSync('ghost');
    expect(result.status).toBeNull();
    expect(result.error).toMatchObject({ code: 'ENOENT', syscall: 'spawnSync ghost', path: 'ghost' });
  });
});
