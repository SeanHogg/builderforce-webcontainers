/**
 * The client half of an HTTP upgrade (`http.request` with `Upgrade: websocket`,
 * which is what the `ws` package's client does): dial the server's `upgrade`
 * handler on loopback, read the reply head, and hand the program either the
 * upgraded socket (`101`) or the plain response (anything else), as Node's
 * `ClientRequest` does with its `'upgrade'` and `'response'` events. The
 * server half is server.ts / upgradeSocket.ts; the head parser is shared with
 * the page-side WebSocket client (system/httpHead.ts).
 *
 * Loopback only. `System` has one outbound route — `fetch`, which cannot carry
 * an upgrade — and this opens no other: a request for any other host is refused.
 */
import { Buffer } from '../buffer.js';
import { connectError } from '../net/socket.js';
import type { ByteChannel, HttpRequestData, System } from '../../system/types.js';
import { readResponseHead } from '../../system/httpHead.js';
import type { EventLoop } from '../loop.js';
import { isLocalHost } from './localHost.js';
import { IncomingMessage, type FakeSocket } from './messages.js';
import { UpgradeSocket } from './upgradeSocket.js';

interface UpgradeDeps {
  system: System;
  loop: EventLoop;
}

/** `Upgrade:` named and `Connection` asks for it — the request wants to leave HTTP. */
export function isUpgradeRequest(headers: Record<string, string>): boolean {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return !!lower.get('upgrade') && /\bupgrade\b/i.test(lower.get('connection') ?? '');
}

/** The upgraded connection to the server on `url`'s port; throws `ECONNREFUSED` for a non-local host or nothing listening. */
export async function openUpgrade(system: System, url: URL, request: HttpRequestData): Promise<{ channel: ByteChannel; port: number }> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || (url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80));
  if (!isLocalHost(host)) throw connectError('ECONNREFUSED', host, port, 'upgrade connections reach only localhost from the browser runtime');
  const channel = await system.upgrade(port, request);
  if (!channel) throw connectError('ECONNREFUSED', '127.0.0.1', port);
  return { channel, port };
}

export type UpgradeOutcome =
  | { upgraded: true; res: IncomingMessage; socket: UpgradeSocket; head: Buffer }
  | { upgraded: false; res: IncomingMessage };

/**
 * Dial and read the reply. `101`: the socket carries whatever follows the head
 * (`head` is what already arrived with it). Otherwise `res` is the response,
 * its body streaming until the server hangs up. A server that hangs up before
 * answering is `socket hang up`.
 */
export async function dialUpgrade(deps: UpgradeDeps, url: URL, request: HttpRequestData): Promise<UpgradeOutcome> {
  const { channel, port } = await openUpgrade(deps.system, url, request);
  const reply = await readResponseHead(channel);
  if (!reply) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  const upgraded = reply.status === 101;
  const socket = new UpgradeSocket(reply.channel, 0, () => deps.loop.hold());
  socket.remotePort = port;
  const res = new IncomingMessage(socket as unknown as FakeSocket);
  res.statusCode = reply.status;
  res.statusMessage = reply.statusText;
  res._setHeaders(reply.headers);
  if (upgraded) return { upgraded, res, socket, head: Buffer.from(reply.rest) };
  // A refusal (`ws`'s 'unexpected-response'): the body is what the socket reads, until the server hangs up.
  if (reply.rest.byteLength) res.push(Buffer.from(reply.rest));
  socket.on('data', (data: Uint8Array) => res.push(Buffer.from(data)));
  socket.on('end', () => res._complete());
  return { upgraded, res };
}
