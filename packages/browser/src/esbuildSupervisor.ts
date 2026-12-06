/**
 * esbuild-wasm, watched. Its engine is a Go program in a Worker; when that program runs out of native stack (a module nested
 * thousands of levels deep) the exception is an uncaught error INSIDE the Worker, and esbuild's own JavaScript never hears of
 * it: every build and transform in flight would wait forever. This watches the Worker esbuild spawned: on its error, every
 * call in flight rejects with a {@link BundlerCrashError} carrying the real message, the dead engine is stopped, and the next
 * call starts a fresh one.
 */
import { BundlerCrashError } from '@seanhogg/builderforce-webcontainers-core';

export interface SupervisedEngineOptions {
  wasmURL: string;
  worker: true;
}

/** The part of esbuild-wasm the watch drives. */
export interface SupervisableEngine {
  initialize(options: SupervisedEngineOptions): Promise<void>;
  /** Terminates the engine's Worker and lets `initialize` run again. */
  stop(): void | Promise<void>;
}

/** The Worker a crash is heard on: `addEventListener('error')` only. */
interface CrashSource {
  addEventListener(type: 'error', listener: (event: { message?: string; preventDefault?(): void }) => void): void;
}

/** Where `initialize` finds the `Worker` constructor (the page's global scope). */
export interface WorkerScope {
  Worker?: new (...args: never[]) => unknown;
}

export interface EngineSupervisor {
  /** Start the engine now (a caller that wants its start-up failure before the first call). */
  ready(): Promise<void>;
  /** `run`, started on a live engine and rejected with a {@link BundlerCrashError} if the engine dies before it settles. */
  guard<A extends unknown[], R>(run: (...args: A) => Promise<R>): (...args: A) => Promise<R>;
}

/**
 * `engine.initialize(options)`, and the Worker it constructed. esbuild offers no handle on its Worker, so the scope's `Worker`
 * is wrapped for the synchronous part of `initialize` alone (where esbuild constructs it) and restored before this returns.
 */
function initializeCapturing(engine: SupervisableEngine, options: SupervisedEngineOptions, scope: WorkerScope): { started: Promise<void>; worker: CrashSource | undefined } {
  const Native = scope.Worker as (new (...args: unknown[]) => object) | undefined;
  let worker: CrashSource | undefined;
  if (Native) {
    scope.Worker = class extends Native {
      constructor(...args: unknown[]) {
        super(...args);
        worker = this as unknown as CrashSource;
      }
    } as WorkerScope['Worker'];
  }
  try {
    return { started: engine.initialize(options), worker };
  } finally {
    if (Native) scope.Worker = Native as WorkerScope['Worker'];
  }
}

export function superviseEngine(engine: SupervisableEngine, options: SupervisedEngineOptions, scope: WorkerScope = globalThis as WorkerScope): EngineSupervisor {
  /** The running engine: `crashed` rejects when its Worker fails. Cleared on a crash (and on a failed start), so the next call starts another. */
  let service: Promise<{ crashed: Promise<never> }> | undefined;
  const start = (): Promise<{ crashed: Promise<never> }> => {
    if (service) return service;
    const mine: Promise<{ crashed: Promise<never> }> = (async () => {
      const { started, worker } = initializeCapturing(engine, options, scope);
      let fail!: (error: Error) => void;
      const crashed = new Promise<never>((_, reject) => { fail = reject; });
      crashed.catch(() => undefined); // heard by the calls in flight; with none, the crash is only the restart below
      worker?.addEventListener('error', (event) => {
        event.preventDefault?.(); // reported through the rejection, not as the page's uncaught error
        if (service === mine) service = undefined;
        void Promise.resolve().then(() => engine.stop()).catch(() => undefined); // error-logging: the engine is already dead; the crash itself is what the callers are told
        fail(new BundlerCrashError(`esbuild-wasm crashed: ${(event.message ?? '').replace(/^Uncaught /, '') || 'its Worker failed'}`));
      });
      await started;
      return { crashed };
    })();
    service = mine;
    mine.catch(() => { if (service === mine) service = undefined; }); // a failed start (the wasm did not download) is retried by the next call
    return mine;
  };
  return {
    ready: async () => { await start(); },
    guard: (run) => async (...args) => {
      const { crashed } = await start();
      return Promise.race([run(...args), crashed]);
    },
  };
}
