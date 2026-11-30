/**
 * LAN access, opt-in. By default the launcher binds `127.0.0.1` and nothing off this machine
 * can reach it. `host: '<address>'` (CLI `--host`) or `lan: true` (all interfaces, `0.0.0.0`)
 * binds beyond loopback; then:
 *
 * - EVERY request must carry the launch token — the `x-bfwc-launch-token` header, or the
 *   `bfwc-launch` cookie a first visit to `/?token=<token>` sets (HttpOnly, SameSite=Strict,
 *   then redirected to the same path without the token). No unauthenticated asset route.
 * - The host page, relay and application origins keep their own `Host` allowlist; a LAN client
 *   reaches the host page by IP literal (or the one name given in `host`), which cannot be
 *   spoofed by DNS rebinding.
 * - The CSP and `frame-ancestors` are unchanged, and a warning is printed.
 *
 * `*.localhost` names resolve only on the machine running the launcher, so a remote browser
 * reaches the host page and its token API; it cannot open application origins.
 */
import { networkInterfaces } from 'node:os';
import { LAUNCH_TOKEN_HEADER } from '../protocol.js';
import { send, sendText, tokenMatches } from './httpResponses.js';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const LAN_COOKIE = 'bfwc-launch';
export const LAN_TOKEN_QUERY = 'token';

export const LOOPBACK_BIND = '127.0.0.1';
export const ALL_INTERFACES = '0.0.0.0';

const HOST_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;

export interface BindPlan {
  /** The address to listen on. */
  host: string;
  /** Whether it is reachable beyond this machine. */
  lan: boolean;
  /** The name a LAN client uses to reach the host page (`host` when it names one, else this machine's first LAN address); null off the LAN. */
  publicHost: string | null;
}

export function isLoopbackAddress(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, '');
  return value === 'localhost' || value === '::1' || /^127(?:\.\d{1,3}){3}$/.test(value);
}

function firstLanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) if (entry.family === 'IPv4' && !entry.internal) return entry.address;
  }
  return null;
}

/** The address to bind, from `host` / `lan`; throws on a host that is not a plain name or IP literal. */
export function resolveBind(options: { host?: string; lan?: boolean }): BindPlan {
  const given = options.host?.trim();
  if (given !== undefined && given !== '' && !HOST_NAME.test(given) && !/^[0-9A-Fa-f:]+$/.test(given)) throw new Error(`host: "${options.host}" is not an address or host name.`);
  const host = given ? given : options.lan ? ALL_INTERFACES : LOOPBACK_BIND;
  if (isLoopbackAddress(host)) return { host: host === 'localhost' ? LOOPBACK_BIND : host, lan: false, publicHost: null };
  const specific = host !== ALL_INTERFACES && host !== '::' ? host : null;
  return { host, lan: true, publicHost: specific ?? firstLanAddress() };
}

/** The warning printed when the launcher is reachable beyond this machine. */
export function lanWarning(plan: BindPlan, port: number): string {
  return (
    `The launcher listens on ${plan.host}:${port}, so other devices on the network can reach it. ` +
    'Every request needs the launch token in the URL: share the URL only with people you trust, and stop the launcher when done.'
  );
}

/** The value of cookie `name` in a `Cookie` header. */
export function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return undefined;
}

/**
 * The LAN gate, run before any routing. True: the request carries the token and goes on. False: it
 * was answered (a redirect that sets the cookie, or a 403) and must not be handled further.
 */
export function enforceLanToken(req: IncomingMessage, res: ServerResponse, url: URL, token: string, secure: boolean): boolean {
  if (tokenMatches(req.headers[LAUNCH_TOKEN_HEADER], token) || tokenMatches(cookieValue(req.headers.cookie, LAN_COOKIE), token)) return true;
  const presented = url.searchParams.get(LAN_TOKEN_QUERY);
  if (presented !== null && tokenMatches(presented, token)) {
    url.searchParams.delete(LAN_TOKEN_QUERY);
    const location = `${url.pathname}${url.search}`;
    send(req, res, 302, {
      Location: location,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Set-Cookie': `${LAN_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`,
    });
    return false;
  }
  sendText(req, res, 403, { 'Cache-Control': 'no-store' }, 'The launch token is missing or wrong.');
  return false;
}
