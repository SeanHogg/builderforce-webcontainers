/**
 * What an application origin (`<key>.localhost:<port>`) answers beside the runtime's own files
 * (`previewRoutes.ts`): the same-origin ingress proxies (`ingressProxy.ts`) and, on the static
 * site's own origin, the project's files (`staticSite.ts`). Never the relay origin, and never a
 * runtime path (`/__bfwc/…`). Returns true when it answered.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PREVIEW_SCRIPT_PREFIX } from '../protocol.js';
import type { LauncherHosts } from './hosts.js';
import { send, sendText } from './httpResponses.js';
import { matchProxy, serveIngress, type ResolvedProxy } from './ingressProxy.js';
import type { HeaderSet } from './previewHeaders.js';
import type { StaticSite } from './staticSite.js';

export interface AppOriginContext {
  hosts: LauncherHosts;
  /** The proxies in force now (they follow the manifest's edits). */
  proxies?: () => readonly ResolvedProxy[];
  /** The no-manifest static site; absent when the launcher does not serve one. */
  staticSite?: StaticSite;
}

const header = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);

export async function serveAppOrigin(req: IncomingMessage, res: ServerResponse, url: URL, host: string, context: AppOriginContext, documentHeaders: HeaderSet): Promise<boolean> {
  const origin = context.hosts.classify(host);
  if (origin?.kind !== 'app' || url.pathname.startsWith(PREVIEW_SCRIPT_PREFIX)) return false;
  const proxy = context.proxies ? matchProxy(context.proxies(), url.pathname) : undefined;
  if (proxy) {
    serveIngress(req, res, url, proxy, `${context.hosts.scheme}://${host}`, documentHeaders);
    return true;
  }
  if (context.staticSite && origin.key === context.staticSite.key) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(req, res, 405, { ...documentHeaders, Allow: 'GET, HEAD' }, 'Method not allowed.');
      return true;
    }
    const answer = await context.staticSite.read(url.pathname, { site: header(req.headers['sec-fetch-site']), dest: header(req.headers['sec-fetch-dest']) });
    if (answer.status === 200) send(req, res, 200, { ...documentHeaders, 'Content-Type': answer.contentType, 'Cache-Control': 'no-cache' }, Buffer.from(answer.body));
    else sendText(req, res, answer.status, documentHeaders, answer.status === 403 ? 'Not allowed.' : 'Not found.');
    return true;
  }
  return false;
}
