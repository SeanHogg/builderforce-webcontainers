/**
 * Node's global `WebSocket` (the WHATWG API Node 22 ships) for a program,
 * dialling servers in this runtime. The RFC 6455 handshake and framing are the
 * ones the page-side client uses (system/webSocketClient.ts, over
 * system/webSocketFrames.ts); this adds the DOM-shaped class around them.
 *
 * Loopback only, like `net.connect` and `http.request` upgrades: a `ws://` URL
 * naming any other host fails with an `error` then a `close` (1006) event.
 * `System` has no outbound WebSocket route and this does not open one.
 */
import { channelWhenDialled } from '../../system/byteChannel.js';
import { connectWebSocket, type WebSocketConnection } from '../../system/webSocketClient.js';
import type { ClientDeps } from './client.js';
import { isLocalHost } from './localHost.js';
import { hostQueueMicrotask } from '../../hostScheduling.js';

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;
const EVENT_HANDLERS = ['open', 'message', 'error', 'close'] as const;

const domError = (message: string, name: string) => new DOMException(message, name);

function parseUrl(input: string | URL): URL {
  let url: URL;
  try {
    url = new URL(String(input));
  } catch {
    throw domError(`Invalid URL: ${String(input)}`, 'SyntaxError');
  }
  if (url.hash) throw domError('Fragments are not allowed in a WebSocket URL', 'SyntaxError');
  if (!/^(?:wss?|https?):$/.test(url.protocol)) throw domError(`Expected a ws: or wss: protocol, got ${url.protocol}`, 'SyntaxError');
  return url;
}

function parseProtocols(input: unknown): string[] {
  const list = input === undefined ? [] : typeof input === 'string' ? [input] : Array.isArray(input) ? input.map(String) : input && typeof input === 'object' && 'protocols' in input ? parseProtocols((input as { protocols?: unknown }).protocols) : [String(input)];
  if (new Set(list).size !== list.length) throw domError('Protocols must not contain duplicates', 'SyntaxError');
  return list;
}

export function createWebSocketClass(deps: ClientDeps): typeof WebSocket {
  class NodeWebSocket extends EventTarget {
    static readonly CONNECTING = CONNECTING;
    static readonly OPEN = OPEN;
    static readonly CLOSING = CLOSING;
    static readonly CLOSED = CLOSED;
    readonly CONNECTING = CONNECTING;
    readonly OPEN = OPEN;
    readonly CLOSING = CLOSING;
    readonly CLOSED = CLOSED;
    readonly url: string;
    readonly extensions = '';
    binaryType: 'blob' | 'arraybuffer' = 'blob';
    bufferedAmount = 0;
    protocol = '';
    private state = CONNECTING;
    private connection?: WebSocketConnection;
    private release?: () => void;
    private readonly handlers: Partial<Record<(typeof EVENT_HANDLERS)[number], EventListener | null>> = {};

    constructor(url: string | URL, protocols?: unknown) {
      super();
      const target = parseUrl(url);
      const requested = parseProtocols(protocols);
      this.url = target.href;
      this.release = deps.loop.hold();
      const host = target.hostname.replace(/^\[|\]$/g, '');
      if (!isLocalHost(host)) {
        hostQueueMicrotask(() => deps.loop._run(() => this.finish({ code: 1006, reason: '', wasClean: false })));
        return;
      }
      const port = Number(target.port || (target.protocol === 'wss:' || target.protocol === 'https:' ? 443 : 80));
      const path = (target.pathname || '/') + target.search;
      const headers = protocols && typeof protocols === 'object' && !Array.isArray(protocols) ? ((protocols as { headers?: Record<string, string> }).headers ?? {}) : {};
      const connection = (this.connection = connectWebSocket((request) => channelWhenDialled(deps.system.upgrade(port, { ...request, headers: { ...request.headers, host: target.host } })), { path, protocols: requested, headers }));
      connection.onOpen(({ protocol }) =>
        deps.loop._run(() => {
          this.state = OPEN;
          this.protocol = protocol;
          this.dispatchEvent(new Event('open'));
        }),
      );
      connection.onMessage((data) =>
        deps.loop._run(() => {
          if (this.state === OPEN || this.state === CLOSING) this.dispatchEvent(Object.assign(new Event('message'), { data: this.messageData(data), origin: target.origin, lastEventId: '', source: null, ports: [] }));
        }),
      );
      connection.onClose((info) => deps.loop._run(() => this.finish(info)));
    }

    get readyState(): number {
      return this.state;
    }

    send(data: unknown): void {
      if (this.state === CONNECTING) throw domError('Sent before connected', 'InvalidStateError');
      if (this.state !== OPEN) return;
      if (typeof data === 'string') return this.connection?.send(data);
      if (data instanceof ArrayBuffer) return this.connection?.send(new Uint8Array(data));
      if (ArrayBuffer.isView(data)) return this.connection?.send(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      if (typeof Blob !== 'undefined' && data instanceof Blob) return void data.arrayBuffer().then((bytes) => this.connection?.send(new Uint8Array(bytes)));
      this.connection?.send(String(data));
    }

    close(code?: number, reason?: string): void {
      if (code !== undefined && code !== 1000 && !(code >= 3000 && code <= 4999)) throw domError(`Invalid close code ${code}`, 'InvalidAccessError');
      if (reason !== undefined && new TextEncoder().encode(reason).byteLength > 123) throw domError('The close reason must be at most 123 bytes', 'SyntaxError');
      if (this.state === CLOSING || this.state === CLOSED) return;
      this.state = CLOSING;
      this.connection?.close(code, reason);
    }

    private messageData(data: string | Uint8Array): unknown {
      if (typeof data === 'string') return data;
      const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
      return this.binaryType === 'arraybuffer' ? bytes : new Blob([bytes]);
    }

    /** Closed: a connection that never opened reports `error` first, then every one a `close`. */
    private finish(info: { code: number; reason: string; wasClean: boolean }): void {
      if (this.state === CLOSED) return;
      const neverOpened = this.state === CONNECTING;
      this.state = CLOSED;
      this.release?.();
      this.release = undefined;
      if (neverOpened && !info.wasClean) this.dispatchEvent(new Event('error'));
      this.dispatchEvent(Object.assign(new Event('close'), info));
    }

    static {
      for (const name of EVENT_HANDLERS) {
        Object.defineProperty(NodeWebSocket.prototype, `on${name}`, {
          configurable: true,
          enumerable: true,
          get(this: NodeWebSocket) {
            return this.handlers[name] ?? null;
          },
          set(this: NodeWebSocket, listener: EventListener | null) {
            const previous = this.handlers[name];
            if (previous) this.removeEventListener(name, previous);
            this.handlers[name] = typeof listener === 'function' ? listener : null;
            if (typeof listener === 'function') this.addEventListener(name, listener);
          },
        });
      }
    }
  }
  return NodeWebSocket as unknown as typeof WebSocket;
}
