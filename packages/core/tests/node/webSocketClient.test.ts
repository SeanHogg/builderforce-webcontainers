/**
 * WebSocket CLIENTS inside a Node program, dialling a virtual server over
 * loopback: `http.request` with `Upgrade: websocket` (the path the `ws`
 * package's client takes) and Node's global `WebSocket`. The server is a
 * hand-written `upgrade` handler, the same bytes `ws` would put on the wire.
 */
import { describe, expect, it } from 'vitest';
import { exec, serve } from './helpers.js';

const WS_SERVER = `
  const http = require('http');
  const crypto = require('crypto');
  const server = http.createServer((req, res) => res.end('plain http'));
  const frame = (op, payload) => Buffer.concat([Buffer.from([0x80 | op, payload.length]), payload]);
  server.on('upgrade', (req, socket) => {
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
    socket.write(frame(1, Buffer.from('welcome ' + req.url)));
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 6) {
        const op = pending[0] & 0x0f, length = pending[1] & 0x7f;
        if (pending.length < 6 + length) break;
        const data = Buffer.alloc(length);
        for (let i = 0; i < length; i++) data[i] = pending[6 + i] ^ pending[2 + (i % 4)];
        pending = pending.subarray(6 + length);
        if (op === 8) { socket.write(frame(8, Buffer.alloc(0))); socket.end(); return; }
        socket.write(frame(op, Buffer.concat([Buffer.from('echo '), data])));
      }
    });
  });
  server.listen(3000, () => console.log('listening'));
`;

/** What the \`ws\` package's client does: http.request with the upgrade headers, then 'upgrade' with the socket. */
const REQUEST_CLIENT = `
  const http = require('http');
  const crypto = require('crypto');
  const key = Buffer.from('0123456789abcdef').toString('base64');
  const expected = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  const req = http.request({
    host: 'localhost', port: 3000, path: '/chat?room=1', timeout: 5000,
    headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key, Cookie: 'sid=abc' },
  });
  req.on('response', (res) => { console.log('unexpected-response', res.statusCode); });
  req.on('upgrade', (res, socket, head) => {
    console.log('upgrade', res.statusCode, res.headers.upgrade, res.headers['sec-websocket-accept'] === expected);
    socket.setNoDelay(true);
    socket.setTimeout(0);
    if (head.length) socket.unshift(head);
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const length = buffer[1] & 0x7f;
        if (buffer.length < 2 + length) break;
        const text = buffer.subarray(2, 2 + length).toString();
        buffer = buffer.subarray(2 + length);
        console.log('frame', text);
        if (text.startsWith('welcome')) socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | 2, 0, 0, 0, 0]), Buffer.from('hi')]));
        else socket.end();
      }
    });
    socket.on('close', () => console.log('socket closed'));
  });
  req.on('error', (error) => console.log('error', error.code));
  req.end();
`;

const GLOBAL_CLIENT = `
  const ws = new WebSocket('ws://localhost:3000/g?x=1');
  ws.binaryType = 'arraybuffer';
  let received = 0;
  ws.onopen = () => console.log('open', ws.readyState, ws.url);
  ws.addEventListener('message', (event) => {
    received++;
    console.log('message', typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('latin1'));
    if (received === 1) { ws.send('hi'); ws.send(new Uint8Array([65, 66])); }
    if (received === 3) ws.close(1000, 'bye');
  });
  ws.onclose = (event) => console.log('close', ws.readyState, event.wasClean);
`;

describe('websocket clients in a node program', () => {
  it('http.request with Upgrade emits "upgrade" with a socket that speaks frames to a virtual ws server', async () => {
    const { kernel, kill } = await serve({ 'server.js': WS_SERVER, 'client.js': REQUEST_CLIENT });
    const { output, code } = await exec(kernel, 'node', ['client.js']);
    kill();
    expect(code).toBe(0);
    expect(output).toBe('upgrade 101 websocket true\nframe welcome /chat?room=1\nframe echo hi\nsocket closed\n');
  });

  it("the global WebSocket opens, exchanges text and binary frames and closes cleanly", async () => {
    const { kernel, kill } = await serve({ 'server.js': WS_SERVER, 'client.js': GLOBAL_CLIENT });
    const { output, code } = await exec(kernel, 'node', ['client.js']);
    kill();
    expect(code).toBe(0);
    expect(output).toBe('open 1 ws://localhost:3000/g?x=1\nmessage welcome /g?x=1\nmessage echo hi\nmessage echo AB\nclose 3 true\n');
  });

  it('regression: a refused upgrade (a server without an upgrade listener) is a plain response / socket hang up, not a hang', async () => {
    const { kernel, kill } = await serve({
      'server.js': `require('http').createServer((req, res) => res.end('x')).listen(3000, () => console.log('listening'));`,
      'client.js': `
        const req = require('http').request({ port: 3000, headers: { Connection: 'Upgrade', Upgrade: 'websocket' } });
        req.on('upgrade', () => console.log('upgrade'));
        req.on('error', (error) => console.log('error', error.message));
        req.end();
      `,
    });
    const { output, code } = await exec(kernel, 'node', ['client.js']);
    kill();
    expect(code).toBe(0);
    expect(output).toBe('error socket hang up\n');
  });

  it('regression: an upgrade request to a port nobody listens on fails with ECONNREFUSED', async () => {
    const kernel = (await serve({ 'server.js': WS_SERVER, 'client.js': `
      const req = require('http').request({ port: 4999, headers: { Connection: 'Upgrade', Upgrade: 'websocket' } });
      req.on('error', (error) => console.log('error', error.code));
      req.end();
    ` })).kernel;
    const { output } = await exec(kernel, 'node', ['client.js']);
    expect(output).toBe('error ECONNREFUSED\n');
  });

  it('refuses a WebSocket to a host outside this runtime: error, then close 1006 (no new egress route)', async () => {
    const { kernel, kill } = await serve({
      'server.js': WS_SERVER,
      'client.js': `
        const ws = new WebSocket('ws://example.com/socket');
        ws.onerror = () => console.log('error');
        ws.onclose = (event) => console.log('close', event.code, event.wasClean);
      `,
    });
    const { output } = await exec(kernel, 'node', ['client.js']);
    kill();
    expect(output).toBe('error\nclose 1006 false\n');
  });

  it('validates what the WebSocket constructor and close() are given', async () => {
    const { kernel, kill } = await serve({
      'server.js': WS_SERVER,
      'client.js': `
        const name = (fn) => { try { fn(); return 'ok'; } catch (error) { return error.name; } };
        console.log(name(() => new WebSocket('not a url')), name(() => new WebSocket('ftp://localhost:3000')), name(() => new WebSocket('ws://localhost:3000/#frag')));
        const ws = new WebSocket('ws://localhost:3000/v');
        console.log(name(() => ws.send('too early')), name(() => ws.close(1005)), name(() => new WebSocket('ws://localhost:3000/v', ['a', 'a'])));
        ws.onopen = () => ws.close();
        ws.onclose = () => console.log('closed');
      `,
    });
    const { output } = await exec(kernel, 'node', ['client.js']);
    kill();
    expect(output).toBe('SyntaxError SyntaxError SyntaxError\nInvalidStateError InvalidAccessError SyntaxError\nclosed\n');
  });
});
