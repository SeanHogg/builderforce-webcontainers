/**
 * Async context for ONE node process (one `startNode`): the frame `AsyncLocalStorage` and
 * `AsyncResource` read, and how it travels to the callbacks the process schedules.
 *
 * A frame is an IMMUTABLE map (ALS instance → store). `undefined` is the empty frame, so a
 * process that never touches async context never allocates one, and `bind` wraps nothing
 * until `async_hooks` is loaded. Changing a store builds a new frame; frames captured earlier
 * never see it.
 *
 * The manager holds one mutable cell, `ambient`: the frame of the code running right now.
 * {@link AsyncContext.run} swaps it for the duration of a synchronous call and restores it,
 * so a frame is only ever live inside the call that entered it. Whatever schedules work
 * (timers, nextTick, queueMicrotask, a promise reaction) captures `current()` when the work
 * is REGISTERED and re-enters that frame when it RUNS, which is what makes a callback that
 * fires after `als.run()` returned still see its store.
 *
 * Nothing here is global: each process owns its manager, and its {@link AsyncContext.Promise}
 * is a subclass of the native one, so processes sharing a realm never see each other's frames.
 */
import { createContextPromise } from './contextPromise.js';

/** ALS instance → store. Never mutated after creation. */
export type ContextFrame = ReadonlyMap<object, unknown>;

/** The frame with `key` set to `store` (the same frame when nothing changes). */
export function frameWith(frame: ContextFrame | undefined, key: object, store: unknown): ContextFrame {
  if (frame?.has(key) && frame.get(key) === store) return frame;
  const next = new Map(frame);
  next.set(key, store);
  return next;
}

/** The frame without `key`; the empty frame is `undefined`, so the cheap path stays reachable. */
export function frameWithout(frame: ContextFrame | undefined, key: object): ContextFrame | undefined {
  if (!frame?.has(key)) return frame;
  if (frame.size === 1) return undefined;
  const next = new Map(frame);
  next.delete(key);
  return next;
}

export class AsyncContext {
  private ambient: ContextFrame | undefined;
  /** Set once anything could hold a frame (`async_hooks` loaded, a store entered). Until then bindings are free. */
  private engaged = false;
  /** This process's `Promise`: a subclass of the native one whose explicit reactions run in the frame they were registered in. */
  readonly Promise: PromiseConstructor = createContextPromise(this);

  /** The frame of the running code (`undefined`: none). */
  current(): ContextFrame | undefined {
    return this.ambient;
  }

  get(key: object): unknown {
    return this.ambient?.get(key);
  }

  /** From now on a callback registered in the empty frame must still be run in it, because an ambient frame may be live when it fires. */
  engage(): void {
    this.engaged = true;
  }

  /** Call `fn` in `frame`, then put the previous frame back (also when `fn` throws). */
  run<R>(frame: ContextFrame | undefined, fn: (...args: any[]) => R, thisArg?: unknown, args: readonly unknown[] = []): R {
    // Always restore, even into the frame we are already in: `fn` may `enterWith`, and that must end with this call.
    const previous = this.ambient;
    this.ambient = frame;
    try {
      return fn.apply(thisArg, args as unknown[]);
    } finally {
      this.ambient = previous;
    }
  }

  /** Make `frame` the running code's own until the enclosing {@link run} returns (`enterWith`, `disable`). */
  enter(frame: ContextFrame | undefined): void {
    this.engage();
    this.ambient = frame;
  }

  /**
   * `fn` that runs in the frame current NOW, whenever it is called. `this` is the call's, unless
   * `thisArg` is given. Nothing is wrapped while no context is in use, so an untouched process
   * pays nothing for it.
   */
  bind<F extends (...args: any[]) => any>(fn: F, thisArg?: unknown): F {
    const frame = this.ambient;
    if (frame === undefined && !this.engaged) return fn;
    const context = this;
    return function (this: unknown, ...args: unknown[]) {
      return context.run(frame, fn, thisArg === undefined ? this : thisArg, args);
    } as F;
  }

  /** `AsyncLocalStorage.snapshot()`: a runner that calls a function in the frame current now. */
  snapshot(): <R>(fn: (...args: any[]) => R, ...args: unknown[]) => R {
    const frame = this.ambient;
    return (fn, ...args) => this.run(frame, fn, undefined, args);
  }
}
