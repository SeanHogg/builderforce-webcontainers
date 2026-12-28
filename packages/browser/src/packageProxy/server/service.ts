import { mapLimit } from '../../shared/mapLimit.js';
import { builtinModules } from 'node:module';
import {
  PackageEsmError,
  RegistryClient,
  VirtualFileSystem,
  chooseVersion,
  dependencyRanges,
  isRegistryRange,
  packageToEsm,
  semver,
  unpackTarball,
  type Bundler,
  type FetchLike,
  type NpmConfig,
  type PackageCache,
  type PackageManifest,
} from '@seanhogg/builderforce-webcontainers-core';
import { canonicalPins, reexportModule, samePins } from './canonicalPins.js';
import { moduleQuery, parseRoute, type ProxyRoute } from './route.js';

/** Bumped when the transform changes what a package turns into, so cached modules are rebuilt. */
export const TRANSFORM_VERSION = 'v2';

export interface PackageProxyOptions {
  /** How the proxy reaches the npm registry. Injected (tests pass a fake registry); default: the global `fetch`. */
  fetch?: FetchLike;
  /** Default https://registry.npmjs.org. */
  registry?: string;
  /** Scoped registries and auth tokens (`.npmrc`). */
  npmrc?: NpmConfig;
  /** Holds packuments, tarballs and transformed modules. Disk in production (`createDiskPackageCache`). */
  cache: PackageCache;
  /** Turns a package's files into one ES module (`createEsbuildBundler(esbuild)`). */
  bundler: Bundler;
  /** Where the proxy is mounted when a reverse proxy does not strip it (`/pkg`): redirects and imports carry it. Default none. */
  basePath?: string;
  /** Told of every failure the proxy answers with a 4xx/5xx or works around (logging, metrics). */
  onError?(error: unknown, context: string): void;
}

export interface ProxyRequest {
  pathname: string;
  search: URLSearchParams;
}

export interface ProxyResult {
  status: number;
  headers: Record<string, string>;
  body?: string;
}

export interface PackageProxy {
  handle(request: ProxyRequest): Promise<ProxyResult>;
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' };
/** An exact version never changes. */
const IMMUTABLE = 'public, max-age=31536000, immutable';
/** A range or tag moves: re-resolve after a few minutes. */
const MOVING = 'public, max-age=300';

const reply = (status: number, headers: Record<string, string>, body?: string): ProxyResult => ({ status, headers: { ...CORS, ...headers }, ...(body === undefined ? {} : { body }) });
const failure = (status: number, message: string): ProxyResult => reply(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, message);

/** The registry client reports its failures as plain errors; these are the ones that mean "no such package or version". */
const NOT_FOUND = /was not found in|No matching version|is tagged|No version of/;

export function createPackageProxy(options: PackageProxyOptions): PackageProxy {
  const basePath = (options.basePath ?? '').replace(/\/+$/, '');
  const inflight = new Map<string, Promise<string>>();
  // A client per request: its packument memo then lives one request, and freshness follows the cache's packument age.
  const registry = () => new RegistryClient({ fetch: options.fetch ?? (globalThis.fetch as unknown as FetchLike), registry: options.registry, npmrc: options.npmrc, cache: options.cache });

  async function resolveVersion(client: RegistryClient, route: ProxyRoute): Promise<{ version: string; manifest: PackageManifest }> {
    const packument = await client.packument(route.name);
    const exact = semver.parseVersion(route.spec)?.version === route.spec;
    const version = exact ? route.spec : chooseVersion(packument, route.spec);
    const manifest = packument.versions[version];
    if (!manifest) throw new Error(`No version of ${route.name} matches ${route.spec}.`);
    return { version, manifest };
  }

  /** The exact version each dependency of `manifest` imports as, pins first. */
  async function dependencyVersions(client: RegistryClient, manifest: PackageManifest, pins: Readonly<Record<string, string>>): Promise<Record<string, string>> {
    const ranges = dependencyRanges(manifest);
    const dependencies = Object.entries(ranges).filter(([name, range]) => !(name in pins) && isRegistryRange(range));
    const resolved = await mapLimit(dependencies, 8, async ([name, range]) => {
      try {
        return chooseVersion(await client.packument(name), range);
      } catch (error) {
        // An unpublished or optional dependency can still resolve to latest at import time.
        options.onError?.(error, `resolving ${name}@${range} for ${manifest.name}@${manifest.version}`);
        return undefined;
      }
    });
    const versions: Record<string, string> = {};
    dependencies.forEach(([name], i) => {
      if (resolved[i] !== undefined) versions[name] = resolved[i];
    });
    return { ...versions, ...pins };
  }

  async function buildModule(client: RegistryClient, route: Extract<ProxyRoute, { kind: 'module' }>, manifest: PackageManifest): Promise<string> {
    const fs = new VirtualFileSystem();
    await unpackTarball(fs, `/node_modules/${route.name}`, await client.tarball(manifest));
    const versions = await dependencyVersions(client, manifest, route.pins);
    const query = moduleQuery(route.dev, route.pins);
    return packageToEsm({
      fs,
      name: route.name,
      subpath: route.subpath,
      dev: route.dev,
      bundler: options.bundler,
      warn: (message) => options.onError?.(new Error(message), `building ${route.name}@${manifest.version}`),
      importUrl: (name, subpath) => `${basePath}/${name}${versions[name] ? `@${versions[name]}` : ''}${subpath}${query}`,
      isBuiltin: (name) => builtinModules.includes(name),
    });
  }

  /** The transformed module, from the cache when it was built before; concurrent requests for it share one build. */
  function moduleSource(client: RegistryClient, route: Extract<ProxyRoute, { kind: 'module' }>, version: string, manifest: PackageManifest, cacheable = true): Promise<string> {
    // Not cacheable (a degraded build: see `canonicalPins`): built fresh, never read from or written to the cache.
    if (!cacheable) return buildModule(client, route, manifest);
    const key = `esm:${TRANSFORM_VERSION}:${route.name}@${version}${route.subpath}${moduleQuery(route.dev, route.pins)}`;
    let pending = inflight.get(key);
    if (!pending) {
      pending = (async () => {
        const cached = await options.cache.get(key);
        if (cached) return new TextDecoder().decode(cached);
        const source = await buildModule(client, route, manifest);
        await options.cache.put(key, new TextEncoder().encode(source));
        return source;
      })().finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    return pending;
  }

  return {
    async handle({ pathname, search }) {
      if (basePath) {
        if (!pathname.startsWith(`${basePath}/`)) return failure(404, 'not found');
        pathname = pathname.slice(basePath.length);
      }
      if (pathname === '/healthz') return reply(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, 'ok');
      const parsed = parseRoute(pathname, search);
      if ('error' in parsed) return failure(parsed.error === 'not a package path' ? 404 : 400, parsed.error);
      const { route } = parsed;
      try {
        const client = registry();
        const { version, manifest } = await resolveVersion(client, route);
        const exact = route.spec === version;
        if (route.kind === 'manifest') {
          const { name, dependencies, peerDependencies, optionalDependencies } = manifest;
          return reply(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': exact ? IMMUTABLE : MOVING }, JSON.stringify({ name, version, dependencies, peerDependencies, optionalDependencies }));
        }
        if (!exact) {
          const location = `${basePath}/${route.name}@${version}${route.subpath}${moduleQuery(route.dev, route.pins)}`;
          return reply(302, { Location: location, 'Cache-Control': MOVING });
        }
        // Pins beyond the ones this package links to only fork its URL, and so its instance: serve the canonical module under them.
        // When a pin's manifest could not be read the link set is unknown, so the build is served exactly as asked.
        const canonical = Object.keys(route.pins).length > 0 ? await canonicalPins(client, route.name, manifest, route.pins, options.onError) : undefined;
        if (canonical?.complete && !samePins(canonical.pins, route.pins)) {
          const source = await moduleSource(client, { ...route, pins: canonical.pins }, version, manifest);
          const url = `${basePath}/${route.name}@${version}${route.subpath}${moduleQuery(route.dev, canonical.pins)}`;
          return reply(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': IMMUTABLE }, await reexportModule(url, source));
        }
        // A pin's manifest could not be read: the answer may differ once it can, so it is never cached (here or by the browser).
        const complete = canonical === undefined || canonical.complete;
        const source = await moduleSource(client, route, version, manifest, complete);
        return reply(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': complete ? IMMUTABLE : 'no-store' }, source);
      } catch (error) {
        options.onError?.(error, `${route.kind} ${route.name}@${route.spec}`);
        if (error instanceof PackageEsmError) return failure(error.code === 'unresolved' ? 404 : 501, error.message);
        const message = error instanceof Error ? error.message : String(error);
        return failure(NOT_FOUND.test(message) ? 404 : 502, message);
      }
    },
  };
}
