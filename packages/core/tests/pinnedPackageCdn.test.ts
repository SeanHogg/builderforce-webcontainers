import { describe, expect, it } from 'vitest';
import { createEsmShCdnFactory } from '../src/packageCdn.js';
import { createPinnedCdnFactory, pinDependencyRanges } from '../src/pinnedPackageCdn.js';
import { createMemoryCache } from '../src/installer/registry.js';

/** A fake CDN: `<origin>/<name>@<range>/package.json` answers with the version in `versions[name]`. Each test uses its own origin (manifests are memoised per URL). */
function fakeCdn(versions: Record<string, string>, fields: Record<string, object> = {}) {
  const urls: string[] = [];
  const fetch = async (url: string) => {
    urls.push(url);
    const name = url.replace(/^https:\/\/[^/]+\//, '').replace(/@[^/]+\/package\.json$/, '');
    const version = versions[name];
    return { ok: version !== undefined, json: async () => ({ name, version, ...fields[name] }) };
  };
  return { urls, fetch };
}

const BUILD = { dev: false };

describe('pinDependencyRanges', () => {
  it('replaces a range by the exact version the CDN resolves it to', async () => {
    const cdn = fakeCdn({ react: '18.3.1', vue: '3.5.13' });
    const pinned = await pinDependencyRanges({ react: '^18', vue: 'latest' }, { origin: 'https://pin-a.test', fetch: cdn.fetch });
    expect(pinned).toEqual({ react: '18.3.1', vue: '3.5.13' });
  });

  it('keeps an exact version without asking the CDN', async () => {
    const cdn = fakeCdn({});
    const pinned = await pinDependencyRanges({ react: '18.3.1', lodash: 'v4.17.21' }, { origin: 'https://pin-b.test', fetch: cdn.fetch });
    expect(pinned).toEqual({ react: '18.3.1', lodash: '4.17.21' });
    expect(cdn.urls).toEqual([]);
  });

  it('leaves what the CDN cannot fetch (workspace:, file:, git) and what it cannot resolve', async () => {
    const cdn = fakeCdn({});
    const pinned = await pinDependencyRanges({ local: 'workspace:*', other: 'file:../x', gone: '^1.0.0' }, { origin: 'https://pin-c.test', fetch: cdn.fetch });
    expect(pinned).toEqual({ local: 'workspace:*', other: 'file:../x', gone: '^1.0.0' });
    expect(cdn.urls).toEqual(['https://pin-c.test/gone@^1.0.0/package.json']);
  });

  it('remembers a resolution in the store for the max age, then looks it up again', async () => {
    const store = createMemoryCache();
    let now = 1_000;
    const first = fakeCdn({ react: '18.3.1' });
    await pinDependencyRanges({ react: '^18' }, { origin: 'https://pin-d.test', fetch: first.fetch, store, now: () => now, maxAgeMs: 60_000 });
    const fresh = fakeCdn({ react: '18.9.9' });
    now = 30_000;
    expect(await pinDependencyRanges({ react: '^18' }, { origin: 'https://pin-d.test', fetch: fresh.fetch, store, now: () => now, maxAgeMs: 60_000 })).toEqual({ react: '18.3.1' });
    expect(fresh.urls).toEqual([]);
  });

  it('regression: an offline reload keeps the stored resolution, even a stale one', async () => {
    const store = createMemoryCache();
    let now = 0;
    const online = fakeCdn({ react: '18.3.1' });
    await pinDependencyRanges({ react: '^18' }, { origin: 'https://pin-e.test', fetch: online.fetch, store, now: () => now, maxAgeMs: 1_000 });
    now = 10 * 60_000;
    const offline = fakeCdn({}); // every lookup fails
    const pinned = await pinDependencyRanges({ react: '^18' }, { origin: 'https://pin-e.test/', fetch: offline.fetch, store, now: () => now, maxAgeMs: 1_000 });
    expect(pinned).toEqual({ react: '18.3.1' });
  });

  it('ignores a corrupt store entry', async () => {
    const store = createMemoryCache();
    await store.put('resolved:https://pin-f.test/react@^18', new TextEncoder().encode('not json'));
    const cdn = fakeCdn({ react: '18.3.1' });
    expect(await pinDependencyRanges({ react: '^18' }, { origin: 'https://pin-f.test', fetch: cdn.fetch, store })).toEqual({ react: '18.3.1' });
  });
});

describe('createPinnedCdnFactory', () => {
  it('builds package URLs at the exact version, so they are immutable', async () => {
    const cdn = fakeCdn({ react: '18.3.1', 'react-dom': '18.3.1' }, { 'react-dom': { peerDependencies: { react: '^18' } } });
    const factory = createPinnedCdnFactory(createEsmShCdnFactory({ origin: 'https://pin-g.test' }), { fetch: cdn.fetch });
    const built = await factory({ react: '^18', 'react-dom': '^18' }, BUILD);
    expect(built.urlFor('react', '')).toBe('https://pin-g.test/react@18.3.1');
    expect(built.urlFor('react-dom', '/client')).toBe('https://pin-g.test/react-dom@18.3.1/client?deps=react%4018.3.1');
  });

  it('regression: an unresolved range still produces a range URL (never a guessed version)', async () => {
    const factory = createPinnedCdnFactory(createEsmShCdnFactory({ origin: 'https://pin-h.test' }), { fetch: fakeCdn({}).fetch });
    const built = await factory({ react: '^18' }, BUILD);
    expect(built.urlFor('react', '')).toBe('https://pin-h.test/react@^18');
  });

  it("carries the wrapped factory's origins and resolves against its origin", async () => {
    const cdn = fakeCdn({ react: '18.3.1' });
    const factory = createPinnedCdnFactory(createEsmShCdnFactory({ origin: 'https://pin-i.test/' }), { fetch: cdn.fetch });
    expect(factory.origins).toEqual(['https://pin-i.test']);
    await factory({ react: '^18' }, BUILD);
    expect(cdn.urls).toEqual(['https://pin-i.test/react@^18/package.json']);
  });
});
