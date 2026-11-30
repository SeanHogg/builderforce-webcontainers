import { describe, expect, it } from 'vitest';
import { awaitSlot, completeSlot, requestSyncSpawn, runSyncSpawn, syncCapacity, syncSpawnAvailable, MAX_SYNC_CAPACITY, type ChildHandle, type SyncSpawnRequest } from '../../src/index.js';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const request = (over: Partial<SyncSpawnRequest> = {}): SyncSpawnRequest => ({ command: 'tool', args: [], maxBuffer: 1024, ...over });

/** A child the test drives: emit output, then `finish`. */
function fakeChild() {
  const out: ((c: string | Uint8Array) => void)[] = [];
  const err: ((c: string | Uint8Array) => void)[] = [];
  let finish!: (code: number) => void;
  const exit = new Promise<number>((resolve) => (finish = resolve));
  const calls = { written: [] as unknown[], closed: false, killed: [] as string[] };
  const handle: ChildHandle = {
    pid: 1,
    onStdout: (l) => (out.push(l), () => undefined),
    onStderr: (l) => (err.push(l), () => undefined),
    write: (d) => void calls.written.push(d),
    closeStdin: () => void (calls.closed = true),
    kill: (s) => {
      calls.killed.push(s ?? 'SIGTERM');
      finish(143);
    },
    exit,
  };
  return { handle, calls, stdout: (c: string | Uint8Array) => out.forEach((l) => l(c)), stderr: (c: string | Uint8Array) => err.forEach((l) => l(c)), finish };
}

const slotFor = (req: SyncSpawnRequest) => new SharedArrayBuffer(32 + 2 * syncCapacity(req.maxBuffer));

describe('syncSpawn slot protocol', () => {
  it('completeSlot then awaitSlot round-trips status, stdout and stderr', () => {
    const slot = slotFor(request());
    completeSlot(slot, { status: 3, signal: null, stdout: new TextEncoder().encode('out'), stderr: new TextEncoder().encode('err') }, Atomics);
    const outcome = awaitSlot(slot, Atomics, request());
    expect([outcome.status, text(outcome.stdout), text(outcome.stderr), outcome.error]).toEqual([3, 'out', 'err', undefined]);
  });

  it('a signalled child has a null status and the kill signal', () => {
    const slot = slotFor(request());
    completeSlot(slot, { status: null, signal: 'SIGKILL', stdout: new Uint8Array(0), stderr: new Uint8Array(0), error: { code: 'ETIMEDOUT', message: 'x' } }, Atomics);
    const outcome = awaitSlot(slot, Atomics, request({ killSignal: 'SIGKILL' }));
    expect([outcome.status, outcome.signal, outcome.error?.code]).toEqual([null, 'SIGKILL', 'ETIMEDOUT']);
  });

  it('a host that never answers is reported as ETIMEDOUT after the grace period', () => {
    const waits: unknown[] = [];
    const atomics = { ...Atomics, wait: ((_a: Int32Array, _i: number, _v: number, timeout?: number) => (waits.push(timeout), 'timed-out' as const)) as typeof Atomics.wait };
    const outcome = awaitSlot(slotFor(request()), atomics, request({ timeout: 100 }));
    expect(outcome.error?.code).toBe('ETIMEDOUT');
    expect(waits[0]).toBeGreaterThan(100);
  });

  it('syncCapacity bounds an unbounded maxBuffer', () => {
    expect(syncCapacity(Infinity)).toBe(MAX_SYNC_CAPACITY);
    expect(syncCapacity(10)).toBe(10);
  });

  it('syncSpawnAvailable needs crossOriginIsolated === true', () => {
    expect(syncSpawnAvailable({ crossOriginIsolated: false })).toBe(false);
    expect(syncSpawnAvailable({})).toBe(false);
    expect(syncSpawnAvailable({ crossOriginIsolated: true })).toBe(true);
  });

  it('requestSyncSpawn posts the slot, then blocks for the host`s answer', () => {
    const support = { createBuffer: (n: number) => new SharedArrayBuffer(n), atomics: Atomics };
    const outcome = requestSyncSpawn(
      support,
      (slot, req) => completeSlot(slot, { status: 0, signal: null, stdout: new TextEncoder().encode(req.command), stderr: new Uint8Array(0) }, Atomics),
      request({ command: 'echo' }),
    );
    expect(text(outcome.stdout)).toBe('echo');
  });
});

describe('runSyncSpawn (wraps the async spawn)', () => {
  it('collects output, feeds input, closes stdin and completes the slot with the exit code', async () => {
    const child = fakeChild();
    const req = request({ input: new TextEncoder().encode('in') });
    const slot = slotFor(req);
    runSyncSpawn({ spawn: () => child.handle, atomics: Atomics }, req, slot);
    child.stdout('he');
    child.stdout(new TextEncoder().encode('llo'));
    child.stderr('warn');
    child.finish(2);
    await child.handle.exit;
    await Promise.resolve();
    const outcome = awaitSlot(slot, Atomics, req);
    expect([outcome.status, text(outcome.stdout), text(outcome.stderr)]).toEqual([2, 'hello', 'warn']);
    expect(child.calls.closed).toBe(true);
    expect(child.calls.written).toHaveLength(1);
  });

  it('kills a child that outruns its timeout and reports ETIMEDOUT', async () => {
    const child = fakeChild();
    const req = request({ timeout: 5 });
    const slot = slotFor(req);
    const timers: (() => void)[] = [];
    runSyncSpawn({ spawn: () => child.handle, atomics: Atomics, setTimer: (cb) => (timers.push(cb), 1), clearTimer: () => undefined }, req, slot);
    timers[0]!();
    await child.handle.exit;
    await Promise.resolve();
    const outcome = awaitSlot(slot, Atomics, req);
    expect([outcome.status, outcome.signal, outcome.error?.code, child.calls.killed]).toEqual([null, 'SIGTERM', 'ETIMEDOUT', ['SIGTERM']]);
  });

  it('output past maxBuffer kills the child with ENOBUFS and keeps the first bytes', async () => {
    const child = fakeChild();
    const req = request({ maxBuffer: 4 });
    const slot = slotFor(req);
    runSyncSpawn({ spawn: () => child.handle, atomics: Atomics }, req, slot);
    child.stdout('abcdefgh');
    await child.handle.exit;
    await Promise.resolve();
    const outcome = awaitSlot(slot, Atomics, req);
    expect([outcome.error?.code, text(outcome.stdout)]).toEqual(['ENOBUFS', 'abcd']);
  });

  it('a command the host cannot start completes the slot with ENOENT', () => {
    const req = request();
    const slot = slotFor(req);
    runSyncSpawn({ spawn: () => { throw Object.assign(new Error('nope'), { code: 'ENOENT' }); }, atomics: Atomics }, req, slot);
    expect(awaitSlot(slot, Atomics, req).error?.code).toBe('ENOENT');
  });
});
