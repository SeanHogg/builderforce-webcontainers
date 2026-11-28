/**
 * WebSocket latency through the upgrade path (PRD 31 §W9 phase 0 baseline).
 * Prints, never asserts — a script, not a test (it sits outside the vitest glob).
 *
 *   cd packages/browser && node <vite-node>/vite-node.mjs scripts/ws-bench.ts
 *
 * It drives the real ProcessHost through its public API with a Worker double
 * (scripts/lib/benchHarness.ts): a node process runs an HTTP server whose
 * `upgrade` handler speaks RFC 6455 and echoes every message, and the page
 * connects with the runtime's own client (`connectWebSocket` over
 * `host.upgrade`), the path a preview's WebSocket takes.
 *
 * Measured, ms (median of RUNS samples; a sample is the mean of a batch):
 *   connect      host.upgrade → the client's open event (handshake included)
 *   round trip   send a message, wait for its echo; text 16 B, binary 64 KB
 * `BENCH_WARM=0` turns the primed spare Worker off.
 */
import { connectWebSocket, type WebSocketConnection } from '@seanhogg/builderforce-webcontainers-core';
import { RUNS, benchHost, fmt, median, printHeader, startServer, timed } from './lib/benchHarness.js';

const PORT = 3000;

const SERVER = String.raw`
const http = require('http');
const crypto = require('crypto');
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(op, payload) {
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | op, n]);
  else if (n < 65536) head = Buffer.from([0x80 | op, 126, n >> 8, n & 255]);
  else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeUInt32BE(n, 6); }
  return Buffer.concat([head, payload]);
}

const server = http.createServer((req, res) => res.end('plain'));
server.on('upgrade', (req, socket) => {
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  let pending = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      if (pending.length < 2) return;
      const op = pending[0] & 15;
      let length = pending[1] & 127;
      let at = 2;
      if (length === 126) { if (pending.length < 4) return; length = pending.readUInt16BE(2); at = 4; }
      else if (length === 127) { if (pending.length < 10) return; length = pending.readUInt32BE(6); at = 10; }
      if (pending.length < at + 4 + length) return;
      const mask = pending.subarray(at, at + 4);
      const data = Buffer.alloc(length);
      for (let i = 0; i < length; i++) data[i] = pending[at + 4 + i] ^ mask[i & 3];
      pending = pending.subarray(at + 4 + length);
      if (op === 8) { socket.write(frame(8, data)); socket.end(); return; }
      socket.write(frame(op === 2 ? 2 : 1, data));
    }
  });
});
server.listen(${PORT});
`;

type Host = ReturnType<typeof benchHost>['host'];

/** Open a connection and wait until it is open. */
function open(host: Host): Promise<WebSocketConnection> {
  return new Promise((resolve, reject) => {
    const ws = connectWebSocket((request) => host.upgrade(PORT, request), { path: '/ws' });
    ws.onOpen(() => resolve(ws));
    ws.onClose((info) => reject(new Error(`the connection closed before it opened (${info.code})`)));
  });
}

/** Send `payload` and wait for the echo. */
function echo(ws: WebSocketConnection, payload: string | Uint8Array): Promise<void> {
  return new Promise((resolve) => {
    const off = ws.onMessage(() => {
      off();
      resolve();
    });
    ws.send(payload);
  });
}

async function connectTime(host: Host, count: number): Promise<number> {
  const elapsed = await timed(async () => {
    for (let i = 0; i < count; i++) {
      const ws = await open(host);
      const closed = new Promise<void>((resolve) => ws.onClose(() => resolve()));
      ws.close(1000, 'bench');
      await closed;
    }
  });
  return elapsed / count;
}

async function roundTrip(host: Host, payload: string | Uint8Array, count: number): Promise<number> {
  const ws = await open(host);
  for (let i = 0; i < 5; i++) await echo(ws, payload);
  const elapsed = await timed(async () => {
    for (let i = 0; i < count; i++) await echo(ws, payload);
  });
  const closed = new Promise<void>((resolve) => ws.onClose(() => resolve()));
  ws.close(1000, 'bench');
  await closed;
  return elapsed / count;
}

async function main(): Promise<void> {
  const samples = new Map<string, number[]>();
  const record = (name: string, value: number) => samples.set(name, [...(samples.get(name) ?? []), value]);
  const small = 'ping-ping-ping-16';
  const large = new Uint8Array(64 * 1024).fill(7);
  for (let run = 0; run < RUNS; run++) {
    const { host } = benchHost({ 'server.js': SERVER });
    const server = await startServer(host, ['server.js'], PORT);
    record('connect (handshake to open)', await connectTime(host, 10));
    record('round trip, text 16 B', await roundTrip(host, small, 50));
    record('round trip, binary 64 KB', await roundTrip(host, large, 20));
    server.kill();
    await server.wait();
    host.dispose();
  }
  printHeader('measurement                  |        ms', '-----------------------------+----------');
  for (const [name, values] of samples) console.log(`${name.padEnd(28)} | ${fmt(median(values))}`);
}

void main();
