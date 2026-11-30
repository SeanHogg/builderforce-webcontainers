import type { PackageCache } from './installer/registry.js';
import { parseVersion, satisfies } from './installer/semver.js';
import { ESM_SH_ORIGIN, MAX_DEPS_PINS, dependencyRanges, isRegistryRange, loadPackageManifests, type ManifestLoadOptions, type FactoryBuildOptions, type PackageCdnFactory, type PackageDependencyFields } from './packageCdn.js';

/** How long a range's resolution is trusted before it is looked up again. */
export const DEFAULT_RESOLUTION_MAX_AGE_MS = 60 * 60_000;

export interface PinnedCdnOptions {
  /**
   * Where `range -> exact version` is remembered between page loads (a `PackageCache`
   * port: Cache Storage in the browser, a Map in tests). Without one, ranges are
   * resolved once per page load.
   */
  store?: PackageCache;
  /** The server that resolves a range (it serves `<name>@<range>/package.json`). Default: the wrapped factory's first origin, else esm.sh. */
  origin?: string;
  /** How long a stored resolution is trusted. Default one hour. A stale one is still used when the lookup fails (offline). */
  maxAgeMs?: number;
  now?: () => number;
  /**
   * Also pin the registry packages the declared packages themselves depend on but the project does not declare
   * (react-dom's `scheduler`): esm.sh links those imports by RANGE (`/scheduler@^0.23.2`), a URL no cache may keep.
   */
  transitive?: boolean;
  /** Told of a limit the transitive pinning hit. Default `console.warn`. */
  warn?: (message: string) => void;
  fetch?: ManifestLoadOptions['fetch'];
}

/** What a pinning call looks ranges up against, and (`manifests`) where it leaves every manifest it loaded, so the factory it feeds does not fetch them again. */
interface PinnedLookup extends PinnedCdnOptions {
  origin: string;
  manifests?: Record<string, PackageDependencyFields>;
  /** Where the transitive walk starts (default: every pinned package). */
  roots?: readonly string[];
}

/** The exact version `range` already is (`1.2.3`, `v1.2.3`), else undefined. */
const exactVersionOf = (range: string): string | undefined => parseVersion(range)?.version;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface Resolution {
  t: number;
  version: string;
}

function readResolution(bytes: Uint8Array | undefined): Resolution | undefined {
  if (!bytes) return undefined;
  try {
    const entry = JSON.parse(decoder.decode(bytes)) as Partial<Resolution>;
    return typeof entry.t === 'number' && typeof entry.version === 'string' && exactVersionOf(entry.version) ? (entry as Resolution) : undefined;
  } catch {
    return undefined; // a corrupt entry is just a miss
  }
}

/**
 * `dependencies` with every registry range replaced by the exact version it
 * resolves to. A range that cannot be resolved (and has no stored resolution) is
 * left as it was, so the URL it produces names a range and is never treated as
 * immutable by whatever caches responses.
 */
export async function pinDependencyRanges(dependencies: Record<string, string>, options: PinnedLookup): Promise<Record<string, string>> {
  const pinned = { ...dependencies };
  const now = options.now ?? Date.now;
  const maxAge = options.maxAgeMs ?? DEFAULT_RESOLUTION_MAX_AGE_MS;
  const origin = options.origin.replace(/\/+$/, '');
  const keyOf = (name: string, range: string) => `resolved:${origin}/${name}@${range}`;
  const stale = new Map<string, string>();
  const missing: Record<string, string> = {};

  for (const [name, range] of Object.entries(dependencies)) {
    if (!isRegistryRange(range)) continue;
    const exact = exactVersionOf(range);
    if (exact) {
      pinned[name] = exact;
      continue;
    }
    const stored = readResolution(await options.store?.get(keyOf(name, range)).catch(() => undefined));
    if (stored && now() - stored.t < maxAge) pinned[name] = stored.version;
    else {
      if (stored) stale.set(name, stored.version);
      missing[name] = range;
    }
  }

  if (Object.keys(missing).length === 0) return pinned;
  const manifests = await loadPackageManifests(missing, { origin, fetch: options.fetch });
  Object.assign(options.manifests ?? {}, manifests);
  for (const [name, range] of Object.entries(missing)) {
    const version = manifests[name]?.version;
    const exact = typeof version === 'string' ? exactVersionOf(version) : undefined;
    if (exact) {
      pinned[name] = exact;
      await options.store?.put(keyOf(name, range), encoder.encode(JSON.stringify({ t: now(), version: exact }))).catch(() => undefined); // best effort: a failed write only costs a lookup next load
    } else if (stale.has(name)) pinned[name] = stale.get(name) as string;
  }
  return pinned;
}

/** The store key of one package's dependency fields at an exact version (immutable, so kept for good). */
const manifestKey = (origin: string, name: string, version: string) => `manifest:${origin}/${name}@${version}`;

/** The fields of a manifest the pinning reads (what is kept in the store). */
const fieldsOf = ({ version, dependencies, peerDependencies, optionalDependencies, os, cpu }: PackageDependencyFields): PackageDependencyFields => ({ version, dependencies, peerDependencies, optionalDependencies, os, cpu });

async function keepManifest(options: PinnedLookup, name: string, version: string, fields: PackageDependencyFields): Promise<void> {
  await options.store?.put(manifestKey(options.origin, name, version), encoder.encode(JSON.stringify(fields))).catch(() => undefined); // best effort
}

/**
 * The dependency fields of each `name@version` in `wanted`, once each: from `known` (loaded already), else the store (so a reload
 * OFFLINE sees the very closure the online load pinned), else the CDN, then kept in the store.
 */
async function manifestsAt(
  wanted: ReadonlyArray<readonly [string, string]>,
  options: PinnedLookup,
  known: Record<string, PackageDependencyFields>,
): Promise<Record<string, PackageDependencyFields>> {
  const found: Record<string, PackageDependencyFields> = {};
  const missing: Record<string, string> = {};
  for (const [name, version] of wanted) {
    const have = known[name];
    if (have && (have.version === undefined || have.version === version)) {
      found[name] = have;
      continue;
    }
    const stored = await options.store?.get(manifestKey(options.origin, name, version)).catch(() => undefined);
    if (stored) {
      try {
        found[name] = JSON.parse(decoder.decode(stored)) as PackageDependencyFields;
        continue;
      } catch {
        // a corrupt entry is just a miss: it is fetched (and rewritten) below
      }
    }
    missing[name] = version;
  }
  if (Object.keys(missing).length > 0) {
    const fetched = await loadPackageManifests(missing, { origin: options.origin, fetch: options.fetch });
    for (const [name, manifest] of Object.entries(fetched)) {
      const fields = fieldsOf(manifest);
      found[name] = fields;
      await keepManifest(options, name, missing[name]!, fields);
    }
  }
  Object.assign(known, found);
  return found;
}

/**
 * `pinned` plus an exact version for every package its packages depend on, directly or through each other (the whole
 * closure of `dependencyRanges`), that it does not name. Never pinned, because a guessed or range pin would be wrong or
 * would make every URL carrying it mutable: a package two of them ask for at different ranges, one that cannot be resolved,
 * one only a platform can install (`os`/`cpu`), and one a deeper package wants at a range the pin does not satisfy (that pin
 * is removed again). `roots` (default: every pinned package) are the packages the walk starts from: the app's runtime
 * `dependencies`, not its tooling. Past {@link MAX_DEPS_PINS} pins it stops and names what it left out.
 *
 * Each package's dependency fields are read once and kept in `store`, so the closure is the same online and offline.
 */
export async function pinTransitiveDependencies(pinned: Record<string, string>, options: PinnedLookup): Promise<Record<string, string>> {
  const out = { ...pinned };
  const known: Record<string, PackageDependencyFields> = { ...options.manifests };
  const added = new Set<string>();
  const refused = new Set<string>();
  const dropped: string[] = [];
  const scanned = new Set<string>();
  for (let level = (options.roots ?? Object.keys(out)).filter((name) => name in out).sort(); level.length > 0; ) {
    const manifests = await manifestsAt(level.map((name) => [name, out[name]!] as const), options, known);
    const wanted: Record<string, string> = {};
    for (const name of level) {
      scanned.add(name);
      for (const [dependency, range] of Object.entries(dependencyRanges(manifests[name] ?? {})).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        if (refused.has(dependency) || !isRegistryRange(range)) continue;
        if (dependency in out) {
          // a pin of ours that a deeper package cannot accept is withdrawn: never force a wrong major
          if (added.has(dependency) && !satisfies(out[dependency]!, range)) {
            delete out[dependency];
            added.delete(dependency);
            refused.add(dependency);
          }
          continue;
        }
        if (wanted[dependency] !== undefined && wanted[dependency] !== range) {
          refused.add(dependency);
          delete wanted[dependency];
        } else wanted[dependency] ??= range;
      }
    }
    // Resolving a range already fetched that package's manifest: reuse it (and keep it), so each is read once.
    const fresh: Record<string, PackageDependencyFields> = {};
    const resolved = Object.keys(wanted).length > 0 ? await pinDependencyRanges(wanted, { ...options, manifests: fresh }) : {};
    for (const [name, manifest] of Object.entries(fresh)) {
      if (typeof manifest.version !== 'string' || exactVersionOf(manifest.version) !== resolved[name]) continue;
      known[name] = fieldsOf(manifest);
      await keepManifest(options, name, manifest.version, known[name]!);
    }
    const candidates = Object.keys(wanted)
      .sort()
      .flatMap((dependency) => {
        const exact = exactVersionOf(resolved[dependency] ?? '');
        return exact && !scanned.has(dependency) ? ([[dependency, exact]] as const) : [];
      });
    const fields = await manifestsAt(candidates, options, known);
    level = [];
    for (const [dependency, exact] of candidates) {
      const own = fields[dependency];
      if (own?.os?.length || own?.cpu?.length) continue; // an optional platform package (`@esbuild/win32-x64`): not for a browser
      if (Object.keys(out).length >= MAX_DEPS_PINS) {
        dropped.push(dependency);
        continue;
      }
      out[dependency] = exact;
      added.add(dependency);
      level.push(dependency);
    }
  }
  if (dropped.length > 0) {
    (options.warn ?? ((message: string) => console.warn(message)))(
      `Package CDN: more than ${MAX_DEPS_PINS} pinned packages; ${dropped.join(', ')} stay unpinned (their URLs are not cached offline).`,
    );
  }
  Object.assign(options.manifests ?? {}, known);
  return out;
}

/**
 * Wraps a CDN factory so every package URL it makes names an EXACT version
 * (`react@18.3.1`, never `react@^18` or `react@latest`): the URL is then immutable,
 * so a cache may keep its response forever and a reload can be served offline. The
 * wrapped factory still builds the URLs; only the ranges it is given change.
 */
export function createPinnedCdnFactory(inner: PackageCdnFactory, options: PinnedCdnOptions = {}): PackageCdnFactory {
  const origin = (options.origin ?? inner.origins?.[0] ?? ESM_SH_ORIGIN).replace(/\/+$/, '');
  const pinAll = async (dependencies: Record<string, string>, roots?: readonly string[]) => {
    const manifests: Record<string, PackageDependencyFields> = {};
    const lookup = { ...options, origin, manifests, ...(roots ? { roots } : {}) };
    const pinned = await pinDependencyRanges(dependencies, lookup);
    return { pinned: options.transitive ? await pinTransitiveDependencies(pinned, lookup) : pinned, manifests };
  };
  // The injected `fetch` serves the inner factory's manifest loads too: one fetcher for every request the pinning makes.
  const factory = async (dependencies: Record<string, string>, build: FactoryBuildOptions) => {
    const { pinned, manifests } = await pinAll(dependencies, build.roots);
    return inner(pinned, { ...build, manifests, ...(options.fetch ? { fetch: options.fetch } : {}) });
  };
  return Object.assign(factory, inner.origins ? { origins: inner.origins } : {});
}
