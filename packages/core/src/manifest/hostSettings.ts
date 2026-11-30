/**
 * The manifest fields only the LOCAL LAUNCHER (the host running a project) acts on —
 * `setup`, `startPage`, `egress`, `cdnPins` and `ingress.proxies`: their shape checks
 * and the pure readers of them. Additive to manifest v1 (every key optional; an older
 * reader that ignores them still runs the services). Policy that needs a host (is this
 * egress origin safe, is this target loopback) is the launcher's; here is only shape.
 */
import { isRegistryRange } from '../packageCdn.js';
import { splitCommandLine } from '../shell/commandLine.js';
import { isNonEmptyString, type Issues } from './checks.js';
import { manifestIssue } from './issues.js';
import { isRecord } from './overrides.js';
import type { AppManifest, IngressProxy } from './types.js';

/** Paths the launcher keeps for itself: a proxy may not shadow them. */
export const RESERVED_INGRESS_PREFIXES: readonly string[] = ['/__bf', '/__bfwc'];

const START_PAGE = /^\/[^/\\]+\.html?$/i;

/** `name@range` split at its last `@` (a scoped name starts with one); undefined when it is not a registry pin. */
export function parseCdnPin(pin: string): { name: string; range: string } | undefined {
  const at = pin.lastIndexOf('@');
  if (at <= 0) return undefined;
  const name = pin.slice(0, at);
  const range = pin.slice(at + 1);
  return name && range && !/\s/.test(pin) && isRegistryRange(range) ? { name, range } : undefined;
}

/** The pins as the package CDN reads them (a dependency-range record); an unreadable pin is left out (`validateManifest` reports it). */
export function cdnPinsOf(pins: readonly string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pin of pins ?? []) {
    const parsed = typeof pin === 'string' ? parseCdnPin(pin) : undefined;
    if (parsed) out[parsed.name] = parsed.range;
  }
  return out;
}

/** The program and arguments a setup step runs: its plain words, or `bfsh -c <line>` for a line that needs a shell. Undefined for an unreadable line. */
export function setupCommandOf(line: string): { command: string; args: string[] } | undefined {
  const parsed = splitCommandLine(line);
  if (parsed.kind === 'argv') {
    const [command, ...args] = parsed.argv;
    return command === undefined ? undefined : { command, args };
  }
  return parsed.kind === 'shell' ? { command: 'bfsh', args: ['-c', parsed.line] } : undefined;
}

/** The pathname of a proxy `target` URL: an http(s) origin without credentials; null otherwise. */
export function ingressTargetUrl(target: unknown): URL | null {
  if (typeof target !== 'string') return null;
  try {
    const url = new URL(target);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !url.search && !url.hash ? url : null;
  } catch {
    return null;
  }
}

/** Whether `path` is a proxy path: `/x` or `/x/y`, no query, no reserved prefix, no `..`. */
export function isIngressProxyPath(path: unknown): path is string {
  if (typeof path !== 'string' || !path.startsWith('/') || path === '/' || /[?#\\]/.test(path) || path.split('/').includes('..')) return false;
  return !RESERVED_INGRESS_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/** The proxies a manifest declares that are well-formed (the rest are `validateManifest` issues). */
export function ingressProxiesOf(manifest: Pick<AppManifest, 'ingress'>): IngressProxy[] {
  const proxies = manifest.ingress?.proxies;
  if (!Array.isArray(proxies)) return [];
  return proxies.filter((proxy): proxy is IngressProxy => isRecord(proxy) && isIngressProxyPath(proxy.path) && ingressTargetUrl(proxy.target) !== null);
}

function validateProxies(proxies: unknown, issues: Issues): void {
  if (proxies === undefined) return;
  if (!Array.isArray(proxies)) {
    issues.push(manifestIssue('invalid-value', 'ingress.proxies', { detail: 'Expected a list of { "path", "target" }.' }));
    return;
  }
  const seen = new Set<string>();
  proxies.forEach((proxy: unknown, index) => {
    const path = `ingress.proxies.${index}`;
    if (!isRecord(proxy)) {
      issues.push(manifestIssue('invalid-value', path, { detail: 'Expected { "path", "target" }.' }));
      return;
    }
    if (!isIngressProxyPath(proxy.path)) issues.push(manifestIssue('invalid-value', `${path}.path`, { value: proxy.path === undefined ? undefined : String(proxy.path), detail: 'A proxy path starts with "/", is not "/" and does not use /__bf or /__bfwc.' }));
    else if (seen.has(proxy.path.replace(/\/+$/, ''))) issues.push(manifestIssue('invalid-value', `${path}.path`, { value: proxy.path, detail: 'Another proxy has this path.' }));
    else seen.add(proxy.path.replace(/\/+$/, ''));
    if (ingressTargetUrl(proxy.target) === null) issues.push(manifestIssue('invalid-value', `${path}.target`, { value: proxy.target === undefined ? undefined : String(proxy.target), detail: 'A proxy target is an http(s) URL without credentials, query or fragment.' }));
  });
}

function stringList(value: unknown, path: string, issues: Issues): string[] {
  if (value === undefined) return [];
  if (Array.isArray(value) && value.every(isNonEmptyString)) return value;
  issues.push(manifestIssue('invalid-value', path, { detail: 'Expected a list of non-empty strings.' }));
  return [];
}

/** `setup`, `startPage`, `egress`, `cdnPins` and `ingress.proxies`: shape only. */
export function validateHostSettings(raw: Record<string, unknown>, issues: Issues): void {
  stringList(raw.setup, 'setup', issues).forEach((line, index) => {
    if (splitCommandLine(line).kind === 'invalid') issues.push(manifestIssue('invalid-value', `setup.${index}`, { value: line, detail: 'The command line cannot be read.' }));
  });
  if (raw.startPage !== undefined && !(typeof raw.startPage === 'string' && START_PAGE.test(raw.startPage))) {
    issues.push(manifestIssue('invalid-value', 'startPage', { value: String(raw.startPage), detail: 'A start page is an HTML file directly in the project, like "/mockup.html".' }));
  }
  stringList(raw.egress, 'egress', issues);
  stringList(raw.cdnPins, 'cdnPins', issues).forEach((pin, index) => {
    if (parseCdnPin(pin) === undefined) issues.push(manifestIssue('invalid-value', `cdnPins.${index}`, { value: pin, detail: 'A pin is "name@range", e.g. "react@^18.3.0", with a registry range.' }));
  });
  validateProxies(isRecord(raw.ingress) ? raw.ingress.proxies : undefined, issues);
}
