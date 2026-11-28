/**
 * Virtual HTTP latency (PRD 31 §W9 phase 0 baseline). Prints, never asserts — a
 * script, not a test (it sits outside the vitest glob).
 *
 *   cd packages/browser && node <vite-node>/vite-node.mjs scripts/http-bench.ts
 *
 * It drives the real ProcessHost through its public API with a Worker double
 * (scripts/lib/benchHarness.ts), one node process serving three routes:
 *   /small   a 2-byte response
 *   /big     a 1 MB response
 *   /stream  writes a first chunk at once, the rest 30 ms later
 * and POST /anything, which answers the number of bytes it received.
 *
 * Measured, ms per request (median of RUNS samples; a sample is the mean of a
 * batch of sequential requests, after a warm-up):
 *   page → server      host.request(port, …): the page asks a virtual server
 *                      (the path a preview request takes), body 2 B / 1 MB each way
 *   process → process  a client process in the same host calls the server over
 *                      loopback (`http.get` to 127.0.0.1), body 2 B / 1 MB
 *   stream first chunk host.requestStream(port, …) until the first body chunk
 *                      arrives (the server holds the rest back for 30 ms)
 * `BENCH_WARM=0` turns the primed spare Worker off.
 */
import { RUNS, benchHost, expectStatus, fmt, median, printHeader, readAll, startServer, timed, type BenchProcess } from './lib/benchHarness.js';

const PORT = 3000;
const BIG = 1024 * 1024;

const SERVER = `
const http = require('http');
const big = Buffer.alloc(${BIG}, 120);
http.createServer((req, res) => {
  if (req.method === 'POST') {
    let bytes = 0;
    req.on('data', (chunk) => { bytes += chunk.length; });
    req.on('end', () => res.end(String(bytes)));
    return;
  }
  if (req.url === '/small') return res.end('ok');
  if (req.url === '/big') {
    res.setHeader('content-length', String(big.length));
    return res.end(big);
  }
  if (req.url === '/stream') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('first');
    const rest = setTimeout(() => res.end('last'), 30);
    req.on('close', () => clearTimeout(rest));
    return;
  }
  res.statusCode = 404;
  res.end();
}).listen(${PORT});
`;

/** A process that calls the server `count` times in a row over loopback and prints the elapsed ms. */
const CLIENT = `
const http = require('http');
const path = process.argv[2];
const count = Number(process.argv[3]);
const once = () => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: ${PORT}, path }, (res) => {
    let bytes = 0;
    res.on('data', (chunk) => { bytes += chunk.length; });
    res.on('end', () => (res.statusCode === 200 ? resolve(bytes) : reject(new Error('status ' + res.statusCode))));
  }).on('error', reject);
});
(async () => {
  for (let i = 0; i < 3; i++) await once();
  const started = performance.now();
  for (let i = 0; i < count; i++) await once();
  console.log(JSON.stringify({ ms: performance.now() - started, count }));
})().catch((error) => { console.error(String(error)); process.exit(1); });
`;

interface Row {
  path: string;
  /** Requests per sample. */
  count: number;
}

const SMALL: Row = { path: '/small', count: 40 };
const LARGE: Row = { path: '/big', count: 8 };

async function pageToServer(host: ReturnType<typeof benchHost>['host'], row: Row): Promise<number> {
  const ask = async () => {
    const response = await host.request(PORT, { method: 'GET', url: row.path, headers: {}, body: null });
    expectStatus(response?.status ?? 0, 200, `page → server ${row.path}`);
  };
  for (let i = 0; i < 3; i++) await ask();
  return (await timed(async () => {
    for (let i = 0; i < row.count; i++) await ask();
  })) / row.count;
}

async function pageUpload(host: ReturnType<typeof benchHost>['host'], count: number): Promise<number> {
  const body = new Uint8Array(BIG);
  const send = async () => {
    const response = await host.request(PORT, { method: 'POST', url: '/upload', headers: { 'content-length': String(BIG) }, body });
    expectStatus(response?.status ?? 0, 200, 'page → server upload');
  };
  for (let i = 0; i < 3; i++) await send();
  return (await timed(async () => {
    for (let i = 0; i < count; i++) await send();
  })) / count;
}

async function loopback(host: ReturnType<typeof benchHost>['host'], row: Row): Promise<number> {
  const client = host.run('node', ['client.js', row.path, String(row.count)]);
  const output = await readAll(client.combinedOutput);
  const code = await client.wait();
  if (code !== 0) throw new Error(`loopback client ${row.path} exited ${code}: ${output}`);
  const { ms, count } = JSON.parse(output.trim().split('\n').pop()!) as { ms: number; count: number };
  return ms / count;
}

async function firstChunk(host: ReturnType<typeof benchHost>['host'], count: number): Promise<number> {
  const first = async () => {
    const response = await host.requestStream(PORT, { method: 'GET', url: '/stream', headers: {}, body: null });
    expectStatus(response?.status ?? 0, 200, 'stream');
    const reader = response!.body.getReader();
    await reader.read();
    await reader.cancel(); // hang up: the server sees the client leave
  };
  for (let i = 0; i < 3; i++) await first();
  return (await timed(async () => {
    for (let i = 0; i < count; i++) await first();
  })) / count;
}

async function main(): Promise<void> {
  const samples = new Map<string, { path: string; request: string; values: number[] }>();
  const record = (path: string, request: string, value: number) => {
    const row = samples.get(`${path}|${request}`) ?? { path, request, values: [] };
    row.values.push(value);
    samples.set(`${path}|${request}`, row);
  };
  for (let run = 0; run < RUNS; run++) {
    const { host } = benchHost({ 'server.js': SERVER, 'client.js': CLIENT });
    const server: BenchProcess = await startServer(host, ['server.js'], PORT);
    record('page → server', 'GET, 2 B response', await pageToServer(host, SMALL));
    record('page → server', 'GET, 1 MB response', await pageToServer(host, LARGE));
    record('page → server', 'POST, 1 MB request', await pageUpload(host, 8));
    record('process → process', 'GET, 2 B response', await loopback(host, SMALL));
    record('process → process', 'GET, 1 MB response', await loopback(host, LARGE));
    record('stream first chunk', 'GET, rest held 30 ms', await firstChunk(host, 20));
    server.kill();
    await server.wait();
    host.dispose();
  }
  printHeader('path               | request              | ms/request', '-------------------+----------------------+-----------');
  for (const { path, request, values } of samples.values()) console.log(`${path.padEnd(18)} | ${request.padEnd(20)} | ${fmt(median(values))}`);
}

void main();
