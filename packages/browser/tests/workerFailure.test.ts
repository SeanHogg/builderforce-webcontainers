/** A failed Worker is reported with its whole cause (message, stack, failing module), never as a bare "failed". */
import { describe, expect, it } from 'vitest';
import { NO_FAILURE_DETAIL, describeWorkerFailure } from '../src/workerFailure.js';
import { bridgeWorker, workerOverPort } from '../src/relayWorker.js';
import { ProcessHost, type WorkerLike } from '../src/node/processHost.js';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { readAll } from './helpers.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe('describeWorkerFailure', () => {
  it('keeps a message as it is (a relayed failure is only one)', () => {
    expect(describeWorkerFailure({ message: 'boom' })).toBe('boom');
  });

  it('adds the stack frames below the message, without repeating it', () => {
    const error = new RangeError('Maximum call stack size exceeded');
    error.stack = 'RangeError: Maximum call stack size exceeded\n    at walk (bundle.js:10:5)\n    at walk (bundle.js:10:5)';
    expect(describeWorkerFailure({ message: 'Uncaught RangeError: Maximum call stack size exceeded', error })).toBe(
      'Uncaught RangeError: Maximum call stack size exceeded\n    at walk (bundle.js:10:5)\n    at walk (bundle.js:10:5)');
  });

  it('names the error from the error itself when the event has no message', () => {
    const error = new TypeError('x is not a function');
    error.stack = 'TypeError: x is not a function\n    at main (index.js:2:3)';
    expect(describeWorkerFailure({ message: '', error })).toBe('TypeError: x is not a function\n    at main (index.js:2:3)');
  });

  it('names the failing module (filename:line:column) when no stack says where', () => {
    expect(describeWorkerFailure({ message: 'Uncaught SyntaxError: Unexpected token', filename: 'https://p.test/worker.js', lineno: 12, colno: 4 }))
      .toBe('Uncaught SyntaxError: Unexpected token\nat https://p.test/worker.js:12:4');
    expect(describeWorkerFailure({ filename: 'https://p.test/worker.js' })).toBe('at https://p.test/worker.js');
  });

  it('says plainly that the browser gave no detail, for an event (or none) with nothing in it', () => {
    for (const event of [{}, { message: '' }, { message: '  ', filename: '' }, null, undefined]) expect(describeWorkerFailure(event)).toBe(NO_FAILURE_DETAIL);
  });
});

describe('worker failures reach the process log with their cause', () => {
  it('regression: the relay sends the stack and failing module of a Worker error, not a bare "The process worker failed."', async () => {
    const channel = new MessageChannel();
    const worker = { onmessage: null, onerror: null as ((event: unknown) => void) | null, postMessage() {}, terminate() {} };
    bridgeWorker(channel.port2, worker as unknown as Worker);
    const host = workerOverPort(channel.port1);
    const errors: Array<string | undefined> = [];
    host.onerror = (event) => errors.push(event.message);
    const error = new Error('Cannot find module "pdfjs"');
    error.stack = 'Error: Cannot find module "pdfjs"\n    at load (bundle.js:3:9)';
    worker.onerror?.({ message: '', error, filename: 'https://p.test/process-worker.js', lineno: 1, colno: 2 });
    worker.onerror?.({ message: '' });
    await settle();
    expect(errors).toEqual(['Error: Cannot find module "pdfjs"\n    at load (bundle.js:3:9)\nat https://p.test/process-worker.js:1:2', NO_FAILURE_DETAIL]);
    host.terminate();
  });

  it('regression: the process host writes the cause and the command to the process stderr', async () => {
    let failing: WorkerLike | undefined;
    const createWorker = (): WorkerLike => (failing = { onmessage: null, onerror: null, postMessage() {}, terminate() {} });
    const processes = new ProcessHost({ fs: new VirtualFileSystem(), createWorker, previewOrigin: 'https://app.test', previewBase: '/__bfwc/p1/', warmWorker: false });
    const proc = processes.run('node', ['bundle.js']);
    const error = new RangeError('Maximum call stack size exceeded');
    error.stack = 'RangeError: Maximum call stack size exceeded\n    at print (bundle.js:7:1)';
    failing!.onerror?.({ message: 'Uncaught RangeError: Maximum call stack size exceeded', error });
    expect(await proc.wait()).toBe(1);
    expect(await readAll(proc.combinedOutput)).toBe('Process worker failed (node bundle.js): Uncaught RangeError: Maximum call stack size exceeded\n    at print (bundle.js:7:1)\n');
  });
});
