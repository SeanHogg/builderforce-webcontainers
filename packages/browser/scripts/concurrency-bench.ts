/**
 * Many Node processes at once (PRD 31 §W9 phase 0 baseline). Prints, never
 * asserts — a script, not a test (it sits outside the vitest glob).
 *
 *   cd packages/browser && node <vite-node>/vite-node.mjs scripts/concurrency-bench.ts
 *
 * It drives the real ProcessHost through its public API with a Worker double
 * (scripts/lib/benchHarness.ts). For N = 1, 4 and 16 it starts N node processes
 * in the same tick, each an HTTP server on its own port, then asks every one
 * for a response from the page.
 *
 * Measured per N, in ms (median of RUNS runs of the whole batch):
 *   total      from the first `run` call until the last response arrived
 *   start      per process: its `run` call → it is listening (median over its N)
 *   start max  the slowest process's start
 *   answer     per process: listening → its response reached the page (median over its N)
 * With a Worker double every process shares this thread, so the numbers show
 * how start-up cost adds up (message hops, the kernel, program start) and
 * not a browser's thread parallelism. Hosts are fresh per run, so the warm spare
 * is only primed after the first spawn: most of a batch starts cold, as a
 * burst of spawns does. `BENCH_WARM=0` turns the spare off entirely.
 */
import { RUNS, benchHost, expectStatus, fmt, median, printHeader } from './lib/benchHarness.js';

const COUNTS = [1, 4, 16];
const BASE_PORT = 4000;

const SERVER = `
const port = Number(process.argv[2]);
require('http').createServer((req, res) => res.end('pid ' + process.pid)).listen(port);
`;

interface Batch {
  total: number;
  starts: number[];
  answers: number[];
}

async function batch(count: number): Promise<Batch> {
  const { host } = benchHost({ 'server.js': SERVER });
  const spawned = new Map<number, number>();
  const listening = new Map<number, number>();
  const everyoneListens = new Promise<void>((resolve) => {
    host.servers.onListening((server) => {
      listening.set(server.port, performance.now());
      if (listening.size === count) resolve();
    });
  });

  const started = performance.now();
  for (let i = 0; i < count; i++) {
    const port = BASE_PORT + i;
    spawned.set(port, performance.now());
    host.run('node', ['server.js', String(port)]);
  }
  await everyoneListens;

  const answers: number[] = [];
  await Promise.all(
    [...listening.keys()].map(async (port) => {
      const response = await host.request(port, { method: 'GET', url: '/', headers: {}, body: null });
      expectStatus(response?.status ?? 0, 200, `process on ${port}`);
      answers.push(performance.now() - listening.get(port)!);
    }),
  );
  const total = performance.now() - started;
  const starts = [...listening].map(([port, at]) => at - spawned.get(port)!);
  host.dispose();
  return { total, starts, answers };
}

async function main(): Promise<void> {
  printHeader('processes |     total |     start | start max |    answer', '----------+-----------+-----------+-----------+----------');
  for (const count of COUNTS) {
    const runs: Batch[] = [];
    for (let run = 0; run < RUNS; run++) runs.push(await batch(count));
    console.log(
      `${String(count).padStart(9)} | ${fmt(median(runs.map((r) => r.total)))} | ${fmt(median(runs.map((r) => median(r.starts))))} | ${fmt(median(runs.map((r) => Math.max(...r.starts))))} | ${fmt(median(runs.map((r) => median(r.answers))))}`,
    );
  }
}

void main();
