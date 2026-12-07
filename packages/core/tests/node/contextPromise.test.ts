/**
 * `createContextPromise` subclasses the host's native `Promise`, captured once at module load.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { AsyncContext } from '../../src/node/asyncContext.js';
import { createContextPromise } from '../../src/node/contextPromise.js';

const NativePromise = Promise;

afterEach(() => {
  globalThis.Promise = NativePromise;
});

describe('createContextPromise', () => {
  it('regression: replacing globalThis.Promise later does not change what a new runtime extends', () => {
    class Foreign<T> extends NativePromise<T> {}
    globalThis.Promise = Foreign as unknown as PromiseConstructor;
    const P = createContextPromise(new AsyncContext());
    expect(Object.getPrototypeOf(P)).toBe(NativePromise);
    expect(Object.getPrototypeOf(P)).not.toBe(Foreign);
  });

  it('regression: two runtimes subclass the same native Promise, not each other', () => {
    const first = createContextPromise(new AsyncContext());
    globalThis.Promise = first;
    const second = createContextPromise(new AsyncContext());
    expect(Object.getPrototypeOf(second)).toBe(NativePromise);
    expect(Object.getPrototypeOf(second)).not.toBe(first);
  });

  it('a context promise still resolves and is an instance of the native Promise', async () => {
    const P = createContextPromise(new AsyncContext());
    await expect(P.resolve(3).then((n) => n + 1)).resolves.toBe(4);
    expect(P.resolve(1) instanceof NativePromise).toBe(true);
  });
});
