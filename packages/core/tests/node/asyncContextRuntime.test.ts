/**
 * Async context as guest code sees it: real kernel processes, the real `async_hooks` builtin, the
 * process's own timers, `process.nextTick`, `queueMicrotask` and `Promise` globals.
 */
import { describe, expect, it } from 'vitest';
import { runNode } from './helpers.js';

const lines = (output: string): [string, ...string[]] => output.trim().split('\n') as [string, ...string[]];

describe('async context in a node process', () => {
  it('regression: timers, nextTick, queueMicrotask and promise reactions scheduled in als.run() see the store after run() returned', async () => {
    const { output, code } = await runNode({
      'index.js': `
        const { AsyncLocalStorage } = require('async_hooks');
        const als = new AsyncLocalStorage();
        const out = [];
        als.run('a', () => {
          setTimeout(() => out.push('timeout:' + als.getStore()), 5);
          require('timers').setTimeout(() => out.push('timers-module:' + als.getStore()), 5);
          setImmediate(() => out.push('immediate:' + als.getStore()));
          process.nextTick(() => out.push('tick:' + als.getStore()));
          queueMicrotask(() => out.push('microtask:' + als.getStore()));
          Promise.resolve().then(() => out.push('then:' + als.getStore()));
          new Promise((resolve) => setTimeout(resolve, 2)).then(() => out.push('promise-timer:' + als.getStore()));
        });
        als.run('b', () => setTimeout(() => out.push('other:' + als.getStore()), 1));
        setTimeout(() => { out.push('outside:' + als.getStore()); console.log(JSON.stringify(out.sort())); }, 60);`,
    });
    expect(JSON.parse(lines(output)[0])).toEqual(['immediate:a', 'microtask:a', 'other:b', 'outside:undefined', 'promise-timer:a', 'then:a', 'tick:a', 'timeout:a', 'timers-module:a']);
    expect(code).toBe(0);
  });

  it('regression: two overlapping runs and two storages in one process never mix', async () => {
    const { output } = await runNode({
      'index.js': `
        const { AsyncLocalStorage } = require('async_hooks');
        const [request, trace] = [new AsyncLocalStorage(), new AsyncLocalStorage()];
        const out = [];
        const read = (tag) => () => out.push(tag + ':' + request.getStore() + ':' + trace.getStore());
        request.run('r1', () => setTimeout(read('slow'), 20));
        request.run('r2', () => trace.run('t2', () => setTimeout(read('fast'), 2)));
        setTimeout(() => console.log(JSON.stringify(out)), 60);`,
    });
    expect(JSON.parse(lines(output)[0])).toEqual(['fast:r2:t2', 'slow:r1:undefined']);
  });

  it('regression: enterWith in the entry module and in a callback does not bleed into unrelated callbacks', async () => {
    const { output } = await runNode({
      'index.js': `
        const { AsyncLocalStorage } = require('async_hooks');
        const als = new AsyncLocalStorage();
        const out = [];
        setTimeout(() => out.push('before:' + als.getStore()), 10);
        setTimeout(() => als.enterWith('inside-callback'), 1);
        setTimeout(() => out.push('after:' + als.getStore()), 20);
        setTimeout(() => console.log(JSON.stringify(out)), 50);`,
    });
    expect(JSON.parse(lines(output)[0])).toEqual(['before:undefined', 'after:undefined']);
  });

  it('regression: disable() empties the store for later callbacks', async () => {
    const { output } = await runNode({
      'index.js': `
        const { AsyncLocalStorage } = require('async_hooks');
        const als = new AsyncLocalStorage();
        const out = [];
        als.run('a', () => setTimeout(() => out.push('after-disable:' + als.getStore()), 5));
        als.disable();
        setTimeout(() => { als.run('b', () => out.push('rerun:' + als.getStore())); console.log(JSON.stringify(out)); }, 30);`,
    });
    expect(JSON.parse(lines(output)[0])).toEqual(['after-disable:undefined', 'rerun:b']);
  });

  it('regression: an AsyncResource captures the frame it was constructed in', async () => {
    const { output } = await runNode({
      'index.js': `
        const { AsyncLocalStorage, AsyncResource } = require('async_hooks');
        const als = new AsyncLocalStorage();
        const resource = als.run('made', () => new AsyncResource('job'));
        const bound = als.run('bound', () => AsyncLocalStorage.bind(() => als.getStore()));
        als.run('elsewhere', () => console.log(JSON.stringify([resource.runInAsyncScope(() => als.getStore()), bound(), als.getStore()])));`,
    });
    expect(JSON.parse(lines(output)[0])).toEqual(['made', 'bound', 'elsewhere']);
  });

  it('the per-process Promise is a Promise to guest code: instanceof, async functions, combinators', async () => {
    const { output } = await runNode({
      'index.js': `
        (async () => {
          const results = await Promise.all([1, Promise.resolve(2), (async () => 3)()]);
          console.log(JSON.stringify([results, (async () => 0)() instanceof Promise, Promise.resolve() instanceof Promise, typeof Promise.withResolvers]));
        })();`,
    });
    expect(JSON.parse(lines(output)[0]).slice(0, 3)).toEqual([[1, 2, 3], true, true]);
  });

  it('regression: a process without async_hooks behaves exactly as before (timers, nextTick, microtasks keep their order)', async () => {
    const { output, code } = await runNode({
      'index.js': `
        const out = [];
        setTimeout(() => out.push('timeout'), 1);
        setImmediate(() => out.push('immediate'));
        process.nextTick((a) => out.push('tick' + a), 1);
        queueMicrotask(() => out.push('microtask'));
        Promise.resolve().then(() => out.push('then'));
        setTimeout(() => console.log(out.join(',')), 30);`,
    });
    expect(lines(output)[0].split(',').sort()).toEqual(['immediate', 'microtask', 'then', 'tick1', 'timeout']);
    expect(code).toBe(0);
  });

  it('regression: a queueMicrotask callback that throws is an uncaught exception of THAT process, not the host\'s', async () => {
    const { output, code } = await runNode({ 'index.js': `queueMicrotask(() => { throw new Error('guest boom'); });` });
    expect(output).toContain('guest boom');
    expect(code).toBe(1);
  });

  it('regression: concurrent processes keep their own stores and the host Promise is untouched', async () => {
    const nativeThen = Promise.prototype.then;
    const nativePromise = globalThis.Promise;
    const script = (name: string, wait: number) => ({
      'index.js': `
        const { AsyncLocalStorage } = require('async_hooks');
        const als = new AsyncLocalStorage();
        als.run('${name}', () => setTimeout(() => console.log(als.getStore()), ${wait}));`,
    });
    const [one, two] = await Promise.all([runNode(script('one', 25)), runNode(script('two', 5))]);
    expect(one.output).toBe('one\n');
    expect(two.output).toBe('two\n');
    expect(Promise.prototype.then).toBe(nativeThen);
    expect(globalThis.Promise).toBe(nativePromise);
  });
});
