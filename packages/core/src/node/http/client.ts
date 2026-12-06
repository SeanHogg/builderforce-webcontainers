/**
 * Outbound HTTP: `http.request`/`http.get` (ClientRequest → IncomingMessage) and
 * the `fetch` global a program sees. Requests to localhost reach this runtime's
 * own virtual servers (`loopback`); everything else goes through the browser's
 * fetch, so CORS applies — a public API without CORS headers is unreachable
 * from a browser page, and no shim can change that. Response bodies stream:
 * `res.on('data')` and `response.body` see chunks as the server writes them.
 */
import { Buffer } from '../buffer.js';
import type { EventLoop } from '../loop.js';
import type { HttpRequestData, System } from '../../system/types.js';
import { FakeSocket, IncomingMessage, OutgoingHeaders } from './messages.js';
import { isLocalHost } from './localHost.js';
import { dialUpgrade, isUpgradeRequest } from './upgradeRequest.js';

/** Headers a browser refuses to let script set; dropping them beats a TypeError. */
const FORBIDDEN = new Set(['host', 'connection', 'content-length', 'keep-alive', 'transfer-encoding', 'upgrade', 'expect', 'te', 'trailer', 'proxy-connection']);

export interface ClientDeps {
  system: System;
  loop: EventLoop;
}

interface RequestOptions {
  protocol?: string;
  host?: string;
  hostname?: string;
  port?: number | string;
  path?: string;
  method?: string;
  headers?: Record<string, string | number | string[]>;
  auth?: string;
  timeout?: number;
  signal?: AbortSignal;
}

function toOptions(input: unknown, extra: unknown, defaultProtocol: string): RequestOptions {
  let options: RequestOptions = {};
  if (typeof input === 'string' || input instanceof URL) {
    const url = new URL(String(input));
    options = { protocol: url.protocol, hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port, path: url.pathname + url.search, auth: url.username ? `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}` : undefined };
    if (extra && typeof extra === 'object') options = { ...options, ...(extra as RequestOptions) };
  } else if (input && typeof input === 'object') options = { ...(input as RequestOptions) };
  options.protocol ??= defaultProtocol;
  if (!options.hostname && options.host) {
    const [h, p] = options.host.split(':');
    options.hostname = h;
    options.port ??= p;
  }
  options.hostname ??= 'localhost';
  options.path ??= '/';
  options.method = (options.method ?? 'GET').toUpperCase();
  return options;
}

export { isLocalHost };

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => (out[key] = value));
  return out;
}

/** Perform a request against loopback or the network; returns a Fetch Response. */
export async function sendRequest(system: System, url: URL, request: HttpRequestData, signal?: AbortSignal): Promise<Response> {
  if (isLocalHost(url.hostname)) {
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    const reply = await system.loopback(port, request);
    if (!reply) throw Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${port}`), { code: 'ECONNREFUSED', errno: -111, syscall: 'connect', address: '127.0.0.1', port });
    const headers = new Headers();
    for (const [k, v] of Object.entries(reply.headers)) for (const item of Array.isArray(v) ? v : [v]) headers.append(k, String(item));
    const empty = reply.status === 204 || reply.status === 304 || request.method === 'HEAD';
    if (empty) void reply.body.cancel().catch(() => undefined);
    return new Response(empty ? null : reply.body, { status: reply.status, statusText: reply.statusText, headers });
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(request.headers)) if (!FORBIDDEN.has(k.toLowerCase())) headers[k] = v;
  const hasBody = request.body && request.method !== 'GET' && request.method !== 'HEAD';
  return system.fetch(url.href, { method: request.method, headers, body: hasBody ? (request.body as unknown as BodyInit) : undefined, signal });
}

export class ClientRequest extends OutgoingHeaders {
  method: string;
  path: string;
  host: string;
  protocol: string;
  aborted = false;
  reusedSocket = false;
  socket = new FakeSocket();
  connection = this.socket;
  private readonly chunks: Uint8Array[] = [];
  private readonly controller = new AbortController();
  private readonly options: RequestOptions;

  constructor(private readonly deps: ClientDeps, input: unknown, extra: unknown, callback: ((res: IncomingMessage) => void) | undefined, defaultProtocol: string) {
    // Not auto-destroyed on 'finish' (as in Node): the request body is done long before the
    // response streams in, and destroy() aborts the request — which would cut that response off.
    super({ decodeStrings: true, autoDestroy: false });
    if (typeof extra === 'function') [callback, extra] = [extra as typeof callback, undefined];
    this.options = toOptions(input, extra, defaultProtocol);
    this.method = this.options.method!;
    this.path = this.options.path!;
    this.host = this.options.hostname!;
    this.protocol = this.options.protocol!;
    for (const [k, v] of Object.entries(this.options.headers ?? {})) this.setHeader(k, v as string);
    if (this.options.auth && !this.hasHeader('authorization')) this.setHeader('authorization', `Basic ${Buffer.from(this.options.auth).toString('base64')}`);
    if (callback) this.once('response', callback);
    this.options.signal?.addEventListener('abort', () => this.destroy(Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' })));
  }

  override _write(chunk: Uint8Array, _encoding: string, callback: () => void): void {
    this.chunks.push(chunk);
    callback();
  }

  override _final(callback: () => void): void {
    this.headersSent = true;
    callback();
    void this.perform();
  }

  abort(): void {
    this.aborted = true;
    this.controller.abort();
    this.emit('abort');
    this.destroy();
  }

  override destroy(error?: Error | null): this {
    this.controller.abort();
    return super.destroy(error);
  }

  setNoDelay(): void {}
  setSocketKeepAlive(): void {}

  /** Push the body into `res` chunk by chunk; aborting the request hangs up on the server. */
  private async streamBody(response: Response, res: IncomingMessage): Promise<void> {
    const reader = response.body?.getReader();
    if (reader) {
      const stop = () => void reader.cancel().catch(() => undefined);
      this.controller.signal.addEventListener('abort', stop);
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done || this.controller.signal.aborted) break;
          this.deps.loop._run(() => res.push(Buffer.from(value.buffer as ArrayBuffer, value.byteOffset, value.byteLength)));
        }
      } catch (error) {
        if (this.controller.signal.aborted) return;
        this.deps.loop._run(() => {
          res.aborted = true;
          res.destroy(error as Error);
        });
        return;
      } finally {
        this.controller.signal.removeEventListener('abort', stop);
      }
    }
    if (this.controller.signal.aborted) return;
    this.deps.loop._run(() => res._complete());
  }

  /** `Upgrade:` request: `'upgrade'` with the socket on a `101`, otherwise `'response'` (what Node does; `ws` reports it as `unexpected-response`). */
  private async upgrade(url: URL, request: HttpRequestData): Promise<void> {
    const outcome = await dialUpgrade(this.deps, url, request);
    this.deps.loop._run(() => {
      if (this.aborted) return outcome.upgraded ? outcome.socket.destroy() : outcome.res.destroy();
      if (!outcome.upgraded) return void (this.emit('response', outcome.res) || outcome.res.resume());
      // Node destroys the socket when nothing listens for 'upgrade'.
      if (!this.listenerCount('upgrade')) return void outcome.socket.destroy();
      this.emit('upgrade', outcome.res, outcome.socket, outcome.head);
    });
  }

  private async perform(): Promise<void> {
    const release = this.deps.loop.hold();
    try {
      const port = this.options.port ? `:${this.options.port}` : '';
      const host = this.host.includes(':') ? `[${this.host}]` : this.host;
      const url = new URL(`${this.protocol}//${host}${port}${this.path}`);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(this.getHeaders())) headers[k] = Array.isArray(v) ? v.join(', ') : String(v);
      const body = this.chunks.length ? Buffer.concat(this.chunks) : null;
      if (isUpgradeRequest(headers)) return await this.upgrade(url, { method: this.method, url: this.path, headers, body });
      const response = await sendRequest(this.deps.system, url, { method: this.method, url: this.path, headers, body }, this.controller.signal);
      const res = new IncomingMessage(this.socket);
      res.statusCode = response.status;
      res.statusMessage = response.statusText;
      res._setHeaders(headersToRecord(response.headers));
      this.deps.loop._run(() => {
        if (!this.emit('response', res)) res.resume();
      });
      await this.streamBody(response, res);
    } catch (error) {
      if (!this.aborted) this.deps.loop._run(() => this.emit('error', error));
    } finally {
      release();
    }
  }
}

/** The `fetch` a program sees: loopback-aware and counted as pending work. */
export function createFetch(deps: ClientDeps): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const release = deps.loop.hold();
    try {
      const request = new Request(input instanceof URL ? input.href : input, init);
      const url = new URL(request.url);
      if (!isLocalHost(url.hostname)) {
        const response = await deps.system.fetch(url.href, init ?? (typeof input === 'object' && !(input instanceof URL) ? { method: request.method, headers: request.headers, body: request.body, signal: request.signal } : undefined));
        return holdWhileReading(response, () => deps.loop.hold());
      }
      const body = request.method === 'GET' || request.method === 'HEAD' ? null : new Uint8Array(await request.arrayBuffer());
      const response = await sendRequest(deps.system, url, { method: request.method, url: url.pathname + url.search, headers: headersToRecord(request.headers), body });
      return holdWhileReading(response, () => deps.loop.hold(), url.href);
    } finally {
      release();
    }
  };
}

/**
 * A response body streams in after its head (from a server in another process,
 * or from the network), so nothing else keeps this one alive while the program awaits the next chunk:
 * hold the loop for each pending read — and only then, so a body nobody reads
 * does not keep the process running.
 */
export function holdWhileReading(response: Response, hold: () => () => void, url?: string): Response {
  if (!response.body) return response;
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const release = hold();
        try {
          const { value, done } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (error) {
          controller.error(error);
        } finally {
          release();
        }
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
  // `highWaterMark: 0` is deliberate: a pull (and so a hold) happens only for a read someone asked for.
  // Any read-ahead would hold the loop for a body nobody consumes and keep the process running.
  const wrapped = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  return decorate(wrapped, { url: url ?? response.url, redirected: response.redirected, type: response.type }, hold);
}

interface ResponseOrigin {
  url: string;
  redirected: boolean;
  type: ResponseType;
}

/**
 * A wrapper must not forget where its response came from (`url`, `redirected`, `type` — redefinable, as
 * @mswjs's `setUrl` does), and reading the last chunk is not the end of consuming the body: the host
 * finishes `json()` / `text()` on a task of its own after the stream closes, so each read is held until it settles.
 * `clone()` goes through the same decoration.
 */
function decorate(target: Response, origin: ResponseOrigin, hold: () => () => void): Response {
  for (const key of ['url', 'redirected', 'type'] as const) Object.defineProperty(target, key, { configurable: true, writable: true, value: origin[key] });
  for (const method of BODY_METHODS) {
    const consume = (target as unknown as Record<string, (() => Promise<unknown>) | undefined>)[method];
    if (typeof consume !== 'function') continue;
    Object.defineProperty(target, method, {
      configurable: true,
      writable: true,
      value: () => {
        const release = hold();
        return consume.call(target).finally(release);
      },
    });
  }
  Object.defineProperty(target, 'clone', {
    configurable: true,
    writable: true,
    value: () => decorate(Response.prototype.clone.call(target), origin, hold),
  });
  return target;
}

const BODY_METHODS = ['arrayBuffer', 'blob', 'bytes', 'formData', 'json', 'text'] as const;
