/**
 * `process.exit()` unwinds user code by throwing {@link ProcessExit}. Callbacks a
 * builtin queues into user code go through {@link queueCallback}, so an exit inside
 * one ends there instead of escaping to whatever host runs the microtask.
 */

/** Thrown by `process.exit()` to unwind user code; the runtime catches it. */
export class ProcessExit {
  constructor(readonly code: number) {}
}

/**
 * What a callback returned, when the host will not wait for it (an event listener, a timer). An async
 * callback that calls `process.exit()` (Vite's SIGTERM handler: `await server.close(); process.exit()`)
 * rejects its promise with {@link ProcessExit}; nobody awaits that promise, so it would reach the HOST
 * as an unhandled rejection — a process ending is not an error. Every other rejection is passed on
 * unchanged (rethrown into the same unhandled-rejection path it already took, never swallowed).
 */
export function settleExit(result: unknown): void {
  if (!(result instanceof Promise)) return;
  result.catch((error: unknown) => {
    if (!(error instanceof ProcessExit)) throw error;
  });
}

/**
 * `queueMicrotask` for a builtin's callback into user code (a stream tick, an fs callback). This is
 * deliberately the realm's CURRENT `queueMicrotask`, not the host's: in a guest it is the loop's, so
 * the callback runs in the async-context frame it was queued from. Host plumbing uses `hostQueueMicrotask`.
 */
export function queueCallback(fn: () => void): void {
  globalThis.queueMicrotask(() => {
    try {
      settleExit(fn());
    } catch (error) {
      if (!(error instanceof ProcessExit)) throw error;
    }
  });
}
