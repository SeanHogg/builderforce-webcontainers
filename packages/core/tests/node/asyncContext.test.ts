/**
 * Async context for one process, over the real EventLoop, the real `async_hooks` builtin and the
 * per-process Promise (no mocks): a callback scheduled inside `als.run()` still sees its store
 * after `run` returned, two stores in flight never mix, and nothing leaks out of a frame.
 */
import { describe, expect, it } from 'vitest';
import { AsyncContext, frameWith, frameWithout } from '../../src/node/asyncContext.js';
import { createAsyncHooksModule } from '../../src/node/asyncHooks.js';
import { EventLoop } from '../../src/node/loop.js';

type Store = { getStore(): unknown; run<R>(store: unknown, fn: (...args: any[]) => R, ...args: unknown[]): R; enterWith(store: unknown): void; exit<R>(fn: () => R): R; disable(): void };
type Hooks = {
  AsyncLocalStorage: { new (): Store; bind<F extends (...args: any[]) => any>(fn: F): F; snapshot(): <R>(fn: (...args: any[]) => R, ...args: unknown[]) => R };
  AsyncResource: { new (type: string): { runInAsyncScope<R>(fn: (...args: any[]) => R, thisArg?: unknown, ...args: unknown[]): R; bind<F extends (...args: any[]) => any>(fn: F, thisArg?: unknown): F }; bind<F extends (...args: any[]) => any>(fn: F, type?: string, thisArg?: unknown): F };
};

/** One process's worth of the pieces: manager, loop, async_hooks module, Promise. */
function rig() {
  const context = new AsyncContext();
  const errors: unknown[] = [];
  const loop = new EventLoop({ context, onIdle() {}, onError: (error) => errors.push(error) });
  const hooks = createAsyncHooksModule(context) as unknown as Hooks;
  return { context, loop, errors, ...hooks, P: context.Promise, als: () => new hooks.AsyncLocalStorage() };
}

const tick = (ms = 25) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('frames', () => {
  it('are immutable: a change builds a new frame and the old one is untouched', () => {
    const key = {};
    const a = frameWith(undefined, key, 1);
    const b = frameWith(a, key, 2);
    expect(a.get(key)).toBe(1);
    expect(b.get(key)).toBe(2);
    expect(frameWith(a, key, 1)).toBe(a);
  });

  it('the empty frame is undefined, so removing the last key returns to the cheap path', () => {
    const key = {};
    expect(frameWithout(frameWith(undefined, key, 1), key)).toBeUndefined();
    expect(frameWithout(undefined, key)).toBeUndefined();
    const other = {};
    const both = frameWith(frameWith(undefined, key, 1), other, 2);
    expect(frameWithout(both, key)?.get(other)).toBe(2);
    expect(both.get(key)).toBe(1);
  });
});

describe('the empty context', () => {
  it('has no store and allocates no frame', () => {
    const { als, context } = rig();
    expect(als().getStore()).toBeUndefined();
    expect(context.current()).toBeUndefined();
  });

  it('regression: a process that never loaded async_hooks binds nothing (bind returns the function itself)', () => {
    const context = new AsyncContext();
    const fn = () => 1;
    expect(context.bind(fn)).toBe(fn);
    expect(context.Promise.resolve(1)).toBeInstanceOf(Promise);
  });

  it('regression: once async_hooks is loaded a callback bound in the empty frame still runs in it, even when an ambient frame is live', () => {
    const { als, context } = rig();
    const store = als();
    const seen: unknown[] = [];
    const bound = context.bind(() => seen.push(store.getStore()));
    store.run('ambient', () => bound());
    expect(seen).toEqual([undefined]);
  });
});

describe('callbacks the process schedules run in the frame they were scheduled in', () => {
  it('regression: setTimeout, setInterval, setImmediate, nextTick and queueMicrotask fire after run() returned and still see the store', async () => {
    const { als, loop, errors } = rig();
    const store = als();
    const seen: string[] = [];
    let interval: unknown;
    store.run('a', () => {
      loop.setTimeout(() => seen.push(`timeout:${store.getStore()}`), 2);
      loop.setImmediate(() => seen.push(`immediate:${store.getStore()}`));
      loop.nextTick(() => seen.push(`tick:${store.getStore()}`));
      loop.queueMicrotask(() => seen.push(`microtask:${store.getStore()}`));
      let fires = 0;
      interval = loop.setInterval(() => {
        seen.push(`interval:${store.getStore()}`);
        if (++fires === 2) loop.clearInterval(interval);
      }, 2);
    });
    expect(store.getStore()).toBeUndefined();
    await tick();
    expect(seen.sort()).toEqual(['immediate:a', 'interval:a', 'interval:a', 'microtask:a', 'tick:a', 'timeout:a']);
    expect(errors).toEqual([]);
    loop.stop();
  });

  it('regression: nextTick passes its arguments and a timer callback keeps `this` (the Timeout) and its arguments', async () => {
    const { loop, errors } = rig();
    const seen: unknown[] = [];
    loop.nextTick((a: number, b: number) => seen.push(a + b), 1, 2);
    const timer = loop.setTimeout(function (this: unknown, x: string) { seen.push(this === timer, x); }, 1, 'arg');
    await tick();
    expect(seen).toEqual([3, true, 'arg']);
    expect(errors).toEqual([]);
    loop.stop();
  });

  it('regression: two overlapping runs of ONE store never see each other', async () => {
    const { als, loop } = rig();
    const store = als();
    const seen: string[] = [];
    store.run('slow', () => loop.setTimeout(() => seen.push(`slow:${store.getStore()}`), 15));
    store.run('fast', () => loop.setTimeout(() => seen.push(`fast:${store.getStore()}`), 2));
    await tick(40);
    expect(seen).toEqual(['fast:fast', 'slow:slow']);
    loop.stop();
  });

  it('regression: several AsyncLocalStorage instances keep independent stores that travel together', async () => {
    const { als, loop } = rig();
    const [first, second] = [als(), als()];
    const seen: unknown[][] = [];
    first.run(1, () => {
      loop.setTimeout(() => seen.push(['first-only', first.getStore(), second.getStore()]), 2);
      second.run(2, () => loop.setTimeout(() => seen.push(['both', first.getStore(), second.getStore()]), 5));
    });
    await tick(40);
    expect(seen).toEqual([['first-only', 1, undefined], ['both', 1, 2]]);
    loop.stop();
  });

  it('regression: an exception from a scheduled callback is reported and the frame is restored', async () => {
    const { als, loop, errors, context } = rig();
    const store = als();
    store.run('a', () => loop.setTimeout(() => { throw new Error('boom'); }, 1));
    await tick();
    expect(errors).toHaveLength(1);
    expect(context.current()).toBeUndefined();
    loop.stop();
  });

  it('a loop built without a context calls back as before', async () => {
    const seen: unknown[] = [];
    const loop = new EventLoop({ onIdle() {}, onError: (error) => seen.push(error) });
    loop.nextTick((x: number) => seen.push(x), 7);
    loop.setTimeout(() => seen.push('timeout'), 1);
    await tick();
    expect(seen).toEqual([7, 'timeout']);
    loop.stop();
  });

  it('regression: with the loop\'s queueMicrotask installed as the ambient global (installGlobals), nextTick and queueMicrotask still fire instead of recursing', async () => {
    const { loop, errors } = rig();
    const host = globalThis.queueMicrotask;
    const seen: string[] = [];
    // What installGlobals does in a dedicated worker; restored in `finally` so no other test sees it.
    globalThis.queueMicrotask = loop.queueMicrotask;
    try {
      loop.nextTick(() => seen.push('tick'));
      loop.queueMicrotask(() => seen.push('microtask'));
      await tick();
    } finally {
      globalThis.queueMicrotask = host;
    }
    expect(seen).toEqual(['tick', 'microtask']);
    expect(errors).toEqual([]);
    loop.stop();
  });

  it('queueMicrotask refuses a non-function the way Node does', () => {
    const { loop } = rig();
    expect(() => loop.queueMicrotask(undefined as never)).toThrow(/must be of type function/);
    loop.stop();
  });
});

describe('run, enterWith, exit, disable', () => {
  it('nested runs restore the outer store, and exit hides it for the call', () => {
    const { als } = rig();
    const store = als();
    const seen: unknown[] = [];
    store.run('outer', () => {
      store.run('inner', () => seen.push(store.getStore()));
      seen.push(store.getStore());
      store.exit(() => seen.push(store.getStore()));
      seen.push(store.getStore());
    });
    expect(seen).toEqual(['inner', 'outer', undefined, 'outer']);
    expect(store.getStore()).toBeUndefined();
  });

  it('run passes its arguments through and returns the result (and restores on a throw)', () => {
    const { als, context } = rig();
    const store = als();
    expect(store.run('a', (x: number, y: number) => x * y, 6, 7)).toBe(42);
    expect(() => store.run('a', () => { throw new Error('x'); })).toThrow('x');
    expect(context.current()).toBeUndefined();
  });

  it('enterWith lasts for the running code and what it schedules, and ends with the enclosing frame boundary', async () => {
    const { als, loop, context } = rig();
    const store = als();
    const seen: unknown[] = [];
    context.run(undefined, () => {
      store.enterWith('entered');
      seen.push(store.getStore());
      loop.setTimeout(() => seen.push(`later:${store.getStore()}`), 1);
    });
    expect(store.getStore()).toBeUndefined();
    await tick();
    expect(seen).toEqual(['entered', 'later:entered']);
    loop.stop();
  });

  it('regression: enterWith inside a callback does not bleed into the next callback', async () => {
    const { als, loop } = rig();
    const store = als();
    const seen: unknown[] = [];
    loop.setTimeout(() => store.enterWith('leak?'), 1);
    loop.setTimeout(() => seen.push(store.getStore()), 8);
    await tick(40);
    expect(seen).toEqual([undefined]);
    loop.stop();
  });

  it('regression: a bound callback that enterWith()s a new store sees it, and the entry ends with the call even when the frame is the one already running', () => {
    const { als, AsyncLocalStorage, context } = rig();
    const s = als();
    const bound = AsyncLocalStorage.bind(() => {
      s.enterWith('Y');
      return s.getStore();
    });
    expect(bound()).toBe('Y');
    expect(s.getStore()).toBeUndefined();
    expect(context.current()).toBeUndefined();
    // Same-frame case: bound while 'X' is live, called while 'X' is live.
    s.run('X', () => {
      const same = AsyncLocalStorage.bind(() => {
        s.enterWith('Y');
        return s.getStore();
      });
      expect(same()).toBe('Y');
      expect(s.getStore()).toBe('X');
    });
    expect(s.getStore()).toBeUndefined();
  });

  it('regression: disable() empties the store for callbacks already scheduled; a later run re-enables', async () => {
    const { als, loop } = rig();
    const store = als();
    const seen: unknown[] = [];
    store.run('a', () => loop.setTimeout(() => seen.push(store.getStore()), 2));
    store.disable();
    await tick();
    expect(seen).toEqual([undefined]);
    store.run('b', () => seen.push(store.getStore()));
    expect(seen).toEqual([undefined, 'b']);
    loop.stop();
  });

  it('regression: disabling one store leaves the others alone', () => {
    const { als } = rig();
    const [first, second] = [als(), als()];
    first.run(1, () => second.run(2, () => {
      first.disable();
      expect([first.getStore(), second.getStore()]).toEqual([undefined, 2]);
    }));
  });
});

describe('no ambient bleed', () => {
  it('regression: work scheduled outside any run sees nothing, even after other code used a store', async () => {
    const { als, loop, context } = rig();
    const store = als();
    store.run('used', () => undefined);
    const seen: unknown[] = [];
    loop.setTimeout(() => seen.push(store.getStore()), 1);
    loop.nextTick(() => seen.push(store.getStore()));
    Promise.resolve().then(context.bind(() => seen.push(store.getStore())));
    await tick();
    expect(seen).toEqual([undefined, undefined, undefined]);
    expect(context.current()).toBeUndefined();
    loop.stop();
  });

  it('regression: a store is not visible to a callback registered after run() returned', async () => {
    const { als, loop } = rig();
    const store = als();
    store.run('a', () => undefined);
    const seen: unknown[] = [];
    loop.setTimeout(() => seen.push(store.getStore()), 1);
    await tick();
    expect(seen).toEqual([undefined]);
    loop.stop();
  });

  it('regression: two processes sharing a realm keep separate frames', async () => {
    const one = rig();
    const two = rig();
    const [a, b] = [one.als(), two.als()];
    const seen: unknown[] = [];
    a.run('one', () => {
      two.loop.setTimeout(() => seen.push(['two-loop', a.getStore(), b.getStore()]), 1);
      two.P.resolve().then(() => seen.push(['two-promise', a.getStore(), b.getStore()]));
    });
    await tick();
    expect(seen).toContainEqual(['two-loop', undefined, undefined]);
    expect(seen).toContainEqual(['two-promise', undefined, undefined]);
    one.loop.stop();
    two.loop.stop();
  });
});

describe('the per-process Promise', () => {
  it('regression: then, catch and finally reactions registered inside run() see its store after run() returned', async () => {
    const { als, P } = rig();
    const store = als();
    const seen: string[] = [];
    let done!: Promise<unknown>;
    store.run('a', () => {
      done = Promise.all([
        P.resolve().then(() => seen.push(`then:${store.getStore()}`)),
        P.reject(new Error('x')).catch(() => seen.push(`catch:${store.getStore()}`)),
        P.resolve().finally(() => seen.push(`finally:${store.getStore()}`)),
      ]);
    });
    await done;
    expect(seen.sort()).toEqual(['catch:a', 'finally:a', 'then:a']);
  });

  it('regression: reactions on ONE promise registered under different stores each see their own', async () => {
    const { als, P } = rig();
    const store = als();
    const seen: string[] = [];
    let release!: () => void;
    const gate = new P<void>((resolve) => (release = resolve));
    const reactions: Promise<unknown>[] = [];
    store.run('a', () => reactions.push(gate.then(() => seen.push(`a:${store.getStore()}`))));
    store.run('b', () => reactions.push(gate.then(() => seen.push(`b:${store.getStore()}`))));
    release();
    await Promise.all(reactions);
    expect(seen).toEqual(['a:a', 'b:b']);
  });

  it('regression: a chain keeps each link in the frame of the code that wrote it', async () => {
    const { als, P } = rig();
    const store = als();
    const seen: unknown[] = [];
    const chain = store.run('start', () => P.resolve().then(() => seen.push(store.getStore())));
    const end = store.run('end', () => chain.then(() => seen.push(store.getStore())));
    await end;
    expect(seen).toEqual(['start', 'end']);
  });

  it('with no context in use it behaves as a plain promise', async () => {
    const context = new AsyncContext();
    const seen: unknown[] = [];
    await context.Promise.resolve(3).then((v: number) => seen.push(v));
    expect(seen).toEqual([3]);
  });

  it('is a subclass: the native Promise and its prototype are untouched, and native promises still pass instanceof', async () => {
    const nativeThen = Promise.prototype.then;
    const { P } = rig();
    expect(P).not.toBe(Promise);
    expect(Promise.prototype.then).toBe(nativeThen);
    expect(Object.getPrototypeOf(P.prototype)).toBe(Promise.prototype);
    expect(P.resolve(1) instanceof P).toBe(true);
    expect((async () => 1)() instanceof P).toBe(true);
    expect(Promise.resolve(1) instanceof P).toBe(true);
    const Base = P as unknown as PromiseConstructor;
    class Sub<T> extends Base<T> {}
    expect(Promise.resolve(1) instanceof Sub).toBe(false);
    expect(new Sub<void>(() => undefined) instanceof Sub).toBe(true);
    expect(await P.all([1, P.resolve(2)])).toEqual([1, 2]);
  });

  it('regression: a generator runner awaiting through it resumes each continuation in the frame of its own await', async () => {
    const { als, P, loop } = rig();
    const store = als();
    const sleep = (ms: number) => new P<void>((resolve) => loop.setTimeout(resolve, ms));
    // What lowered `async` code looks like: a generator driven by `P.resolve(value).then(next)`.
    const drive = <T>(make: () => Generator<Promise<unknown>, T, unknown>): Promise<T> =>
      new P<T>((resolve, reject) => {
        const gen = make();
        const step = (method: 'next' | 'throw', value?: unknown): void => {
          let result: IteratorResult<Promise<unknown>, T>;
          try {
            result = gen[method](value);
          } catch (error) {
            reject(error);
            return;
          }
          if (result.done) resolve(result.value);
          else P.resolve(result.value).then((v: unknown) => step('next', v), (e: unknown) => step('throw', e));
        };
        step('next');
      });
    const body = (name: string, first: number, second: number) =>
      function* (): Generator<Promise<unknown>, string[], unknown> {
        const seen = [`${name}:start:${store.getStore()}`];
        yield sleep(first);
        seen.push(`${name}:mid:${store.getStore()}`);
        yield sleep(second);
        seen.push(`${name}:end:${store.getStore()}`);
        return seen;
      };
    const a = store.run('A', () => drive(body('a', 12, 2)));
    const b = store.run('B', () => drive(body('b', 2, 12)));
    expect(await a).toEqual(['a:start:A', 'a:mid:A', 'a:end:A']);
    expect(await b).toEqual(['b:start:B', 'b:mid:B', 'b:end:B']);
    loop.stop();
  });
});

describe('AsyncResource, bind and snapshot', () => {
  it('regression: a resource captures the frame it was CONSTRUCTED in, not the one it is run from', () => {
    const { als, AsyncResource } = rig();
    const store = als();
    const resource = store.run('made', () => new AsyncResource('thing'));
    store.run('elsewhere', () => {
      expect(resource.runInAsyncScope(() => store.getStore())).toBe('made');
      expect(store.getStore()).toBe('elsewhere');
    });
  });

  it('runInAsyncScope forwards `this` and arguments', () => {
    const { AsyncResource } = rig();
    const resource = new AsyncResource('thing');
    expect(resource.runInAsyncScope(function (this: { n: number }, k: number) { return this.n + k; }, { n: 1 }, 2)).toBe(3);
  });

  it('bind keeps the function length, the call-time `this` unless one is given, and exposes its resource', () => {
    const { AsyncResource } = rig();
    const resource = new AsyncResource('thing');
    const bound = resource.bind(function (this: { n: number }, a: number, b: number) { return this.n + a + b; });
    expect(bound.length).toBe(2);
    expect(bound.call({ n: 10 }, 1, 2)).toBe(13);
    expect((bound as unknown as { asyncResource: unknown }).asyncResource).toBe(resource);
    expect(resource.bind(function (this: { n: number }) { return this.n; }, { n: 5 }).call({ n: 99 })).toBe(5);
  });

  it('AsyncResource.bind and AsyncLocalStorage.bind capture the frame at bind time and leave the original function alone', () => {
    const { als, AsyncResource, AsyncLocalStorage } = rig();
    const store = als();
    const original = () => store.getStore();
    const viaResource = store.run('r', () => AsyncResource.bind(original));
    const viaStatic = store.run('s', () => AsyncLocalStorage.bind(original));
    expect(viaResource()).toBe('r');
    expect(viaStatic()).toBe('s');
    expect(original()).toBeUndefined();
    expect(Object.keys(original)).toEqual([]);
  });

  it('snapshot() runs any function in the frame it was taken in', () => {
    const { als, AsyncLocalStorage } = rig();
    const store = als();
    const run = store.run('snap', () => AsyncLocalStorage.snapshot());
    expect(run((x: number) => `${store.getStore()}:${x}`, 1)).toBe('snap:1');
    expect(store.getStore()).toBeUndefined();
  });

  it('rejects a non-function and a non-string type', () => {
    const { AsyncResource } = rig();
    expect(() => AsyncResource.bind(undefined as never)).toThrow(/must be of type function/);
    expect(() => new AsyncResource(1 as never)).toThrow(/must be of type string/);
  });
});
