/**
 * The launcher's container API, behind the launch-token check of `pageRoutes.ts`: an image's description, its layers, the
 * Linux system's files, and the one way out of a container (`GET` from the package mirrors and the manifest's `egress`).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CONTAINER_PATHS, MAX_SOURCE_REQUEST_BYTES, type ContainerEgressRequest } from '../protocol.js';
import { DownloadRefusedError, type GuardedDownload } from './guardedDownload.js';
import { readBoundedBody, send, sendText } from './httpResponses.js';
import { hostMatches, ImageRefusedError, type ImageRegistry } from './imageRegistry.js';
import { isBootFile, readBootFile } from './linuxBundle.js';
import { apiHeaders } from './previewHeaders.js';

/** Where Alpine's and Debian's package managers download from. */
const PACKAGE_MIRRORS: readonly string[] = ['dl-cdn.alpinelinux.org', 'deb.debian.org', 'security.debian.org', 'cdn-fastly.deb.debian.org'];
const MAX_EGRESS_BYTES = 256 * 1024 * 1024;
const EGRESS_TIMEOUT_MS = 5 * 60_000;
const FORWARDED_REQUEST_HEADERS: readonly string[] = ['accept', 'range', 'if-modified-since', 'if-none-match'];
const FORWARDED_RESPONSE_HEADERS: readonly string[] = ['content-type', 'content-range', 'last-modified', 'etag'];
const HTTPS_ORIGIN = /^https:\/\/([^/:]+)$/;

export interface ContainerRouteContext {
  registry: ImageRegistry;
  /** The Linux image's directory; null when it is not installed. */
  linuxDir: string | null;
  download: GuardedDownload;
  /** The manifest's accepted `egress`. */
  egress(): readonly string[];
}

const TEXT = apiHeaders('text/plain; charset=utf-8');
const BYTES = apiHeaders('application/octet-stream');

/** The address a container asked for over plain http, upgraded to https; a string is why it is refused. */
function egressRequest(json: unknown): { url: string; headers: Record<string, string> } | string {
  const { url, headers = {} } = (typeof json === 'object' && json !== null ? json : {}) as Partial<ContainerEgressRequest>;
  if (typeof url !== 'string' || !URL.canParse(url) || typeof headers !== 'object' || headers === null) return 'The request is not valid.';
  const target = new URL(url);
  if (target.protocol === 'http:') target.protocol = 'https:';
  const forwarded = Object.entries(headers).filter(([name, value]) => typeof value === 'string' && FORWARDED_REQUEST_HEADERS.includes(name.toLowerCase()));
  return { url: target.href, headers: Object.fromEntries(forwarded) };
}

function parseJson(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    // error-logging: the caller answers 400 for anything that is not a request.
    return undefined;
  }
}

async function serveEgress(req: IncomingMessage, res: ServerResponse, context: ContainerRouteContext, signal: AbortSignal): Promise<void> {
  if (req.method !== 'POST') return sendText(req, res, 405, { ...TEXT, Allow: 'POST' }, 'Method not allowed.');
  const raw = await readBoundedBody(req, MAX_SOURCE_REQUEST_BYTES);
  if (raw === null) return sendText(req, res, 413, TEXT, 'The request is too large.');
  const request = egressRequest(parseJson(raw));
  if (typeof request === 'string') return sendText(req, res, 400, TEXT, request);
  const allowed = [...PACKAGE_MIRRORS, ...context.egress().flatMap((origin) => HTTPS_ORIGIN.exec(origin)?.[1] ?? [])];
  const answer = await context.download({ ...request, allowsHost: (host) => allowed.some((pattern) => hostMatches(host, pattern)), maxBytes: MAX_EGRESS_BYTES, timeoutMs: EGRESS_TIMEOUT_MS, signal });
  const headers = Object.fromEntries(FORWARDED_RESPONSE_HEADERS.flatMap((name) => (answer.headers.has(name) ? [[name, answer.headers.get(name)!]] : [])));
  // `apiHeaders` is spread last: a container's download never decides how the page's origin treats it.
  send(req, res, answer.status, { ...headers, ...BYTES }, answer.body);
}

/** Serves the request when it is a container path; false when it is not. */
export async function serveContainerApi(req: IncomingMessage, res: ServerResponse, url: URL, context: ContainerRouteContext): Promise<boolean> {
  if (!(Object.values(CONTAINER_PATHS) as string[]).includes(url.pathname)) return false;
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    if (url.pathname === CONTAINER_PATHS.egress) await serveEgress(req, res, context, abort.signal);
    else if (req.method !== 'GET') sendText(req, res, 405, { ...TEXT, Allow: 'GET' }, 'Method not allowed.');
    else if (url.pathname === CONTAINER_PATHS.boot) {
      const name = url.searchParams.get('file');
      const file = isBootFile(name) && context.linuxDir ? await readBootFile(context.linuxDir, name) : null;
      if (file) send(req, res, 200, BYTES, file);
      else sendText(req, res, 404, TEXT, 'Not found.');
    } else {
      const name = url.searchParams.get('ref') ?? '';
      // The registry work is shared between services and kept for the next start, so one closed request does not cancel it.
      if (url.pathname === CONTAINER_PATHS.resolve) send(req, res, 200, apiHeaders('application/json; charset=utf-8'), JSON.stringify(await context.registry.resolve(name)));
      else send(req, res, 200, BYTES, Buffer.from(await context.registry.layer(name, url.searchParams.get('digest') ?? '')));
    }
  } catch (error) {
    const refused = error instanceof ImageRefusedError || error instanceof DownloadRefusedError;
    if (!refused) console.error(`[bfwc-launch] ${url.pathname}:`, error);
    if (!res.headersSent) sendText(req, res, refused ? 403 : 502, TEXT, refused ? error.message : 'The download failed. Check the network connection.');
  }
  return true;
}
