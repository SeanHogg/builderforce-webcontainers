/**
 * Synchronous child processes, for a host that is already cross-origin
 * isolated (opt-in: nothing here is ever required, and nothing sets COOP/COEP).
 *
 * A process Worker cannot receive a message while it is blocked, so the result
 * travels through shared memory instead: the Worker posts the request with a
 * SharedArrayBuffer "slot" and blocks on it with `Atomics.wait`; the host runs
 * the child through the EXISTING asynchronous spawn (`runSyncSpawn` only wraps
 * it: collect output, enforce timeout/maxBuffer) and completes the slot.
 *
 * Slot layout: an Int32 header, then the stdout region, then the stderr region
 * (each `capacity` bytes). Both sides import this file, so the layout has one owner.
 * The primitives are injected (`SyncSpawnSupport`) so tests need no real isolation.
 */
import type { ChildHandle, ProcessOptions, StdioChunk } from './types.js';

export type SyncFailureCode = 'ETIMEDOUT' | 'ENOBUFS' | 'ENOENT';

export interface SyncSpawnRequest {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Written to the child's stdin, which is then closed. */
  input?: Uint8Array;
  /** Milliseconds; the child is killed with `killSignal` when it runs longer. */
  timeout?: number;
  /** Bytes of stdout and of stderr, each, the call may collect. */
  maxBuffer: number;
  killSignal?: string;
}

export interface SyncSpawnOutcome {
  /** The exit code; null when the child was ended by a signal (a timeout, an overflow). */
  status: number | null;
  signal: string | null;
  stdout: Uint8Array;
  stderr: Uint8Array;
  error?: { code: SyncFailureCode; message: string };
}

/** What `System.spawnSync` takes: the request without the slot plumbing. */
export type SyncSpawnOptions = Omit<SyncSpawnRequest, 'command' | 'args'>;

/** The slice of `Atomics` this protocol uses (injectable). */
export type AtomicsLike = Pick<typeof Atomics, 'wait' | 'notify' | 'store' | 'load'>;

export interface SyncSpawnSupport {
  createBuffer(bytes: number): SharedArrayBuffer;
  atomics: AtomicsLike;
}

/** Is this realm able to offer synchronous children? Never a requirement. */
export function syncSpawnAvailable(scope: { crossOriginIsolated?: boolean } = globalThis): boolean {
  return scope.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function' && typeof Atomics === 'object';
}

/** The largest region a slot may be sized for, whatever `maxBuffer` says. */
export const MAX_SYNC_CAPACITY = 64 * 1024 * 1024;
/** How long past `timeout` a waiter gives the host to answer before it reports the timeout itself. */
export const SYNC_GRACE_MS = 2000;

const FIELDS = { done: 0, status: 1, failure: 2, stdoutLength: 3, stderrLength: 4 } as const;
const HEADER_BYTES = 8 * 4;
const FAILURES: readonly (SyncFailureCode | undefined)[] = [undefined, 'ETIMEDOUT', 'ENOBUFS', 'ENOENT'];
const NO_STATUS = -1;

export const syncCapacity = (maxBuffer: number): number => Math.max(1, Math.min(Number.isFinite(maxBuffer) ? Math.floor(maxBuffer) : MAX_SYNC_CAPACITY, MAX_SYNC_CAPACITY));
const capacityOf = (slot: SharedArrayBuffer): number => (slot.byteLength - HEADER_BYTES) / 2;
const header = (slot: SharedArrayBuffer) => new Int32Array(slot, 0, 8);
const region = (slot: SharedArrayBuffer, which: 'stdout' | 'stderr', length: number) =>
  new Uint8Array(slot, HEADER_BYTES + (which === 'stdout' ? 0 : capacityOf(slot)), length);

const bytesOf = (chunk: StdioChunk): Uint8Array => (typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);

/** Host side: publish `outcome` into `slot` (output beyond its capacity is cut) and wake the waiter. */
export function completeSlot(slot: SharedArrayBuffer, outcome: SyncSpawnOutcome, atomics: AtomicsLike): void {
  const head = header(slot);
  const capacity = capacityOf(slot);
  const out = outcome.stdout.subarray(0, capacity);
  const err = outcome.stderr.subarray(0, capacity);
  region(slot, 'stdout', out.length).set(out);
  region(slot, 'stderr', err.length).set(err);
  atomics.store(head, FIELDS.stdoutLength, out.length);
  atomics.store(head, FIELDS.stderrLength, err.length);
  atomics.store(head, FIELDS.status, outcome.status ?? NO_STATUS);
  atomics.store(head, FIELDS.failure, FAILURES.indexOf(outcome.error?.code));
  atomics.store(head, FIELDS.done, 1);
  atomics.notify(head, FIELDS.done);
}

/** Worker side: block until the host completes `slot`. `timeoutMs` bounds the wait (the host died). */
export function awaitSlot(slot: SharedArrayBuffer, atomics: AtomicsLike, request: Pick<SyncSpawnRequest, 'command' | 'timeout' | 'killSignal'>): SyncSpawnOutcome {
  const head = header(slot);
  const killSignal = request.killSignal ?? 'SIGTERM';
  const limit = request.timeout && request.timeout > 0 ? request.timeout + SYNC_GRACE_MS : undefined;
  if (atomics.wait(head, FIELDS.done, 0, limit) === 'timed-out') {
    return { status: null, signal: killSignal, stdout: new Uint8Array(0), stderr: new Uint8Array(0), error: { code: 'ETIMEDOUT', message: `spawnSync ${request.command} ETIMEDOUT` } };
  }
  const failure = FAILURES[atomics.load(head, FIELDS.failure)];
  const status = atomics.load(head, FIELDS.status);
  return {
    status: status === NO_STATUS ? null : status,
    signal: status === NO_STATUS ? killSignal : null,
    stdout: region(slot, 'stdout', atomics.load(head, FIELDS.stdoutLength)).slice(),
    stderr: region(slot, 'stderr', atomics.load(head, FIELDS.stderrLength)).slice(),
    error: failure ? { code: failure, message: `spawnSync ${request.command} ${failure}` } : undefined,
  };
}

/** Worker side: allocate a slot, hand it (with the request) to `send`, and block for the outcome. */
export function requestSyncSpawn(support: SyncSpawnSupport, send: (slot: SharedArrayBuffer, request: SyncSpawnRequest) => void, request: SyncSpawnRequest): SyncSpawnOutcome {
  const slot = support.createBuffer(HEADER_BYTES + 2 * syncCapacity(request.maxBuffer));
  send(slot, request);
  return awaitSlot(slot, support.atomics, request);
}

export interface SyncSpawnHost {
  /** The existing asynchronous spawn (a ChildHandle). */
  spawn(command: string, args: string[], options: ProcessOptions): ChildHandle;
  atomics: AtomicsLike;
  setTimer?(callback: () => void, ms: number): unknown;
  clearTimer?(timer: unknown): void;
}

/** Host side: run `request` through the async spawn, collect its output, and complete `slot`. */
export function runSyncSpawn(host: SyncSpawnHost, request: SyncSpawnRequest, slot: SharedArrayBuffer): void {
  const finish = (outcome: SyncSpawnOutcome) => completeSlot(slot, outcome, host.atomics);
  const empty = new Uint8Array(0);
  let child: ChildHandle;
  try {
    child = host.spawn(request.command, request.args, { cwd: request.cwd, env: request.env });
  } catch (error) {
    const code = (error as { code?: string }).code;
    return finish({ status: 127, signal: null, stdout: empty, stderr: empty, error: code === 'ENOENT' || code === undefined ? { code: 'ENOENT', message: (error as Error).message } : undefined });
  }
  const capacity = syncCapacity(request.maxBuffer);
  const killSignal = request.killSignal ?? 'SIGTERM';
  const chunks = { stdout: [] as Uint8Array[], stderr: [] as Uint8Array[] };
  const sizes = { stdout: 0, stderr: 0 };
  let failure: SyncFailureCode | undefined;
  const stop = (code: SyncFailureCode) => {
    if (failure) return;
    failure = code;
    child.kill(killSignal);
  };
  const take = (which: 'stdout' | 'stderr') => (chunk: StdioChunk) => {
    const bytes = bytesOf(chunk);
    chunks[which].push(bytes);
    sizes[which] += bytes.length;
    if (sizes[which] > capacity) stop('ENOBUFS');
  };
  child.onStdout(take('stdout'));
  child.onStderr(take('stderr'));
  const timer = request.timeout && request.timeout > 0 ? (host.setTimer ?? setTimeout)(() => stop('ETIMEDOUT'), request.timeout) : undefined;
  if (request.input?.length) child.write(request.input);
  child.closeStdin();
  void child.exit.then((code) => {
    if (timer !== undefined) (host.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(timer);
    finish({
      status: failure ? null : code,
      signal: failure ? killSignal : null,
      stdout: concat(chunks.stdout, capacity),
      stderr: concat(chunks.stderr, capacity),
      error: failure ? { code: failure, message: `spawnSync ${request.command} ${failure}` } : undefined,
    });
  });
}

function concat(parts: Uint8Array[], limit: number): Uint8Array {
  const out = new Uint8Array(Math.min(limit, parts.reduce((n, p) => n + p.length, 0)));
  let at = 0;
  for (const part of parts) {
    const take = part.subarray(0, out.length - at);
    out.set(take, at);
    at += take.length;
    if (at >= out.length) break;
  }
  return out;
}
