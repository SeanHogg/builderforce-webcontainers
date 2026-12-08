import { cacheStorageOpener } from './packageCache.js';

/** Cache Storage name for package-CDN module responses (the installer's tarballs live in `bfwc-packages`). */
export const CDN_MODULE_CACHE_NAME = 'bfwc-cdn-modules-v1';

/** An exact version: `1.2.3`, `1.2.3-beta.1`. Never a range, a tag or a partial version. */
const EXACT = '\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?';
/** `/<name>@<exact>/…`, or `/@scope/<name>@<exact>/…`, optionally behind esm.sh's `/v135/` or `/stable/` build prefix. */
const IMMUTABLE_PATH = new RegExp(`^/(?:(?:v\\d+|stable)/)?(?:@[^/@]+/)?[^/@]+@${EXACT}(?:/|$)`);
const EXACT_PIN = new RegExp(`^(?:@[^/@]+/)?[^/@]+@${EXACT}$`);

/**
 * Whether the response at `url` can never change: its path names an exact
 * package version, and so does every `deps=` pin in its query (`deps=react@^18`
 * would pick whatever react is current). A range, `latest` or a bare name is not.
 */
export function isImmutableModuleUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!IMMUTABLE_PATH.test(parsed.pathname)) return false;
  const deps = parsed.searchParams.get('deps');
  return !deps || deps.split(',').every((pin) => EXACT_PIN.test(pin));
}

export interface CdnModuleCacheOptions {
  /** The CDN origins (`https://esm.sh`) whose immutable modules are cached. Others pass through untouched. */
  origins: readonly string[];
  /** Defaults to the real Cache Storage cache `CDN_MODULE_CACHE_NAME`. */
  open?: () => Promise<Cache | undefined>;
  fetch?: (request: Request) => Promise<Response>;
}

export interface CdnModuleCache {
  /** Whether `request` is a cacheable CDN module load (GET, a CDN origin, an exact-version URL). */
  handles(request: Request): boolean;
  /** The cached response or the network's. A fetch TypeError is rethrown and disables later interception. */
  respond(request: Request): Promise<Response>;
}

/**
 * Keeps package-CDN module responses in Cache Storage, keyed by their full URL,
 * which names the resolved version: a reload then loads every module with zero
 * network requests. Only immutable URLs are stored, so an entry never goes stale
 * and is never evicted by us; a range or `latest` request always goes to the network.
 */
export function createCdnModuleCache(options: CdnModuleCacheOptions): CdnModuleCache {
  const origins = new Set(options.origins.map((origin) => origin.toLowerCase()));
  const open = options.open ?? cacheStorageOpener(CDN_MODULE_CACHE_NAME);
  const network = options.fetch ?? ((request: Request) => fetch(request));
  let bypass = false;
  return {
    handles: (request) => !bypass && request.method === 'GET' && !request.headers.has('range') && origins.has(safeOrigin(request.url)) && isImmutableModuleUrl(request.url),
    async respond(request) {
      const cache = await open();
      // esm.sh varies on User-Agent; the URL already names the build, so a hit is a hit.
      const hit = await cache?.match(request.url, { ignoreVary: true }).catch(() => undefined);
      if (hit) return hit;
      let response: Response;
      try {
        response = await network(request);
      } catch (error) {
        if (error instanceof TypeError) bypass = true;
        throw error;
      }
      // `no-store` (the package proxy's answer for a degraded build) is never kept, whatever the URL looks like.
      if (cache && response.status === 200 && !/no-store/i.test(response.headers.get('cache-control') ?? '')) await cache.put(request.url, response.clone()).catch(() => undefined); // quota errors just skip caching
      return response;
    },
  };
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return '';
  }
}
