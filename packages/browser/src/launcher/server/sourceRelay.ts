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
import { createSourceGuard, SOURCE_FORWARDED_HEADER, type GuardedSourceFetchOptions } from '../../sourceGuard.js';
import { MAX_SOURCE_REQUEST_BYTES } from '../protocol.js';
import { readBoundedBody, sendText } from './httpResponses.js';
import { apiHeaders } from './previewHeaders.js';

export type { GuardedSourceFetchOptions };

/** Host-side read: performs the GET (see {@link createGuardedSourceFetch}); rejects with a reason the page may see. */
export type LauncherFetchSource = (request: SourceFetchRequest, signal: AbortSignal) => Promise<SourceFetchResponse>;

const MAX_URL_LENGTH = 2048;
const MAX_HEADER_LENGTH = 512;

/** The request an envelope describes, or the reason it is refused. */
export function parseSourceRequest(json: unknown): SourceFetchRequest | string {
  if (typeof json !== 'object' || json === null) return 'The request is not a JSON object.';
  const { url, headers } = json as Record<string, unknown>;
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL_LENGTH) return 'url is missing or too long.';
  if (headers === undefined) return { url };
  if (typeof headers !== 'object' || headers === null || Array.isArray(headers)) return 'headers must be an object of strings.';
  const clean: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
    if (typeof value !== 'string' || value.length > MAX_HEADER_LENGTH || name.length > MAX_HEADER_LENGTH) return 'headers must be an object of short strings.';
    // Only `Accept` is forwarded: any other header (identity, routing, anything custom) is refused, not silently dropped.
    if (name.toLowerCase() !== SOURCE_FORWARDED_HEADER) return `The ${name} header is not forwarded; only Accept is.`;
    clean[name] = value;
  }
  return { url, headers: clean };
}

/** The one place the launcher's source read is made safe (the policy lives in `sourceGuard`, shared with the page hosts); hosts pass it their allowlist and nothing else. */
export function createGuardedSourceFetch(options: GuardedSourceFetchOptions): LauncherFetchSource {
  return createSourceGuard(options);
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
