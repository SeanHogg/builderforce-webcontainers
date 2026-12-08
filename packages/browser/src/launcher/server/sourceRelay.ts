/**
 * `POST /__bf/source`: the host's live-source read, on the page origin only.
 *
 * The page's CSP blocks third-party APIs, so a launcher plugin asks the host to GET one URL. The route sits behind
 * the launch-token check like `/__bf/ai`. The host's handler is the only thing that touches the network, and
 * {@link createGuardedSourceFetch} is the handler a host should use: https only, an allowlist of hosts the host
 * passes in (the launcher is never an open proxy), a response size cap, a timeout, no redirects, and no cookies
 * or credentials in either direction.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SourceFetchRequest, SourceFetchResponse } from '../../app/hostRelay.js';
import { MAX_SOURCE_REQUEST_BYTES, SOURCE_FETCH_DEFAULTS } from '../protocol.js';
import { readBoundedBody, sendText } from './httpResponses.js';
import { apiHeaders } from './previewHeaders.js';

/** Host-side read: performs the GET (see {@link createGuardedSourceFetch}); rejects with a reason the page may see. */
export type LauncherFetchSource = (request: SourceFetchRequest, signal: AbortSignal) => Promise<SourceFetchResponse>;

const MAX_URL_LENGTH = 2048;
const MAX_HEADERS = 16;
const MAX_HEADER_LENGTH = 512;
/** Headers that carry identity or reroute the request: never forwarded. */
const FORBIDDEN_HEADERS = new Set(['cookie', 'authorization', 'proxy-authorization', 'host', 'set-cookie', 'x-forwarded-for']);

/** The request an envelope describes, or the reason it is refused. */
export function parseSourceRequest(json: unknown): SourceFetchRequest | string {
  if (typeof json !== 'object' || json === null) return 'The request is not a JSON object.';
  const { url, headers } = json as Record<string, unknown>;
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL_LENGTH) return 'url is missing or too long.';
  if (headers === undefined) return { url };
  if (typeof headers !== 'object' || headers === null || Array.isArray(headers)) return 'headers must be an object of strings.';
  const entries = Object.entries(headers as Record<string, unknown>);
  if (entries.length > MAX_HEADERS) return 'too many headers.';
  const clean: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (typeof value !== 'string' || value.length > MAX_HEADER_LENGTH || name.length > MAX_HEADER_LENGTH) return 'headers must be an object of short strings.';
    if (FORBIDDEN_HEADERS.has(name.toLowerCase())) return `The ${name} header is not forwarded.`;
    clean[name] = value;
  }
  return { url, headers: clean };
}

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
  return Buffer.concat(chunks).toString('utf8');
}

/** The one place the launcher's source read is made safe; hosts (the VS Code extension) pass it their allowlist and nothing else. */
export function createGuardedSourceFetch(options: GuardedSourceFetchOptions): LauncherFetchSource {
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
      if (!FORBIDDEN_HEADERS.has(name.toLowerCase())) headers[name] = value;
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = (): void => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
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
      signal.removeEventListener('abort', onAbort);
    }
  };
}

function refuse(req: IncomingMessage, res: ServerResponse, status: number, message: string): void {
  sendText(req, res, status, apiHeaders('text/plain; charset=utf-8'), message);
}

export async function serveSourceRelay(req: IncomingMessage, res: ServerResponse, fetchSource: LauncherFetchSource): Promise<void> {
  if (req.method !== 'POST') return sendText(req, res, 405, { ...apiHeaders('text/plain; charset=utf-8'), Allow: 'POST' }, 'Method not allowed.');
  const raw = await readBoundedBody(req, MAX_SOURCE_REQUEST_BYTES);
  if (raw === null) return refuse(req, res, 413, 'The request is too large.');
  let parsed: SourceFetchRequest | string;
  try {
    parsed = parseSourceRequest(JSON.parse(raw.toString('utf8')));
  } catch {
    parsed = 'The request is not valid JSON.';
  }
  if (typeof parsed === 'string') return refuse(req, res, 400, parsed);

  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    const answer = await fetchSource(parsed, abort.signal);
    sendText(req, res, 200, apiHeaders('application/json; charset=utf-8'), JSON.stringify(answer));
  } catch (error) {
    refuse(req, res, 502, error instanceof Error ? error.message : 'The source read failed.');
  }
}
