import { parseVersion } from './installer/semver.js';

/**
 * Where a bare import (`react`, `react-dom/client`) is fetched from. A PORT, so a
 * fork can point at a self-hosted mirror or an offline cache without touching the
 * rest of the runtime. The default speaks esm.sh's URL scheme.
 */
export interface PackageCdn {
  /** The ES-module URL for `name` + `subpath` (`'' | '/client'`). */
  urlFor(name: string, subpath: string): string;
}

/** The most packages one `deps=` may pin, and one transitive walk may add: the proxy refuses more, and each costs a lookup. ONE number for the client, the pinning and the proxy. */
export const MAX_DEPS_PINS = 128;

export interface FactoryBuildOptions {
  dev: boolean;
  /** The packages the project runs (its `dependencies`, not its tooling): where transitive pinning starts. Default: every declared package. */
  roots?: readonly string[];
  /** Where the factory reads package manifests from: injected so a caller (and a test) controls every request it makes. Default: the global `fetch`. */
  fetch?: ManifestLoadOptions['fetch'];
  /** Manifests the caller already loaded, by package name: the factory fetches only the declared packages missing here. */
  manifests?: Record<string, PackageDependencyFields>;
}

/**
 * Makes the CDN for one project, from its dependency ranges. `dev` is true for the
 * dev server and false for a production build, so a factory can pick development
 * or production package builds (React's readable errors vs its small bundle).
 * It may be async: the esm.sh one loads package metadata first.
 *
 * `origins` are the origins its URLs point at (`['https://esm.sh']`): the browser
 * runtime adds them to every preview's CSP egress, so the preview may load the
 * modules. A factory without them gets none added (the runtime warns once): list
 * its origin in `previewEgress` instead, or set `origins` on the function
 * (`Object.assign(factory, { origins: ['https://cdn.example.com'] })`).
 */
export type PackageCdnFactory = ((
  dependencies: Record<string, string>,
  options: FactoryBuildOptions,
) => PackageCdn | Promise<PackageCdn>) & {
  readonly origins?: readonly string[];
};

/**
 * `factory` with `pins` (`{ react: '^18.3.0' }`) laid over the project's dependency ranges: a pin wins
 * over the project's own range for that package and adds one the project never declared. The factory's
 * `origins` carry over, so previews still may load from it. No pins: the factory itself.
 */
export function withPinnedDependencies(factory: PackageCdnFactory, pins: Readonly<Record<string, string>>): PackageCdnFactory {
  if (Object.keys(pins).length === 0) return factory;
  const pinned = (dependencies: Record<string, string>, options: { dev: boolean }) => factory({ ...dependencies, ...pins }, options);
  return Object.assign(pinned, factory.origins === undefined ? {} : { origins: factory.origins });
}

/** esm.sh's public origin: the default CDN, its manifests and its types. */
export const ESM_SH_ORIGIN = 'https://esm.sh';

/** The package.json fields that say which other packages a package imports. */
export interface PackageDependencyFields {
  /** `os`/`cpu` a package is limited to (an optional platform binary): not for a browser, so never pinned. */
  os?: string[];
  cpu?: string[];
  /** The exact version the manifest was resolved to (esm.sh and the package proxy serve it). */
  version?: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

/**
 * An esm.sh-compatible CDN at `origin` (default {@link ESM_SH_ORIGIN}), pinned to the
 * project's ranges, with each declared package's manifest loaded from it. Its
 * `origins` name that server, so previews may load from it.
 */
export function createEsmShCdnFactory(options: { origin?: string; exactPinsOnly?: boolean; warn?: (message: string) => void } = {}): PackageCdnFactory {
  const base = (options.origin ?? ESM_SH_ORIGIN).replace(/\/+$/, '');
  const factory = async (dependencies: Record<string, string>, { dev, fetch, manifests: known = {} }: FactoryBuildOptions) =>
    createEsmShCdn({ origin: base, dependencies, dev, exactPinsOnly: options.exactPinsOnly, warn: options.warn, manifests: await manifestsOf(dependencies, known, { origin: base, fetch }) });
  return Object.assign(factory, { origins: [new URL(base).origin] as readonly string[] });
}

/** `known` plus the manifest of every other declared registry package, fetched. */
async function manifestsOf(dependencies: Record<string, string>, known: Record<string, PackageDependencyFields>, load: ManifestLoadOptions): Promise<Record<string, PackageDependencyFields>> {
  const missing = Object.fromEntries(Object.entries(dependencies).filter(([name]) => !(name in known)));
  return { ...known, ...(await loadPackageManifests(missing, load)) };
}

/** esm.sh, pinned to the project's ranges, with each declared package's manifest loaded. */
export const esmShCdnFactory: PackageCdnFactory = createEsmShCdnFactory();

export interface EsmShOptions {
  /** Defaults to https://esm.sh. Any esm.sh-compatible server works. */
  origin?: string;
  /** The project's dependency ranges — pins versions and dedupes shared packages. */
  dependencies?: Record<string, string>;
  /** Serve development builds (readable React errors). Default true. */
  dev?: boolean;
  /**
   * Each declared package's own dependency fields, by name. They decide which pins
   * go on that package's URL (see `urlFor`). A declared package missing here falls
   * back to carrying every other pin.
   */
  manifests?: Record<string, PackageDependencyFields>;
  /**
   * Only EXACT versions go in `deps=`: a server that refuses a range there (the package proxy answers 400) must never be
   * sent one. A pin that is still a range (unresolved offline) is left out and reported through `warn`, never sent.
   */
  exactPinsOnly?: boolean;
  /** Told (once per CDN) of the pins `exactPinsOnly` left out. Default `console.warn`, as the runtime's other CDN warnings. */
  warn?: (message: string) => void;
}

/** A range the CDN can't fetch (`workspace:*`, `file:../x`, `link:`, git URLs). */
export function isRegistryRange(range: string): boolean {
  return !/^(workspace|file|link|portal|git\+|git:|github:|https?:)/.test(range) && !range.includes('/');
}

/**
 * The packages a package depends on, with their ranges: its dependencies, peer dependencies and optional dependencies,
 * in that order of precedence. THE one definition of "what a package depends on": the CDN's pin links, the transitive
 * pinning and the package proxy all read it.
 */
export function dependencyRanges(manifest: PackageDependencyFields): Record<string, string> {
  return { ...manifest.optionalDependencies, ...manifest.peerDependencies, ...manifest.dependencies };
}

function importsPackage(manifest: PackageDependencyFields, name: string): boolean {
  return name in dependencyRanges(manifest);
}

/**
 * The declared packages `name` links to, directly or through another declared
 * package, per the loaded manifests. esm.sh names a linked package's build by the
 * pins it was given for ITS imports, so a package must carry the pins of what its
 * imports import: `@angular/platform-browser` imports `@angular/core`, whose build is
 * keyed by its `rxjs`/`tslib` pins. Without them it links a different `@angular/core`
 * than the app's, and `inject()` fails with NG0203.
 */
export function linkedPackages(name: string, manifests: Record<string, PackageDependencyFields>, declared: ReadonlySet<string>): Set<string> {
  const linked = new Set<string>();
  const queue = [name];
  for (let current = queue.pop(); current !== undefined; current = queue.pop()) {
    const manifest = manifests[current];
    if (!manifest) continue;
    for (const other of declared) {
      if (other === name || linked.has(other) || !importsPackage(manifest, other)) continue;
      linked.add(other);
      queue.push(other);
    }
  }
  return linked;
}

/** The warning for pins left out of `deps=` because they are not exact versions. */
export const unresolvedPinsWarning = (pins: readonly string[]): string =>
  `Package CDN: ${pins.join(', ')} could not be resolved to an exact version, so ${pins.length === 1 ? 'it is' : 'they are'} left out of \`deps=\` (the package proxy refuses a range there). Those packages may load a second copy.`;

export function createEsmShCdn(options: EsmShOptions = {}): PackageCdn {
  const origin = (options.origin ?? ESM_SH_ORIGIN).replace(/\/+$/, '');
  const dependencies = options.dependencies ?? {};
  const manifests = options.manifests ?? {};
  const dev = options.dev ?? true;

  const declaredPins = Object.entries(dependencies)
    .filter(([, range]) => isRegistryRange(range))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const unresolved = options.exactPinsOnly ? declaredPins.filter(([, range]) => !parseVersion(range)) : [];
  if (unresolved.length > 0) (options.warn ?? ((message: string) => console.warn(message)))(unresolvedPinsWarning(unresolved.map(([name, range]) => `${name}@${range}`)));
  const pinned = options.exactPinsOnly ? declaredPins.flatMap(([name, range]) => { const version = parseVersion(range)?.version; return version ? [[name, version] as [string, string]] : []; }) : declaredPins;

  // One `deps=` carries at most MAX_DEPS_PINS pins (the proxy refuses more): the rest are named, once, and left out.
  if (pinned.length > MAX_DEPS_PINS) (options.warn ?? ((message: string) => console.warn(message)))(`Package CDN: more than ${MAX_DEPS_PINS} pinned packages; ${pinned.slice(MAX_DEPS_PINS).map(([other]) => other).join(', ')} are left out of \`deps=\`.`);

  return {
    urlFor(name, subpath) {
      const range = dependencies[name];
      const declared = !!range && isRegistryRange(range);
      const versioned = declared ? `${name}@${range}` : name;
      // ONE React means the app must import the very module esm.sh links a package's
      // own imports to. When esm.sh builds `react-dom?deps=react@x`, its `import
      // 'react'` becomes `react@x` pinned with only the deps REACT itself imports
      // (none), i.e. the plain build. Pinning every other declared package onto
      // `react` too made the app load a second `?deps=react-dom,…` copy, and its
      // first `useState` read a null dispatcher. So a declared package carries only
      // the pins it imports. An undeclared one (nothing links to it by name) and one
      // whose manifest could not load carry every pin, which is what dedupes the
      // packages THEY import.
      const manifest = declared ? manifests[name] : undefined;
      // Those it imports are not enough: the packages THEY import must be pinned too, or
      // esm.sh links them to a different build than the app's (see `linkedPackages`).
      const linked = manifest ? linkedPackages(name, manifests, new Set(pinned.map(([other]) => other))) : undefined;
      const deps = pinned.filter(([other]) => other !== name && (!linked || linked.has(other))).slice(0, MAX_DEPS_PINS).map(([other, otherRange]) => `${other}@${otherRange}`);
      const params: string[] = [];
      if (deps.length) params.push('deps=' + deps.map(encodeURIComponent).join(','));
      if (dev) params.push('dev');
      return `${origin}/${versioned}${subpath}${params.length ? '?' + params.join('&') : ''}`;
    },
  };
}

export interface ManifestLoadOptions {
  /** Defaults to https://esm.sh, which serves `<name>@<range>/package.json`. */
  origin?: string;
  fetch?: (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
}

const manifestCache = new Map<string, Promise<PackageDependencyFields | undefined>>();

/**
 * The dependency fields of every declared registry package, fetched in parallel and
 * kept for the session (a range resolves the same way for its lifetime). A package
 * whose manifest cannot be fetched is simply absent, and `createEsmShCdn` falls
 * back to pinning everything onto it.
 */
export async function loadPackageManifests(
  dependencies: Record<string, string>,
  options: ManifestLoadOptions = {},
): Promise<Record<string, PackageDependencyFields>> {
  const origin = (options.origin ?? ESM_SH_ORIGIN).replace(/\/+$/, '');
  const fetcher = options.fetch ?? (typeof fetch === 'function' ? (url: string) => fetch(url) : undefined);
  if (!fetcher) return {};
  const entries = await Promise.all(
    Object.entries(dependencies)
      .filter(([, range]) => isRegistryRange(range))
      .map(async ([name, range]) => {
        const url = `${origin}/${name}@${range}/package.json`;
        let pending = manifestCache.get(url);
        if (!pending) {
          pending = fetcher(url)
            .then(async (res) => (res.ok ? ((await res.json()) as PackageDependencyFields) : undefined))
            .catch(() => undefined);
          manifestCache.set(url, pending);
        }
        return [name, await pending] as const;
      }),
  );
  const loaded: Record<string, PackageDependencyFields> = {};
  for (const [name, manifest] of entries) if (manifest) loaded[name] = manifest;
  return loaded;
}
