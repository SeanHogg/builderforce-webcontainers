/**
 * A container's network, over v86's user-mode TCP adapter: the page's connections go to the program's port, and the
 * program's go nowhere but the runtime ports it was given and, on port 80, the page's download relay.
 */
import { createChannelPair, type ByteChannel } from '@seanhogg/builderforce-webcontainers-core';
import { messageOf } from '../app/asyncHelpers.js';
import type { ContainerEgressRequest } from '../launcher/protocol.js';
import type { EgressAnswer } from './protocol.js';

/** The runtime's address as the container sees it (v86's default router). */
export const HOST_ADDRESS = '192.168.86.1';
export const GUEST_ADDRESS = '192.168.86.100';
/** v86's adapter answers this port itself, as HTTP; {@link connectNetwork} sends those requests to the page. */
export const EGRESS_PORT = 80;

/** Bytes queued towards the guest before the sender has to wait. */
const SEND_HIGH_WATER = 256 * 1024;
const DRAIN_CHECK_MS = 5;

/** v86 removes `content-length` from an answer, and `apt` rejects a body whose size it was not told; it travels under this name. */
const BODY_LENGTH = 'x-builderforce-length';

/** The part of v86's `TCPConnection` used here. It is not in its type declarations. */
export interface GuestConnection {
  /** The port on the runtime's side. */
  sport: number;
  psrc: Uint8Array;
  send_buffer: { length: number };
  on(event: 'data', listener: (data: Uint8Array) => void): void;
  on(event: 'connect' | 'shutdown' | 'close', listener: () => void): void;
  accept(): void;
  write(data: Uint8Array): void;
  close(): void;
}

export interface GuestAdapter {
  connect(port: number): GuestConnection;
  tcp_probe(port: number): Promise<boolean>;
  fetch(url: string, init: { method: string; headers: Headers }): Promise<Response>;
  form_response_head(status: number, reason: string, headers: Headers): Uint8Array;
}

/** The connection as a channel; closing either closes the other. */
function channelOf(connection: GuestConnection, { dialled }: { dialled: boolean }): ByteChannel {
  const [guest, page] = createChannelPair();
  guest.manualFlowControl();
  let owed = 0;
  let checking = false;
  const credit = () => {
    checking = false;
    if (owed === 0) return;
    if (!guest.closed && connection.send_buffer.length > SEND_HIGH_WATER) {
      checking = true;
      setTimeout(credit, DRAIN_CHECK_MS);
      return;
    }
    guest.consumed(owed);
    owed = 0;
  };
  const forward = () => {
    guest.onData((bytes) => {
      connection.write(bytes);
      owed += bytes.byteLength;
      if (!checking) credit();
    });
    guest.onClose(() => connection.close());
  };
  // v86 would send data written before the guest answered, and the guest resets such a connection.
  if (dialled) connection.on('connect', forward);
  else forward();
  // The guest's TCP window is v86's to manage, so what it sends is queued here rather than held back.
  connection.on('data', (bytes) => guest.send(bytes));
  connection.on('shutdown', () => {
    guest.close();
    connection.close();
  });
  connection.on('close', () => guest.close());
  return page;
}

export interface GuestNetworkOptions {
  outboundPorts: ReadonlySet<number>;
  /** The program dialled one of `outboundPorts`. */
  onOutbound(channel: ByteChannel, port: number): void;
  download(request: ContainerEgressRequest): Promise<EgressAnswer>;
}

export interface GuestNetwork {
  dial(port: number): ByteChannel;
  /** Whether the program listens on `port` yet. */
  listens(port: number): Promise<boolean>;
}

/** `onConnection` subscribes to v86's `tcp-connection` event: one per connection the guest opens, reset unless accepted at once. */
export function connectNetwork(adapter: GuestAdapter, onConnection: (listener: (connection: GuestConnection) => void) => void, options: GuestNetworkOptions): GuestNetwork {
  adapter.fetch = async (url, { method, headers }) => {
    if (method !== 'GET') return new Response('Only GET leaves a container.', { status: 405 });
    try {
      const { status, headers: answered, body } = await options.download({ url, headers: Object.fromEntries(headers) });
      const empty = status === 204 || status === 304;
      return new Response(empty ? null : (body as Uint8Array<ArrayBuffer>), { status, headers: { ...answered, [BODY_LENGTH]: String(body.byteLength) } });
    } catch (error) {
      return new Response(messageOf(error), { status: 502 });
    }
  };
  const responseHead = adapter.form_response_head.bind(adapter);
  adapter.form_response_head = (status, reason, headers) => {
    const length = headers.get(BODY_LENGTH);
    if (length === null) return responseHead(status, reason, headers);
    const sized = new Headers(headers);
    sized.delete(BODY_LENGTH);
    sized.set('content-length', length);
    return responseHead(status, reason, sized);
  };
  onConnection((connection) => {
    if (!options.outboundPorts.has(connection.sport) || connection.psrc.join('.') !== HOST_ADDRESS) return;
    connection.accept();
    options.onOutbound(channelOf(connection, { dialled: false }), connection.sport);
  });
  return {
    dial: (port) => channelOf(adapter.connect(port), { dialled: true }),
    listens: (port) => adapter.tcp_probe(port),
  };
}
