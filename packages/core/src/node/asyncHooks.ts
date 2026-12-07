/**
 * `async_hooks` for one process: `AsyncLocalStorage` and `AsyncResource` over that process's
 * {@link AsyncContext}. The hooks Node's tracing tools install (`createHook`, async ids) have
 * nothing to observe here and stay inert.
 */
import { frameWith, frameWithout, type AsyncContext, type ContextFrame } from './asyncContext.js';

type AnyFunction = (...args: any[]) => any;

function requireFunction(value: unknown, name: string): void {
  if (typeof value !== 'function') throw Object.assign(new TypeError(`The "${name}" argument must be of type function.`), { code: 'ERR_INVALID_ARG_TYPE' });
}

export function createAsyncHooksModule(context: AsyncContext): Record<string, unknown> {
  context.engage(); // anything that can enter a frame is about to exist: bindings made from here on must guard against an ambient one

  class AsyncResource {
    private readonly frame: ContextFrame | undefined = context.current();
    constructor(readonly type: string) {
      if (typeof type !== 'string') throw Object.assign(new TypeError('The "type" argument must be of type string.'), { code: 'ERR_INVALID_ARG_TYPE' });
    }
    runInAsyncScope<R>(fn: (...args: any[]) => R, thisArg?: unknown, ...args: unknown[]): R {
      return context.run(this.frame, fn, thisArg, args);
    }
    bind<F extends AnyFunction>(fn: F, thisArg?: unknown): F {
      requireFunction(fn, 'fn');
      const resource = this;
      const bound = function (this: unknown, ...args: unknown[]) {
        return resource.runInAsyncScope(fn, thisArg === undefined ? this : thisArg, ...args);
      } as F;
      Object.defineProperties(bound, { length: { value: fn.length, configurable: true }, asyncResource: { value: this, configurable: true, writable: true } });
      return bound;
    }
    static bind<F extends AnyFunction>(fn: F, type?: string, thisArg?: unknown): F {
      requireFunction(fn, 'fn');
      return new AsyncResource(type || fn.name || 'bound-anonymous-fn').bind(fn, thisArg);
    }
    emitDestroy(): this {
      return this;
    }
    asyncId(): number {
      return 1;
    }
    triggerAsyncId(): number {
      return 0;
    }
  }

  class AsyncLocalStorage<T> {
    /** `disable()` makes every frame read as empty for this instance until the next `run`/`enterWith`. */
    private enabled = false;
    getStore(): T | undefined {
      return this.enabled ? (context.get(this) as T | undefined) : undefined;
    }
    run<R>(store: T, fn: (...args: any[]) => R, ...args: unknown[]): R {
      this.enabled = true;
      context.engage();
      return context.run(frameWith(context.current(), this, store), fn, undefined, args);
    }
    enterWith(store: T): void {
      this.enabled = true;
      context.enter(frameWith(context.current(), this, store));
    }
    exit<R>(fn: (...args: any[]) => R, ...args: unknown[]): R {
      return context.run(frameWithout(context.current(), this), fn, undefined, args);
    }
    disable(): void {
      this.enabled = false;
      context.enter(frameWithout(context.current(), this));
    }
    static bind<F extends AnyFunction>(fn: F): F {
      return AsyncResource.bind(fn);
    }
    static snapshot() {
      return context.snapshot();
    }
  }

  return {
    AsyncLocalStorage,
    AsyncResource,
    createHook: () => ({ enable() { return this; }, disable() { return this; } }),
    executionAsyncId: () => 1,
    triggerAsyncId: () => 0,
    executionAsyncResource: () => ({}),
  };
}
