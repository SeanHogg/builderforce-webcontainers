/**
 * `execSync`, `execFileSync` and `spawnSync`, as Node returns and throws them,
 * over `System.spawnSync` (system/syncSpawn.ts: the host runs the child through
 * the asynchronous spawn while this process blocks on a SharedArrayBuffer).
 * A few pure queries are answered in-process (syncAnswers.ts), isolated or not.
 * Without a `spawnSync` on the system the host is not cross-origin isolated and
 * every other call throws `SyncChildUnavailableError`: isolation is never required.
 */
import { Buffer } from './buffer.js';
import { childEnv, invocationOf, quote } from './childInvocation.js';
import type { ChildProcessDeps } from './childProcess.js';
import { ERRNO } from './fs/stats.js';
import { answerSync } from './syncAnswers.js';
import type { SyncSpawnOutcome } from '../system/syncSpawn.js';

export const SYNC_CHILD_DOC = 'README.md#synchronous-child-processes';
const DEFAULT_MAX_BUFFER = 1024 * 1024;

/**
 * A synchronous child was requested on a host that is not cross-origin isolated.
 * Keeps Node's `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` code (what callers already
 * test for); `requires` names the missing capability.
 */
export class SyncChildUnavailableError extends Error {
  readonly code = 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM';
  readonly requires = 'cross-origin-isolation';
  constructor(readonly api: string) {
    super(`child_process.${api} needs a cross-origin isolated host (crossOriginIsolated and SharedArrayBuffer) to block on a child process; this host is not isolated. Use the asynchronous form (exec, execFile, spawn), or serve the page with COOP/COEP headers. See ${SYNC_CHILD_DOC}.`);
    this.name = 'SyncChildUnavailableError';
  }
}

export interface SyncOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  shell?: boolean | string;
  input?: string | Uint8Array;
  encoding?: string | null;
  timeout?: number;
  maxBuffer?: number;
  killSignal?: string;
  stdio?: unknown;
}

/** The Node-shaped error of a child that could not run to completion. */
interface SyncFailure extends Error {
  code: string;
  errno: number;
  syscall: string;
  path: string;
  spawnargs: string[];
}

function syncFailure(message: string, code: string, command: string, args: string[]): SyncFailure {
  const errno = (ERRNO[code] ?? ERRNO.ENOBUFS!)[0];
  return Object.assign(new Error(message), { code, errno, syscall: `spawnSync ${command}`, path: command, spawnargs: args });
}

type Output = Buffer | string;
const decode = (bytes: Uint8Array, encoding?: string | null): Output => (encoding && encoding !== 'buffer' ? Buffer.from(bytes).toString(encoding as 'utf8') : Buffer.from(bytes));
const stdioOf = (options: SyncOptions, fd: 0 | 1 | 2): unknown => (Array.isArray(options.stdio) ? options.stdio[fd] : options.stdio);

export function createSyncChild(deps: ChildProcessDeps) {
  function run(api: string, command: string, args: string[], options: SyncOptions) {
    const answer = answerSync([command, ...args].join(' '), { env: childEnv(options, deps.env), registry: deps.system.registry });
    if (answer !== undefined) return { outcome: { status: 0, signal: null, stdout: new TextEncoder().encode(answer), stderr: new Uint8Array(0) } as SyncSpawnOutcome, failure: undefined };
    const spawnSync = deps.system.spawnSync;
    if (!spawnSync) throw new SyncChildUnavailableError(api);
    const [file, argv] = invocationOf(command, args, options);
    const input = options.input === undefined ? undefined : typeof options.input === 'string' ? new TextEncoder().encode(options.input) : options.input;
    let outcome: SyncSpawnOutcome;
    let failure: SyncFailure | undefined;
    try {
      outcome = spawnSync.call(deps.system, file, argv, {
        cwd: options.cwd ?? deps.cwd(),
        env: childEnv(options, deps.env),
        input,
        timeout: options.timeout,
        maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
        killSignal: options.killSignal,
      });
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'ENOENT';
      outcome = { status: null, signal: null, stdout: new Uint8Array(0), stderr: new Uint8Array(0) };
      failure = syncFailure(`spawnSync ${command} ${code}`, code, command, args);
    }
    if (outcome.error) failure = syncFailure(outcome.error.message.replace(/^spawnSync \S+/, `spawnSync ${command}`), outcome.error.code, command, args);
    return { outcome, failure };
  }

  /** The Node-shaped `spawnSync` result: never throws for a non-zero exit. */
  function spawnSync(command: string, argsOrOptions?: string[] | SyncOptions, maybeOptions?: SyncOptions) {
    const [args, options] = Array.isArray(argsOrOptions) ? [argsOrOptions.map(String), maybeOptions ?? {}] : [[], argsOrOptions ?? {}];
    const { outcome, failure } = run('spawnSync', command, args, options);
    const stdout = decode(outcome.stdout, options.encoding);
    const stderr = decode(outcome.stderr, options.encoding);
    return { pid: 0, output: [null, stdout, stderr], stdout, stderr, status: outcome.status, signal: outcome.signal, ...(failure ? { error: failure } : {}) };
  }

  /** What `execSync`/`execFileSync` share: stderr goes to the parent unless piped, a failure throws with the child's output on it. */
  function checked(api: string, label: string, command: string, args: string[], options: SyncOptions): Output | null {
    const { outcome, failure } = run(api, command, args, options);
    const stdout = decode(outcome.stdout, options.encoding);
    const stderr = decode(outcome.stderr, options.encoding);
    if (stdioOf(options, 2) !== 'pipe' && outcome.stderr.length) deps.stderr(outcome.stderr);
    const inheritOut = stdioOf(options, 1) === 'inherit';
    if (inheritOut) deps.stdout(outcome.stdout);
    if (failure || outcome.status !== 0) {
      const text = Buffer.from(outcome.stderr).toString('utf8');
      const error = failure ?? new Error(`Command failed: ${label}${text ? `\n${text}` : ''}`);
      throw Object.assign(error, { status: outcome.status, signal: outcome.signal, output: [null, stdout, stderr], pid: 0, stdout, stderr });
    }
    return inheritOut ? null : stdout;
  }

  return {
    spawnSync,
    execSync: (command: string, options: SyncOptions = {}) => checked('execSync', command, command, [], { ...options, shell: options.shell ?? true }),
    execFileSync(file: string, argsOrOptions?: string[] | SyncOptions, maybeOptions?: SyncOptions) {
      const [args, options] = Array.isArray(argsOrOptions) ? [argsOrOptions.map(String), maybeOptions ?? {}] : [[], argsOrOptions ?? {}];
      return checked('execFileSync', [file, ...args].map(quote).join(' '), file, args, options);
    },
  };
}
