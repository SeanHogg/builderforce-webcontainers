import { MAX_DEPS_PINS, semver } from '@seanhogg/builderforce-webcontainers-core';

/**
 * The package proxy's URL contract (README › Self-hosted package proxy):
 *
 *   /<name>[@<spec>]/package.json          the package manifest of the resolved version
 *   /<name>[@<spec>][/<subpath>][?dev][&deps=<name>@<exact>,…]   the package as one ES module
 *
 * `<name>` may be scoped (`@scope/name`); `<spec>` is a version, a range or a
 * dist-tag (default `latest`).
 */
export type ProxyRoute =
  | { kind: 'manifest'; name: string; spec: string }
  | { kind: 'module'; name: string; spec: string; subpath: string; dev: boolean; pins: Readonly<Record<string, string>> };

export type RouteResult = { route: ProxyRoute } | { error: string };

const NAME = /^(?:@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/i;
/** A spec is one URL path segment: no slash, nothing that could end the path early. */
const SPEC = /^[\w.^~*+<>=|-]+$/;
/** A subpath is plain path segments (`/client`, `/dist/index.js`): no `..`, no empty segment. */
const SUBPATH_SEGMENT = /^[\w.~@+-]+$/;

/** Split `<name>[@<spec>]` off the front of a path: `/@scope/pkg@1.2.3/sub` → name, spec, rest. */
function splitPackagePath(pathname: string): { name: string; spec: string; rest: string } | undefined {
  const segments = pathname.split('/').slice(1);
  const scoped = segments[0]?.startsWith('@');
  const head = scoped ? segments.slice(0, 2) : segments.slice(0, 1);
  if (head.length === 0 || head.some((part) => !part) || (scoped && head.length < 2)) return undefined;
  const last = head[head.length - 1]!;
  const at = last.lastIndexOf('@');
  const spec = at > 0 ? decodeURIComponent(last.slice(at + 1)) : 'latest';
  const bare = at > 0 ? last.slice(0, at) : last;
  const name = scoped ? `${head[0]}/${bare}` : bare;
  return { name, spec, rest: pathname.slice(1 + head.join('/').length) };
}

/** `a@1.0.0,b@2.0.0` → `{ a: '1.0.0', b: '2.0.0' }`; undefined when a pin is not `name@exact`. */
function parsePins(value: string | null): Record<string, string> | undefined {
  const pins: Record<string, string> = {};
  if (!value) return pins;
  const list = value.split(',');
  if (list.length > MAX_DEPS_PINS) return undefined;
  for (const pin of list) {
    const at = pin.lastIndexOf('@');
    const name = at > 0 ? pin.slice(0, at) : '';
    const version = at > 0 ? semver.parseVersion(pin.slice(at + 1))?.version : undefined;
    if (!NAME.test(name) || !version) return undefined;
    pins[name] = version;
  }
  return pins;
}

/** The query a module URL carries for `dev` and `pins`, in one canonical order (cache key and import URLs agree). */
export function moduleQuery(dev: boolean, pins: Readonly<Record<string, string>>): string {
  const parts: string[] = [];
  const names = Object.keys(pins).sort();
  if (names.length) parts.push('deps=' + names.map((name) => encodeURIComponent(`${name}@${pins[name]}`)).join(','));
  if (dev) parts.push('dev');
  return parts.length ? `?${parts.join('&')}` : '';
}

export function parseRoute(pathname: string, search: URLSearchParams): RouteResult {
  let split: ReturnType<typeof splitPackagePath>;
  try {
    split = splitPackagePath(pathname);
  } catch {
    return { error: 'malformed path' };
  }
  if (!split || !NAME.test(split.name)) return { error: 'not a package path' };
  if (!SPEC.test(split.spec)) return { error: `bad version "${split.spec}"` };
  if (split.rest === '/package.json') return { route: { kind: 'manifest', name: split.name, spec: split.spec } };
  if (split.rest && (!split.rest.startsWith('/') || !split.rest.slice(1).split('/').every((part) => SUBPATH_SEGMENT.test(part)))) return { error: 'bad subpath' };
  const pins = parsePins(search.get('deps'));
  if (!pins) return { error: `deps must be at most ${MAX_DEPS_PINS} name@exact-version pins` };
  return { route: { kind: 'module', name: split.name, spec: split.spec, subpath: split.rest, dev: search.has('dev'), pins } };
}
