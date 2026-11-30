/**
 * The same-origin `/api` proxy (manifest `ingress.proxies`, launcher option `ingress`): an
 * application on its own `<key>.localhost` origin calls a service that runs on the HOST
 * (`fetch('/api/…')`) and the launcher forwards it. The launcher is a local server, so this is
 * an SSRF surface and is held to three rules:
 *
 * - Targets are loopback (`localhost`, `127.0.0.0/8`, `::1`) unless the HOST names others in
 *   `allowedHosts` (a launcher option; a manifest cannot open one). The launcher's own port is
 *   never a target (no loop).
 * - Only the application's own origin may call it: `Sec-Fetch-Site: same-origin` and, when sent,
 *   an `Origin` equal to the request's own origin. A page on another site or origin is refused.
 *   (The launch token is not used here: it stays in the launcher page; project code never holds it.)
 * - Hop-by-hop headers never cross either way, the launch token never leaves, and a `Location`
 *   naming the target is rewritten to the proxied path.
 */
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { ingressTargetUrl, type IngressProxy } from '@seanhogg/builderforce-webcontainers-core/manifest';
import { LAUNCH_TOKEN_HEADER } from '../protocol.js';
import { sendText } from './httpResponses.js';
import type { HeaderSet } from './previewHeaders.js';

export interface ResolvedProxy {
  /** The path prefix, no trailing `/`. */
  prefix: string;
  target: URL;
}

export interface ResolvedProxies {
  proxies: ResolvedProxy[];
  issues: Array<{ path: string; value: string; detail: string }>;
}

/** Whether a host NAME is the loopback interface. */
export function isLoopbackHostname(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return name === 'localhost' || name.endsWith('.localhost') || name === '::1' || /^127(?:\.\d{1,3}){3}$/.test(name);
}

/** The proxies the launcher will serve: loopback targets, plus hosts in `allowedHosts`; each refusal is an issue. */
export function resolveIngressProxies(proxies: readonly IngressProxy[], options: { allowedHosts?: readonly string[]; ownPort?: number } = {}): ResolvedProxies {
  const allowed = new Set((options.allowedHosts ?? []).map((host) => host.toLowerCase()));
  const out: ResolvedProxies = { proxies: [], issues: [] };
  proxies.forEach((proxy, index) => {
    const path = `ingress.proxies.${index}.target`;
    const target = ingressTargetUrl(proxy.target);
    if (!target) {
      out.issues.push({ path, value: String(proxy.target), detail: 'A proxy target is an http(s) URL.' });
    } else if (!isLoopbackHostname(target.hostname) && !allowed.has(target.hostname.toLowerCase())) {
      out.issues.push({ path, value: proxy.target, detail: 'Only a loopback target (localhost, 127.x, ::1) may be proxied; the launcher\'s host must allow another host.' });
    } else if (options.ownPort !== undefined && isLoopbackHostname(target.hostname) && Number(target.port || (target.protocol === 'https:' ? 443 : 80)) === options.ownPort) {
      out.issues.push({ path, value: proxy.target, detail: 'A proxy cannot target the launcher itself.' });
    } else {
      out.proxies.push({ prefix: proxy.path.replace(/\/+$/, ''), target });
    }
  });
  return out;
}

/** The proxy whose prefix is `pathname` or a parent of it at a `/` boundary; the longest wins. */
export function matchProxy(proxies: readonly ResolvedProxy[], pathname: string): ResolvedProxy | undefined {
  let best: ResolvedProxy | undefined;
  for (const proxy of proxies) {
    if ((pathname === proxy.prefix || pathname.startsWith(`${proxy.prefix}/`)) && (!best || proxy.prefix.length > best.prefix.length)) best = proxy;
  }
  return best;
}

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

/** `headers` without hop-by-hop headers (and any header the `Connection` header names); `drop` lists more to remove. */
export function withoutHopByHop(headers: IncomingHttpHeaders, drop: readonly string[] = []): OutgoingHttpHeaders {
  const named = new Set(
    String(headers.connection ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(name) || named.has(name) || drop.includes(name)) continue;
    out[name] = value;
  }
  return out;
}

/** Whether a request may use ingress: made by the application's own origin (browser-set `Sec-Fetch-Site`, and `Origin` when sent). */
export function ingressCallerAllowed(headers: IncomingHttpHeaders, ownOrigin: string): boolean {
  if (headers['sec-fetch-site'] !== 'same-origin') return false;
  const origin = headers.origin;
  return origin === undefined || origin === ownOrigin;
}

/** The URL path the target is asked for: its base path, then what follows the prefix, then the query. */
export function targetPath(proxy: ResolvedProxy, url: URL): string {
  const base = proxy.target.pathname.replace(/\/+$/, '');
  return `${base}${url.pathname.slice(proxy.prefix.length)}${url.search}` || '/';
}

/** A `Location` that names the target is sent back as the proxied path; any other is left as it is. */
export function rewriteLocation(location: string, proxy: ResolvedProxy): string {
  if (!location.startsWith(proxy.target.origin)) return location;
  const rest = location.slice(proxy.target.origin.length);
  const base = proxy.target.pathname.replace(/\/+$/, '');
  return `${proxy.prefix}${base && rest.startsWith(base) ? rest.slice(base.length) : rest}`;
}

const TIMEOUT_MS = 30_000;

export function serveIngress(req: IncomingMessage, res: ServerResponse, url: URL, proxy: ResolvedProxy, ownOrigin: string, documentHeaders: HeaderSet): void {
  if (!ingressCallerAllowed(req.headers, ownOrigin)) return sendText(req, res, 403, documentHeaders, 'Only the application itself may call its ingress.');
  const { target } = proxy;
  const send = (target.protocol === 'https:' ? httpsRequest : httpRequest) as typeof httpRequest;
  const headers = withoutHopByHop(req.headers, [LAUNCH_TOKEN_HEADER, 'host']);
  headers.host = target.host;
  headers['x-forwarded-host'] = req.headers.host ?? '';
  const upstream = send(
    { protocol: target.protocol, hostname: target.hostname.replace(/^\[|\]$/g, ''), port: target.port || undefined, method: req.method, path: targetPath(proxy, url), headers, timeout: TIMEOUT_MS },
    (answer) => {
      const out = withoutHopByHop(answer.headers);
      if (typeof out.location === 'string') out.location = rewriteLocation(out.location, proxy);
      // The launcher's own policy headers win over whatever the service sent (never a weaker CSP or frame policy).
      res.writeHead(answer.statusCode ?? 502, { ...out, ...documentHeaders });
      answer.pipe(res);
      answer.on('error', () => res.destroy());
    },
  );
  const fail = (status: number, text: string) => {
    if (!res.headersSent) sendText(req, res, status, documentHeaders, text);
    else res.destroy();
  };
  upstream.on('timeout', () => {
    upstream.destroy();
    fail(504, 'The service did not answer in time.');
  });
  upstream.on('error', () => fail(502, 'The service could not be reached.'));
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}
