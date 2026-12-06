/** esbuild-wasm's engine is watched: a Worker that dies rejects the calls in flight and the next call starts a fresh engine. */
import { describe, expect, it } from 'vitest';
import { isBundlerCrash } from '@seanhogg/builderforce-webcontainers-core';
import { superviseEngine, type WorkerScope } from '../src/esbuildSupervisor.js';

type ErrorListener = (event: { message?: string; preventDefault?(): void }) => void;

/** An engine like esbuild-wasm's: `initialize` constructs the scope's Worker synchronously; `stop` allows another `initialize`. */
function fakeEngine() {
  const workers: FakeWorker[] = [];
  class FakeWorker {
    listeners: ErrorListener[] = [];
    constructor() { workers.push(this); }
    addEventListener(_type: 'error', listener: ErrorListener) { this.listeners.push(listener); }
    crash(message: string) {
      let prevented = false;
      for (const listener of this.listeners) listener({ message, preventDefault: () => { prevented = true; } });
      return prevented;
    }
  }
  const scope: WorkerScope = { Worker: FakeWorker as unknown as WorkerScope['Worker'] };
  let running = false;
  let stops = 0;
  const engine = {
    async initialize() {
      if (running) throw new Error('Cannot call "initialize" more than once');
      running = true;
      new (scope.Worker as unknown as new () => FakeWorker)();
    },
    stop() { running = false; stops++; },
  };
  return { engine, scope, workers, FakeWorker, stops: () => stops };
}

const options = { wasmURL: '/esbuild.wasm', worker: true } as const;

describe('esbuild-wasm supervision', () => {
  it('regression: a call in flight when the engine\'s Worker dies rejects with the real error instead of never settling', async () => {
    const { engine, scope, workers } = fakeEngine();
    const supervisor = superviseEngine(engine, options, scope);
    const never = supervisor.guard(() => new Promise<string>(() => undefined));
    const first = never();
    const second = never();
    await supervisor.ready();
    const prevented = workers[0]!.crash('Uncaught RangeError: Maximum call stack size exceeded');
    const error = await first.catch((reason: unknown) => reason);
    expect(isBundlerCrash(error)).toBe(true);
    expect((error as Error).message).toBe('esbuild-wasm crashed: RangeError: Maximum call stack size exceeded');
    expect(isBundlerCrash(await second.catch((reason: unknown) => reason))).toBe(true);
    expect(prevented).toBe(true);
  });

  it('regression: the call after a crash runs on a fresh engine', async () => {
    const { engine, scope, workers, stops } = fakeEngine();
    const supervisor = superviseEngine(engine, options, scope);
    const hang = supervisor.guard(() => new Promise<string>(() => undefined))();
    await supervisor.ready();
    workers[0]!.crash('Uncaught RangeError: Maximum call stack size exceeded');
    await hang.catch(() => undefined);
    expect(await supervisor.guard(async (value: string) => value.toUpperCase())('ok')).toBe('OK');
    expect(workers).toHaveLength(2);
    expect(stops()).toBe(1);
  });

  it('starts one engine for many calls and puts the scope\'s Worker back', async () => {
    const { engine, scope, workers, FakeWorker } = fakeEngine();
    const supervisor = superviseEngine(engine, options, scope);
    const double = supervisor.guard(async (value: number) => value * 2);
    expect(await Promise.all([double(1), double(2)])).toEqual([2, 4]);
    expect(workers).toHaveLength(1);
    expect(scope.Worker).toBe(FakeWorker);
  });

  it('a start that fails is retried by the next call', async () => {
    const { engine, scope } = fakeEngine();
    let attempts = 0;
    const flaky = { ...engine, initialize: async () => { if (++attempts === 1) throw new Error('Failed to download'); } };
    const supervisor = superviseEngine(flaky, options, scope);
    await expect(supervisor.ready()).rejects.toThrow('Failed to download');
    await expect(supervisor.guard(async () => 'ran')()).resolves.toBe('ran');
  });

  it('a failure of the call itself passes through unchanged', async () => {
    const { engine, scope } = fakeEngine();
    const supervisor = superviseEngine(engine, options, scope);
    const error = await supervisor.guard(async () => { throw new Error('Build failed with 1 error'); })().catch((reason: unknown) => reason);
    expect(isBundlerCrash(error)).toBe(false);
    expect((error as Error).message).toBe('Build failed with 1 error');
  });
});
