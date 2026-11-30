import { describe, expect, it } from 'vitest';
import { ProcessExit, queueCallback, settleExit } from '../../src/node/processExit.js';
import { kernelWith, readAll } from './helpers.js';

/** The handler `settleExit` hangs on a promise, captured instead of run by a real rejection. */
function handlerOf(): (error: unknown) => void {
  let handler: ((error: unknown) => void) | undefined;
  const promise = Promise.resolve();
  promise.catch = ((onRejected: (error: unknown) => void) => {
    handler = onRejected;
    return promise;
  }) as typeof promise.catch;
  settleExit(promise);
  return handler!;
}

describe('settleExit', () => {
  it('ignores what is not a promise', () => {
    expect(() => settleExit(undefined)).not.toThrow();
    expect(() => settleExit(true)).not.toThrow();
  });

  it('treats a ProcessExit rejection as handled, and lets every other rejection through unchanged', () => {
    const handle = handlerOf();
    expect(() => handle(new ProcessExit(0))).not.toThrow();
    const failure = new Error('real failure');
    expect(() => handle(failure)).toThrowError(failure);
  });
});

describe('a builtin callback into user code', () => {
  it('regression: queueCallback settles an async callback that ends the process', async () => {
    queueCallback(async () => {
      await null;
      throw new ProcessExit(0);
    });
    await new Promise((resolve) => setTimeout(resolve, 20)); // an escaped rejection fails the run
  });

  it('regression: an async errorMonitor listener that ends the process is not an unhandled rejection', async () => {
    const kernel = kernelWith({
      'index.js': `
        const { EventEmitter, errorMonitor } = require('events');
        const bus = new EventEmitter();
        bus.on(errorMonitor, async () => { await null; process.exit(0); });
        bus.on('error', () => {});
        setTimeout(() => bus.emit('error', new Error('x')), 5);
      `,
    });
    const proc = kernel.run('node', ['index.js']);
    const [code] = await Promise.all([proc.wait(), readAll(proc.combinedOutput)]);
    expect(code).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
});

describe('a process ending inside an async callback', () => {
  // An unhandled rejection fails the vitest run itself (the symptom: "Unhandled Rejection { code: 0 }"), so these
  // tests pass only when no ProcessExit escapes to the host.
  it('regression: an async SIGTERM handler that ends with process.exit() is not an unhandled rejection', async () => {
    const kernel = kernelWith({
      'index.js': `
        process.on('SIGTERM', async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          console.log('closing');
          process.exit();
        });
        setInterval(() => {}, 1000);
        console.log('ready');
      `,
    });
    const proc = kernel.run('node', ['index.js']);
    const output = readAll(proc.combinedOutput);
    await new Promise((resolve) => setTimeout(resolve, 200));
    proc.kill();
    expect(await proc.wait()).toBe(0);
    expect(await output).toContain('closing');
    await new Promise((resolve) => setTimeout(resolve, 50)); // let a stray rejection surface
  });

  it('regression: an async timer callback that ends with process.exit(3) is not an unhandled rejection', async () => {
    const kernel = kernelWith({
      'index.js': `setTimeout(async () => { await null; process.exit(3); }, 5);`,
    });
    const proc = kernel.run('node', ['index.js']);
    const [code] = await Promise.all([proc.wait(), readAll(proc.combinedOutput)]);
    expect(code).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  it('regression: an async event listener that ends with process.exit() is not an unhandled rejection', async () => {
    const kernel = kernelWith({
      'index.js': `
        const { EventEmitter } = require('events');
        const bus = new EventEmitter();
        bus.on('done', async () => { await null; process.exit(0); });
        setTimeout(() => bus.emit('done'), 5);
      `,
    });
    const proc = kernel.run('node', ['index.js']);
    const [code] = await Promise.all([proc.wait(), readAll(proc.combinedOutput)]);
    expect(code).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
});
