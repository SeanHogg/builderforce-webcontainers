/**
 * `bfwc:server`: serves a bundled Worker on `PORT` with `node:http`. Each request
 * becomes a Fetch `Request` for `worker.fetch(request, env, ctx)`; a `Response`
 * with a `webSocket` (status 101) is bridged to the connection of the `upgrade`
 * request. `POST /__scheduled?cron=<expression>` runs `scheduled()`, as
 * `wrangler dev --test-scheduled` does; the `[triggers]` crons fire on a timer
 * only when the service asks (`--crons`).
 */
export const SERVER_SOURCE = String.raw`
import http from 'node:http';
import { createHash } from 'node:crypto';
import { buildEnv } from 'bfwc:bindings';
import { installWebSocketResponse } from 'bfwc:websocket';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const TEXT = 1;
const BINARY = 2;
const CLOSE = 8;
const PING = 9;
const PONG = 10;

// ---- WebSocket frames (RFC 6455) --------------------------------------------

function encodeFrame(opcode, payload) {
  const length = payload.length;
  let header;
  if (length < 126) header = Buffer.from([0x80 | opcode, length]);
  else if (length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, Buffer.from(payload)]);
}

function frameDecoder(onFrame) {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const mask = masked ? buffer.subarray(offset, offset + 4) : undefined;
      if (masked) offset += 4;
      if (buffer.length < offset + length) return;
      const payload = Buffer.from(buffer.subarray(offset, offset + length));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      const frame = { fin: (buffer[0] & 0x80) !== 0, opcode: buffer[0] & 0x0f, payload };
      buffer = buffer.subarray(offset + length);
      onFrame(frame);
    }
  };
}

/** Connect the Worker's end of a WebSocketPair to the upgraded node socket. */
function bridge(client, request, socket, head) {
  const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  client.accept();
  let message = [];
  let messageOpcode = TEXT;
  const decode = frameDecoder((frame) => {
    if (frame.opcode === PING) return void socket.write(encodeFrame(PONG, frame.payload));
    if (frame.opcode === CLOSE) {
      const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1005;
      socket.write(encodeFrame(CLOSE, frame.payload));
      socket.end();
      return client.close(code, frame.payload.subarray(2).toString());
    }
    if (frame.opcode === TEXT || frame.opcode === BINARY) {
      messageOpcode = frame.opcode;
      message = [];
    }
    message.push(frame.payload);
    if (!frame.fin || (frame.opcode !== TEXT && frame.opcode !== BINARY && frame.opcode !== 0)) return;
    const whole = Buffer.concat(message);
    client.send(messageOpcode === TEXT ? whole.toString() : whole.buffer.slice(whole.byteOffset, whole.byteOffset + whole.length));
  });
  client.addEventListener('message', (event) => {
    const data = event.data;
    socket.write(typeof data === 'string' ? encodeFrame(TEXT, Buffer.from(data)) : encodeFrame(BINARY, Buffer.from(data instanceof ArrayBuffer ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))));
  });
  client.addEventListener('close', (event) => {
    const reason = Buffer.from(event.reason || '');
    const payload = Buffer.alloc(2 + reason.length);
    payload.writeUInt16BE(event.code && event.code !== 1005 ? event.code : 1000, 0);
    reason.copy(payload, 2);
    socket.write(encodeFrame(CLOSE, payload));
    socket.end();
  });
  socket.on('data', decode);
  socket.on('close', () => client.close(1001, 'going away'));
  socket.on('error', () => client.close(1006, 'connection error'));
  if (head && head.length) decode(head);
}

// ---- cron -------------------------------------------------------------------

function fieldMatches(field, value, min, max) {
  return field.split(',').some((part) => {
    const [range, step] = part.split('/');
    const stride = step ? Number(step) : 1;
    let from = min;
    let to = max;
    if (range !== '*') {
      const [low, high] = range.split('-').map(Number);
      from = low;
      to = high === undefined ? (step ? max : low) : high;
    }
    return value >= from && value <= to && (value - from) % stride === 0;
  });
}

/** Does the five-field cron \`expression\` match \`date\` (minute, hour, day, month, weekday)? */
function cronMatches(expression, date) {
  const fields = expression.trim().split(/\s+/);
  const values = [date.getUTCMinutes(), date.getUTCHours(), date.getUTCDate(), date.getUTCMonth() + 1, date.getUTCDay()];
  const bounds = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
  return fields.length === 5 && fields.every((field, index) => fieldMatches(field, values[index], bounds[index][0], bounds[index][1]));
}

// ---- server -------------------------------------------------------------------

function toRequest(req, body) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
    else if (value !== undefined) headers.set(name, value);
  }
  const init = { method: req.method, headers };
  if (req.method !== 'GET' && req.method !== 'HEAD' && body.length) init.body = body;
  return new Request('http://' + (req.headers.host || 'localhost') + req.url, init);
}

async function respond(res, response, head) {
  const headers = {};
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') headers[name] = value;
  });
  const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(response.status, headers);
  if (!response.body || head) return res.end();
  const reader = response.body.getReader();
  res.on('close', () => reader.cancel().catch(() => undefined)); // error-logging: the client already hung up
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    res.write(value);
  }
  res.end();
}

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

/**
 * Start the server. \`mod\` is the Worker module's namespace (its default export
 * and its Durable Object classes); \`config\` is { bindings, crons, root, stateDir,
 * generateSecrets, runCrons }.
 */
export function serve({ mod, config }) {
  installWebSocketResponse();
  const worker = mod.default;
  const env = buildEnv({ bindings: config.bindings, dir: config.stateDir, root: config.root, getExports: () => mod, processEnv: process.env, generateSecrets: config.generateSecrets });
  globalThis.bfwcEnv = env;
  const pending = new Set();
  const context = () => ({
    waitUntil(promise) {
      const tracked = Promise.resolve(promise).catch((error) => console.error('waitUntil rejected: ' + (error && error.message)));
      pending.add(tracked);
      void tracked.finally(() => pending.delete(tracked));
    },
    passThroughOnException() {},
    props: {},
  });

  const scheduled = async (cron) => {
    if (typeof worker.scheduled !== 'function') return;
    await worker.scheduled({ cron, scheduledTime: Date.now(), type: 'scheduled' }, env, context());
  };

  const dispatch = async (request) => {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/__scheduled') {
      await scheduled(url.searchParams.get('cron') || '* * * * *');
      return new Response('Ran scheduled event');
    }
    return worker.fetch(request, env, context());
  };

  const server = http.createServer(async (req, res) => {
    try {
      await respond(res, await dispatch(toRequest(req, await readBody(req))), req.method === 'HEAD');
    } catch (error) {
      console.error('Worker error: ' + (error && error.stack ? error.stack : error));
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Internal Server Error');
    }
  });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const response = await dispatch(toRequest(req, Buffer.alloc(0)));
      if (response.webSocket && req.headers['sec-websocket-key']) return bridge(response.webSocket, req, socket, head);
      socket.write('HTTP/1.1 ' + (response.webSocket ? 400 : response.status) + ' ' + (response.statusText || 'Upgrade refused') + '\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      socket.end();
    } catch (error) {
      console.error('Worker error: ' + (error && error.stack ? error.stack : error));
      socket.write('HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      socket.end();
    }
  });

  if (config.runCrons && config.crons.length) {
    setInterval(() => {
      const now = new Date();
      for (const cron of config.crons) if (cronMatches(cron, now)) scheduled(cron).catch((error) => console.error('scheduled ' + cron + ' failed: ' + (error && error.message)));
    }, 60000);
  }

  server.listen(Number(process.env.PORT), () => console.log('Worker listening on port ' + process.env.PORT));
  return server;
}
`;
