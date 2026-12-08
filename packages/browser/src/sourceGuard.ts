/**
 * `@seanhogg/builderforce-webcontainers/source-guard` — THE one policy for a read-only live-source GET, shared by every
 * host that performs one: the launcher's Node handler (`createGuardedSourceFetch`, `./launcher/server`) and a page that may
 * call `fetch` itself (the web Studio's browser run). Pure and browser-safe: no `node:*`, no `Buffer`, no DOM beyond
 * `fetch`/`TextDecoder`/`AbortController`.
 *
 * The policy: https only, no credentials in the URL, no port, an EXACT host from the host's allowlist (never an open
 * proxy), only an `Accept` request header, a response size cap, a timeout, no followed redirect, and no cookies or
 * credentials in either direction.
 */
import type { SourceFetchRequest, SourceFetchResponse } from './app/hostRelay.js';

/** The default cap on one source answer's body, and its timeout; a host may set tighter ones. */
export const SOURCE_FETCH_DEFAULTS = { maxBytes: 2 * 1024 * 1024, timeoutMs: 10_000 } as const;

/** The only request header a source read forwards: everything else (identity, routing) is refused. */
export const SOURCE_FORWARDED_HEADER = 'accept';

export interface GuardedSourceFetchOptions {
  /** Exact hostnames (lower-case, no port) the host allows; a function is read per request, so it follows the manifest's edits. */
  allowedHosts: readonly string[] | (() => readonly string[]);
  /** Defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Body cap in bytes (default 2 MB). */
  maxBytes?: number;
  /** Whole-request timeout in milliseconds (default 10 s). */
  timeoutMs?: number;
}

export type GuardedSourceFetch = (request: SourceFetchRequest, signal?: AbortSignal) => Promise<SourceFetchResponse>;

/** Wait for `body` as text, refusing it once it passes `maxBytes` (cancelling the stream so nothing more is read). */
async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined); // error-logging: the answer is refused below; the cancel failing changes nothing
    throw new Error(`The source answer is larger than ${maxBytes} bytes.`);
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined); // error-logging: the answer is refused below; the cancel failing changes nothing
      throw new Error(`The source answer is larger than ${maxBytes} bytes.`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** The one place a source read is made safe; hosts pass it their allowlist and nothing else. */
export function createSourceGuard(options: GuardedSourceFetchOptions): GuardedSourceFetch {
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const maxBytes = options.maxBytes ?? SOURCE_FETCH_DEFAULTS.maxBytes;
  const timeoutMs = options.timeoutMs ?? SOURCE_FETCH_DEFAULTS.timeoutMs;
  return async (request, signal) => {
    let target: URL;
    try {
      target = new URL(request.url);
    } catch {
      throw new Error('The source URL is not valid.');
    }
    if (target.protocol !== 'https:') throw new Error('Only https sources are allowed.');
    if (target.username || target.password) throw new Error('A source URL may not carry credentials.');
    if (target.port !== '') throw new Error('A source URL may not name a port.');
    const allowed = typeof options.allowedHosts === 'function' ? options.allowedHosts() : options.allowedHosts;
    if (!allowed.some((host) => host.toLowerCase() === target.hostname)) throw new Error(`The host ${target.hostname} is not an allowed source.`);

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers ?? {})) {
      if (name.toLowerCase() === SOURCE_FORWARDED_HEADER) headers[name] = value;
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = (): void => controller.abort();
    // A signal that was already aborted never fires `abort` again: carry its state across before the listener.
    if (signal?.aborted) controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await fetchImpl(target.href, { method: 'GET', headers, redirect: 'manual', credentials: 'omit', signal: controller.signal });
      const body = response.status >= 300 && response.status < 400 ? '' : await readCapped(response, maxBytes);
      const contentType = response.headers.get('content-type');
      return { status: response.status, body, ...(contentType ? { contentType } : {}) };
    } catch (error) {
      if (timedOut) throw new Error(`The source did not answer within ${timeoutMs} ms.`);
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  };
}
