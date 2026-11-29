import type { PackageCache } from './installer/registry.js';
import { parseVersion } from './installer/semver.js';
import { ESM_SH_ORIGIN, isRegistryRange, loadPackageManifests, type ManifestLoadOptions, type PackageCdnFactory } from './packageCdn.js';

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
  fetch?: ManifestLoadOptions['fetch'];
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
export async function pinDependencyRanges(dependencies: Record<string, string>, options: PinnedCdnOptions & { origin: string }): Promise<Record<string, string>> {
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

/**
 * Wraps a CDN factory so every package URL it makes names an EXACT version
 * (`react@18.3.1`, never `react@^18` or `react@latest`): the URL is then immutable,
 * so a cache may keep its response forever and a reload can be served offline. The
 * wrapped factory still builds the URLs; only the ranges it is given change.
 */
export function createPinnedCdnFactory(inner: PackageCdnFactory, options: PinnedCdnOptions = {}): PackageCdnFactory {
  const origin = (options.origin ?? inner.origins?.[0] ?? ESM_SH_ORIGIN).replace(/\/+$/, '');
  const factory = async (dependencies: Record<string, string>, build: { dev: boolean }) =>
    inner(await pinDependencyRanges(dependencies, { ...options, origin }), build);
  return Object.assign(factory, inner.origins ? { origins: inner.origins } : {});
}
