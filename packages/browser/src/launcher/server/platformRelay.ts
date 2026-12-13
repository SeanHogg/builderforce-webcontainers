/**
 * `POST /__bf/platform`: one call to the platform API, made by the host with the signed-in session, on the page origin only.
 *
 * A launcher plugin reaches the platform's own services (an agent's memory) through the host, so the session never enters
 * the page. The route sits behind the launch-token check like `/__bf/ai`. The launcher is never an open proxy: the host's
 * handler is only ever asked for a path listed in `PLATFORM_RELAY_ROUTES`, by one of that route's methods, with a bounded
 * JSON body; anything else is refused before the handler runs.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PlatformFetchRequest, PlatformFetchResponse } from '../../app/hostRelay.js';
import { MAX_PLATFORM_REQUEST_BYTES } from '../protocol.js';
import { readBoundedBody, sendText } from './httpResponses.js';
import { apiHeaders } from './previewHeaders.js';

/** Host-side call: performs the request with the session; rejects with a reason the page may see. */
export type LauncherPlatformFetch = (request: PlatformFetchRequest, signal: AbortSignal) => Promise<PlatformFetchResponse>;

/** One platform route the launcher relays: the exact path (no query) and the methods it may be called with. */
export interface PlatformRelayRoute {
  prefix: string;
  methods: readonly ('GET' | 'POST' | 'PUT' | 'DELETE')[];
}

/** The platform routes the launcher relays — DATA: a new platform service is added here, nowhere else. */
export const PLATFORM_RELAY_ROUTES: readonly PlatformRelayRoute[] = [
  { prefix: '/api/workforce/memory', methods: ['GET', 'POST', 'DELETE'] },
  // A workforce agent's granted `canvas.*` tool on a board's persisted graph (WC-G022): the board id is in the body, so the path stays exact.
  { prefix: '/api/workforce/canvas-tool', methods: ['POST'] },
];
export const WORKFORCE_STATE_RELAY_ROUTES: readonly PlatformRelayRoute[] = [
  { prefix: '/api/workforce/checkpoint', methods: ['GET', 'PUT'] },
  { prefix: '/api/workforce/inbox', methods: ['GET', 'POST'] },
  { prefix: '/api/workforce/inbox/cursor', methods: ['PUT'] },
];
const scopedRoutes = [...PLATFORM_RELAY_ROUTES, ...WORKFORCE_STATE_RELAY_ROUTES];
// A 2 MiB checkpoint is JSON text inside the launcher's JSON envelope.
const MAX_STATE_ENVELOPE_BYTES = 5 * 1024 * 1024;
const MAX_PATH_LENGTH = 2048;

/** The request an envelope describes, or the reason it is refused. */
export function parsePlatformRequest(json: unknown, routes: readonly PlatformRelayRoute[] = PLATFORM_RELAY_ROUTES): PlatformFetchRequest | string {
  if (typeof json !== 'object' || json === null) return 'The request is not a JSON object.';
  const { path, method, body } = json as Record<string, unknown>;
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_PATH_LENGTH) return 'path is missing or too long.';
  const [base] = path.split('?');
  const route = !path.startsWith('/') || path.startsWith('//') || path.includes('..') ? undefined : routes.find((entry) => entry.prefix === base);
  if (!route) return 'That path is not relayed.';
  const verb = typeof method === 'string' ? method.toUpperCase() : 'GET';
  if (!(route.methods as readonly string[]).includes(verb)) return 'That method is not relayed.';
  if (body !== undefined && typeof body !== 'string') return 'body must be a JSON text.';
  return { path, method: verb, ...(body !== undefined ? { body } : {}) };
}

/** The trusted launch selects the platform application. Only its state can use the additional relay routes. */
export function parseLaunchPlatformRequest(envelope: unknown, applicationId?: string): PlatformFetchRequest | string {
  const parsed = parsePlatformRequest(envelope, applicationId ? scopedRoutes : PLATFORM_RELAY_ROUTES);
  if (typeof parsed === 'string') return parsed;
  const { pathname: path, searchParams } = new URL(parsed.path, 'http://localhost');
  if (!WORKFORCE_STATE_RELAY_ROUTES.some((route) => route.prefix === path)) return parsed;
  const fromQuery = parsed.method === 'GET' || path === '/api/workforce/checkpoint';
  if (fromQuery) {
    const ids = searchParams.getAll('applicationId');
    if (ids.length === 1 && ids[0] === applicationId) return parsed;
  } else if (parsed.body) {
    try {
      if (JSON.parse(parsed.body)?.applicationId === applicationId) return parsed;
    } catch (error) {
      return `Invalid workforce state JSON: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return 'The workforce request must name the application selected by the host.';
}

function refuse(req: IncomingMessage, res: ServerResponse, status: number, message: string): void {
  sendText(req, res, status, apiHeaders('text/plain; charset=utf-8'), message);
}

export async function servePlatformRelay(req: IncomingMessage, res: ServerResponse, platformFetch: LauncherPlatformFetch, applicationId?: string): Promise<void> {
  if (req.method !== 'POST') return sendText(req, res, 405, { ...apiHeaders('text/plain; charset=utf-8'), Allow: 'POST' }, 'Method not allowed.');
  const raw = await readBoundedBody(req, applicationId ? MAX_STATE_ENVELOPE_BYTES : MAX_PLATFORM_REQUEST_BYTES);
  if (raw === null) return refuse(req, res, 413, 'The request is too large.');
  let parsed: PlatformFetchRequest | string;
  try {
    parsed = parseLaunchPlatformRequest(JSON.parse(raw.toString('utf8')), applicationId);
  } catch (error) {
    parsed = `Invalid platform request JSON: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (typeof parsed === 'string') return refuse(req, res, 400, parsed);

  if (raw.length > MAX_PLATFORM_REQUEST_BYTES && !WORKFORCE_STATE_RELAY_ROUTES.some((route) => route.prefix === parsed.path.split('?')[0])) {
    return refuse(req, res, 413, 'The request is too large.');
  }
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    const answer = await platformFetch(parsed, abort.signal);
    sendText(req, res, 200, apiHeaders('application/json; charset=utf-8'), JSON.stringify(answer));
  } catch (error) {
    refuse(req, res, 502, error instanceof Error ? error.message : 'The platform call failed.');
  }
}
