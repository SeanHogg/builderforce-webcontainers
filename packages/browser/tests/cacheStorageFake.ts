/** An in-memory Cache Storage for tests: named caches of URL -> Response, with the calls recorded. */
export interface FakeCacheStorage extends CacheStorage {
  /** Cache name -> URL -> stored response. */
  readonly stores: Map<string, Map<string, Response>>;
  /** Every `match` the caches answered, as `<cache name> <url>`. */
  readonly matches: string[];
}

export function fakeCacheStorage(options: { failOpen?: boolean } = {}): FakeCacheStorage {
  const stores = new Map<string, Map<string, Response>>();
  const matches: string[] = [];
  const storage = {
    stores,
    matches,
    async open(name: string) {
      if (options.failOpen) throw new Error('blocked');
      const entries = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, entries);
      return {
        async match(url: string) {
          matches.push(`${name} ${url}`);
          return entries.get(url)?.clone();
        },
        async put(url: string, response: Response) {
          entries.set(url, response);
        },
      } as unknown as Cache;
    },
  };
  return storage as unknown as FakeCacheStorage;
}
