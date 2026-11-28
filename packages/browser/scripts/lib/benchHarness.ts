/**
 * What the W9 phase 0 benchmarks (http-bench, ws-bench, concurrency-bench) share:
 * a real ProcessHost over a Worker double, a few statistics, and printing. A
 * script, not a test: nothing here asserts a timing.
 *
 * The Worker double runs each process in this thread, with the structured-clone
 * messaging a real Worker has (what the page serializes, the worker deserializes).
 * That leaves out real thread start-up, so the numbers are the runtime's own cost
 * (message hops, the kernel, the node shims) — not a browser's.
 */
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { ProcessHost, type WorkerLike } from '../../src/node/processHost.js';
import { createWorkerProcess } from '../../src/node/workerProcess.js';
import type { HostToWorker } from '../../src/node/protocol.js';

/** Runs per measurement; the table reports the median. */
export const RUNS = 7;
/** `BENCH_WARM=0` turns the primed spare Worker off (every spawn cold). */
export const WARM = process.env.BENCH_WARM !== '0';

export type BenchProcess = ReturnType<ProcessHost['run']>;

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

export const fmt = (n: number, width = 9) => n.toFixed(2).padStart(width);

/** A Worker that runs one process in this thread, with structured-clone messaging both ways. */
export function inThreadWorker(): WorkerLike {
  let alive = true;
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      const copy = structuredClone(message) as HostToWorker;
      queueMicrotask(() => alive && proc.receive(copy));
    },
    terminate() {
      alive = false;
    },
  };
  const proc = createWorkerProcess({
    post: (message) => {
      const copy = structuredClone(message);
      queueMicrotask(() => alive && worker.onmessage?.({ data: copy }));
    },
    fetch: () => Promise.reject(new Error('offline')),
  });
  return worker;
}

/** A process host over `files` (a flat `{ 'server.js': '…' }` map), with the in-thread Worker double. */
export function benchHost(files: Record<string, string>): { fs: VirtualFileSystem; host: ProcessHost } {
  const fs = new VirtualFileSystem();
  fs.writeTree(files);
  const host = new ProcessHost({ fs, createWorker: inThreadWorker, previewOrigin: 'https://bench.test', previewBase: '/__bfwc/b/', packageCache: false, warmWorker: WARM });
  return { fs, host };
}

/** Everything a process wrote to its output, once it ended. */
export async function readAll(stream: ReadableStream<string>): Promise<string> {
  let text = '';
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text;
    text += value;
  }
}

/** Run `args` as a node process and resolve with it once its server listens on `port`. */
export function startServer(host: ProcessHost, args: string[], port: number): Promise<BenchProcess> {
  return new Promise((resolve, reject) => {
    const off = host.servers.onListening((server) => {
      if (server.port !== port) return;
      off();
      resolve(proc);
    });
    const proc = host.run('node', args);
    void proc.wait().then((code) => {
      off();
      reject(new Error(`the server process exited (${code}) before it listened on ${port}`));
    });
  });
}

/** The time `work` takes, in ms. */
export async function timed(work: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  await work();
  return performance.now() - started;
}

/** A request that must have succeeded: a benchmark of an error page measures nothing. */
export function expectStatus(actual: number, expected: number, what: string): void {
  if (actual !== expected) throw new Error(`${what}: expected status ${expected}, got ${actual}`);
}

export function printHeader(title: string, columns: string): void {
  console.log(`node ${process.version}; median of ${RUNS} runs; ms; warm spare ${WARM ? 'on' : 'off'}`);
  console.log(title);
  console.log(columns);
}
