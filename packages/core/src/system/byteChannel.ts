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
import { hostQueueMicrotask } from '../hostScheduling.js';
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
  private backlog: Array<{ bytes: Uint8Array; credited: boolean }> = [];
  private backlogBytes = 0;
  /** Backlogged bytes the writer was already credited for before this end went manual; `consumed` pays this down first. */
  private precredited = 0;
  private draining = false;
  /** The far end hung up (`closeHeard`); listeners are told (`closeDelivered`) only once the backlog is drained. */
  private closeHeard = false;
  private closeDelivered = false;

  constructor(private readonly options: ChannelOptions = {}) {}

  send(data: Uint8Array): void {
    if (this.closed) return;
    const copy = new Uint8Array(data); // a copy (a Buffer's slice would be a view)
    hostQueueMicrotask(() => {
      const peer = this.peer;
      if (peer.closed) return;
      peer.receive(copy);
    });
  }

  manualFlowControl(): void {
    if (this.manual) return;
    this.manual = true;
    // Bytes already backlogged were credited when taken in; the reader's own `consumed` for them must not credit again.
    this.precredited = this.backlog.reduce((sum, entry) => sum + (entry.credited ? entry.bytes.byteLength : 0), 0);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    // Delivered after any data already sent, like a FIN after the last segment.
    hostQueueMicrotask(() => {
      if (this.peer.closed) return; // both hung up at once: neither needs telling
      this.peer.closed = true;
      this.peer.hearClose();
    });
  }

  private deliver(bytes: Uint8Array, credited = false): void {
    for (const listener of [...this.data]) listener(bytes);
    if (!this.manual && !credited) this.consumed(bytes.byteLength);
  }

  private receive(bytes: Uint8Array): void {
    if (this.data.size && !this.draining && !this.backlog.length) return this.deliver(bytes);
    const limit = this.options.maxBacklogBytes ?? MAX_BACKLOG_BYTES;
    if (this.backlogBytes + bytes.byteLength > limit) {
      this.backlog = [];
      this.backlogBytes = 0;
      this.precredited = 0;
      (this.options.onOverflow ?? ((m) => console.error(m)))(`byte channel: no reader for more than ${limit} bytes; closing the connection`);
      this.close();
      return;
    }
    // Deliberate trade-off: an end with no reader yet acknowledges bytes into its backlog (like a
    // socket receive buffer), so a writer is not stalled by a late reader. Past the cap the channel
    // closes via onOverflow rather than silently dropping data.
    const credited = !this.manual;
    if (credited) this.consumed(bytes.byteLength);
    this.backlog.push({ bytes, credited });
    this.backlogBytes += bytes.byteLength;
  }

  /** Hand the backlog to the listeners in order (a microtask after one attaches), then tell them about a hang-up that waited for it. */
  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    hostQueueMicrotask(() => {
      while (this.backlog.length && this.data.size) {
        const { bytes, credited } = this.backlog.shift()!;
        this.backlogBytes -= bytes.byteLength;
        this.deliver(bytes, credited);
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
    if (bytes > 0 && this.precredited > 0) {
      const paid = Math.min(bytes, this.precredited);
      this.precredited -= paid;
      bytes -= paid;
    }
    if (this.closed || bytes <= 0) return;
    hostQueueMicrotask(() => {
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
    if (this.closeDelivered) hostQueueMicrotask(listener);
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

/** Pipe two connections into each other: bytes, credits and hang-ups, so a slow reader on one side slows the writer on the other. */
export function joinChannels(a: ByteChannel, b: ByteChannel): void {
  for (const [from, to] of [[a, b], [b, a]] as const) {
    from.manualFlowControl();
    from.onData((data) => to.send(data));
    to.onConsumed((bytes) => from.consumed(bytes));
    from.onClose(() => to.close());
  }
}
