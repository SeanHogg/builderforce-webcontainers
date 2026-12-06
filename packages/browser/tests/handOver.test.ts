import { afterEach, describe, expect, it, vi } from 'vitest';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { ProcessHost, type WorkerLike } from '../src/node/processHost.js';
import type { HostToWorker, StartMessage } from '../src/node/protocol.js';
import { handOver, handOverError } from '../src/node/handOver.js';

const MB = 1024 * 1024;
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

type Handed = Extract<HostToWorker, { type: 'start' | 'prime' }>;

/** A Worker that only records what the page posts (no process runs), failing the types in `failing`. */
function recordingWorker(posted: Handed[], failing: ReadonlyArray<string> = [], error: Error = new Error('boom')): WorkerLike {
  return {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      const type = (message as HostToWorker).type;
      if (failing.includes(type)) throw error;
      if (type === 'start' || type === 'prime') posted.push(message as Handed);
    },
    terminate() {},
  };
}

function hostOver(fs: VirtualFileSystem, createWorker: () => WorkerLike, warmWorker = true) {
  return new ProcessHost({ fs, createWorker, previewOrigin: 'https://app.test', previewBase: '/__bfwc/p1/', packageCache: false, warmWorker });
}

const bigProject = () => {
  const fs = new VirtualFileSystem();
  fs.writeFile('/big.txt', 'x'.repeat(3 * MB));
  fs.writeFile('/a.txt', 'a');
  return fs;
};

afterEach(() => vi.unstubAllGlobals());

describe('handing a process its files', () => {
  it('regression: start and prime carry the contents as a Blob, not an ArrayBuffer the size of the project', async () => {
    vi.stubGlobal('Worker', class {}); // a page that has Workers: the host keeps the pack in a Blob
    const posted: Handed[] = [];
    const processes = hostOver(bigProject(), () => recordingWorker(posted));
    processes.spawnChild('node', ['-e', '1']);
    await settle(); // the spare is primed off the spawn's critical path
    const start = posted.find((m): m is StartMessage => m.type === 'start')!;
    const prime = posted.find((m) => m.type === 'prime')!;
    expect(prime).toBeDefined();
    for (const message of [start, prime]) {
      const snapshot = message.snapshot as { pack: ArrayBuffer; contents: unknown };
      expect(snapshot.pack.byteLength).toBeLessThan(64 * 1024); // the index only
      expect(snapshot.contents).toBeInstanceOf(Blob);
      expect((snapshot.contents as Blob).size).toBeGreaterThanOrEqual(3 * MB);
    }
    // Both messages share the one Blob: the pack was built once.
    expect((prime.snapshot as { contents: unknown }).contents).toBe((start.snapshot as { contents: unknown }).contents);
    expect(processes.snapshots.builds).toBe(1);
  });

  it('keeps the whole pack in one ArrayBuffer where the page has no Workers (the fallback)', () => {
    const posted: Handed[] = [];
    const processes = hostOver(bigProject(), () => recordingWorker(posted), false);
    processes.spawnChild('node', ['-e', '1']);
    const snapshot = posted[0]!.snapshot as { pack: ArrayBuffer; contents?: unknown };
    expect(snapshot.contents).toBeUndefined();
    expect(snapshot.pack.byteLength).toBeGreaterThanOrEqual(3 * MB);
  });

  it('regression: a failed hand-over says what happened and how big the project was, keeping the browser error as the cause', () => {
    const cloneError = new DOMException('Failed to execute \'postMessage\' on \'MessagePort\': Data cannot be cloned, out of memory.', 'DataCloneError');
    const processes = hostOver(bigProject(), () => recordingWorker([], ['start'], cloneError), false);
    let thrown: unknown;
    try {
      processes.spawnChild('node', ['-e', '1']);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(/^Could not hand the project files \(3\.\d MB\) to a new process: .*Data cannot be cloned, out of memory\./);
    expect((thrown as Error).cause).toBe(cloneError);
    expect(processes.list()).toEqual([]); // the half-started process was released
  });

  it('a spare whose prime cannot be handed over is dropped; the next spawn goes cold', async () => {
    let created = 0;
    const posted: Handed[] = [];
    const processes = hostOver(bigProject(), () => recordingWorker(posted, ++created === 2 ? ['prime'] : []));
    processes.spawnChild('node', ['-e', '1']);
    await settle();
    expect(processes.workers.primes).toBe(1);
    processes.spawnChild('node', ['-e', '1']);
    expect(processes.workers.warmStarts).toBe(0);
    expect(posted.filter((m) => m.type === 'start')).toHaveLength(2);
  });
});

describe('handOver', () => {
  it('names the size in MB and the cause', () => {
    const cause = new Error('out of memory');
    const error = handOverError(5 * MB, cause);
    expect(error.message).toBe('Could not hand the project files (5.0 MB) to a new process: out of memory');
    expect(error.cause).toBe(cause);
    expect(handOverError(MB, 'plain').message).toMatch(/: plain$/);
  });

  it('runs onFail before throwing', () => {
    const order: string[] = [];
    const worker = recordingWorker([], ['start']);
    expect(() => handOver(worker, { type: 'start', snapshot: { ops: [] } } as unknown as StartMessage, () => order.push('failed'))).toThrow(/Could not hand/);
    expect(order).toEqual(['failed']);
  });
});
