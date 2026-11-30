/**
 * The in-memory byte pipe connections run over: an upgraded HTTP connection
 * (a WebSocket) and a raw TCP connection (`net.connect`) alike. Two connected
 * ends; bytes sent on one arrive, asynchronously and in order, on the other.
 *
 * Flow control is credit-based: a writer hears (`onConsumed`) how much of what
 * it sent the reader has consumed, so it can bound what it has in flight
 * (`net.Socket`'s `write()` returning false until `'drain'`). By default an end
 * credits what it receives as soon as it is delivered, so a reader that knows
 * nothing about flow control never stalls a writer. A reader that wants to
 * push back calls `manualFlowControl()` and then credits with `consumed` as it
 * really consumes — `net.Socket`, the database gateway, and every relay (which
 * forwards the far reader's credits) do. Relays that carry an end across a
 * process boundary forward both the bytes and the credits.
 */
import type { ByteChannel, ConnectionHandler } from './types.js';

/** Most bytes one end holds for a reader that has not attached yet; past it the channel is closed. */
export const MAX_BACKLOG_BYTES = 8 * 1024 * 1024;

export interface ChannelOptions {
  /** Bytes one end may hold for a missing reader (default {@link MAX_BACKLOG_BYTES}). */
  maxBacklogBytes?: number;
  /** Told when an end overflowed its backlog and the channel was closed (default: `console.error`). */
  onOverflow?(message: string): void;
}

class ChannelEnd implements ByteChannel {
  peer!: ChannelEnd;
  closed = false;
  /** This end's reader credits explicitly (`consumed`); otherwise deliveries are credited at once. */
  private manual = false;
  private readonly data = new Set<(data: Uint8Array) => void>();
  private readonly closes = new Set<() => void>();
  private readonly credits = new Set<(bytes: number) => void>();
  /**
   * What arrived while no data listener was attached (a socket's receive buffer): delivered,
   * in order, once one attaches. Anything arriving while it is non-empty or draining queues
   * behind it, so order holds across a reader that comes and goes.
   */
  private backlog: Uint8Array[] = [];
  private backlogBytes = 0;
  private draining = false;
  /** The far end hung up (`closeHeard`); listeners are told (`closeDelivered`) only once the backlog is drained. */
  private closeHeard = false;
  private closeDelivered = false;

  constructor(private readonly options: ChannelOptions = {}) {}

  send(data: Uint8Array): void {
    if (this.closed) return;
    const copy = new Uint8Array(data); // a copy (a Buffer's slice would be a view)
    queueMicrotask(() => {
      const peer = this.peer;
      if (peer.closed) return;
      peer.receive(copy);
    });
  }

  manualFlowControl(): void {
    this.manual = true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    // Delivered after any data already sent, like a FIN after the last segment.
    queueMicrotask(() => {
      if (this.peer.closed) return; // both hung up at once: neither needs telling
      this.peer.closed = true;
      this.peer.hearClose();
    });
  }

  private deliver(bytes: Uint8Array): void {
    for (const listener of [...this.data]) listener(bytes);
    if (!this.manual) this.consumed(bytes.byteLength);
  }

  private receive(bytes: Uint8Array): void {
    if (this.data.size && !this.draining && !this.backlog.length) return this.deliver(bytes);
    const limit = this.options.maxBacklogBytes ?? MAX_BACKLOG_BYTES;
    if (this.backlogBytes + bytes.byteLength > limit) {
      this.backlog = [];
      this.backlogBytes = 0;
      (this.options.onOverflow ?? ((m) => console.error(m)))(`byte channel: no reader for more than ${limit} bytes; closing the connection`);
      this.close();
      return;
    }
    this.backlog.push(bytes);
    this.backlogBytes += bytes.byteLength;
  }

  /** Hand the backlog to the listeners in order (a microtask after one attaches), then tell them about a hang-up that waited for it. */
  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    queueMicrotask(() => {
      while (this.backlog.length && this.data.size) {
        const bytes = this.backlog.shift()!;
        this.backlogBytes -= bytes.byteLength;
        this.deliver(bytes);
      }
      this.draining = false;
      this.deliverClose();
    });
  }

  private hearClose(): void {
    this.closeHeard = true;
    this.deliverClose();
  }

  /**
   * A hang-up is heard after the data sent before it. With bytes still held for a reader that
   * has not attached, it waits for one (the held bytes are not dropped); with none held it is
   * heard at once, even when no data listener ever attaches.
   */
  private deliverClose(): void {
    if (!this.closeHeard || this.closeDelivered || this.draining || this.backlog.length) return;
    this.closeDelivered = true;
    for (const listener of [...this.closes]) listener();
  }

  consumed(bytes: number): void {
    if (this.closed || bytes <= 0) return;
    queueMicrotask(() => {
      for (const listener of this.peer.credits) listener(bytes);
    });
  }

  onData(listener: (data: Uint8Array) => void): () => void {
    this.data.add(listener);
    if (this.backlog.length) this.drain();
    return () => this.data.delete(listener);
  }

  onClose(listener: () => void): () => void {
    this.closes.add(listener);
    if (this.closeDelivered) queueMicrotask(listener);
    return () => this.closes.delete(listener);
  }

  onConsumed(listener: (bytes: number) => void): () => void {
    this.credits.add(listener);
    return () => this.credits.delete(listener);
  }
}

/** Two connected ends: bytes sent on one arrive (asynchronously, in order) on the other. */
export function createChannelPair(options: ChannelOptions = {}): [ByteChannel, ByteChannel] {
  const a = new ChannelEnd(options);
  const b = new ChannelEnd(options);
  a.peer = b;
  b.peer = a;
  return [a, b];
}

/**
 * A server end for a port that serves HTTP but takes no raw connections: the
 * connection opens (port probes such as `wait-on tcp:` see the port as open),
 * and is closed as soon as the client sends anything — HTTP over a raw
 * connection is not bridged to the port's HTTP handler.
 */
function closeOnData(server: ByteChannel): void {
  server.onData(() => server.close());
}

/** Open a connection to a listener: hands it the server end (or the HTTP-only stand-in), returns the client end. */
export function acceptConnection(accept: ConnectionHandler | undefined): ByteChannel {
  const [client, server] = createChannelPair();
  (accept ?? closeOnData)(server);
  return client;
}

/**
 * A client end usable now whose far end is still being dialled (`System.upgrade`
 * is asynchronous, `connectWebSocket` wants its channel at once). Bytes sent
 * before the dial settles wait for it; nothing listening there (`undefined`, or a
 * failed dial) hangs up, which the client hears as a close.
 */
export function channelWhenDialled(dial: Promise<ByteChannel | undefined>): ByteChannel {
  const [client, near] = createChannelPair();
  const waiting: Uint8Array[] = [];
  const stopWaiting = near.onData((data) => waiting.push(data));
  void dial.then(
    (far) => {
      stopWaiting();
      if (!far) return near.close();
      if (near.closed) return far.close();
      for (const data of waiting) far.send(data);
      near.onData((data) => far.send(data));
      far.onData((data) => near.send(data));
      near.onClose(() => far.close());
      far.onClose(() => near.close());
    },
    () => near.close(),
  );
  return client;
}
