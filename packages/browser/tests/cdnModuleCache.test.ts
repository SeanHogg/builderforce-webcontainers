import { describe, expect, it } from 'vitest';
import { CDN_MODULE_CACHE_NAME, createCdnModuleCache, isImmutableModuleUrl } from '../src/cdnModuleCache.js';
import { cacheStorageOpener } from '../src/packageCache.js';
import { fakeCacheStorage } from './cacheStorageFake.js';

const ESM = 'https://esm.sh';

describe('isImmutableModuleUrl', () => {
  it('accepts a URL whose path names an exact version', () => {
    expect(isImmutableModuleUrl(`${ESM}/react@18.3.1`)).toBe(true);
    expect(isImmutableModuleUrl(`${ESM}/react-dom@18.3.1/client`)).toBe(true);
    expect(isImmutableModuleUrl(`${ESM}/@scope/pkg@1.0.0-beta.2/sub/file.mjs`)).toBe(true);
    expect(isImmutableModuleUrl(`${ESM}/v135/react@18.3.1/es2022/react.mjs`)).toBe(true);
    expect(isImmutableModuleUrl(`${ESM}/stable/react@18.3.1/es2022/react.mjs`)).toBe(true);
    expect(isImmutableModuleUrl(`${ESM}/react-dom@18.3.1/client?deps=react%4018.3.1,scheduler%400.23.2&dev`)).toBe(true);
  });

  it('refuses ranges, tags and unversioned packages', () => {
    for (const url of [`${ESM}/react@^18`, `${ESM}/react@latest`, `${ESM}/react`, `${ESM}/react@18`, `${ESM}/react@18.3`, `${ESM}/react@18.3.x/client`, `${ESM}/`]) {
      expect(isImmutableModuleUrl(url), url).toBe(false);
    }
  });

  it('refuses a URL whose deps pins are not exact', () => {
    expect(isImmutableModuleUrl(`${ESM}/react-dom@18.3.1?deps=react@^18`)).toBe(false);
    expect(isImmutableModuleUrl(`${ESM}/react-dom@18.3.1?deps=react`)).toBe(false);
  });

  it('refuses what is not a URL', () => {
    expect(isImmutableModuleUrl('react@18.3.1')).toBe(false);
  });
});

function setup(origins: string[] = [ESM]) {
  const storage = fakeCacheStorage();
  const fetched: string[] = [];
  const cache = createCdnModuleCache({
    origins,
    open: cacheStorageOpener(CDN_MODULE_CACHE_NAME, storage),
    fetch: async (request) => {
      fetched.push(request.url);
      return new Response(`module ${request.url}`, { status: 200, headers: { 'content-type': 'text/javascript' } });
    },
  });
  return { storage, fetched, cache };
}

const get = (url: string, init?: RequestInit) => new Request(url, init);

describe('createCdnModuleCache', () => {
  it('handles only GETs of immutable URLs on a CDN origin', () => {
    const { cache } = setup();
    expect(cache.handles(get(`${ESM}/react@18.3.1`))).toBe(true);
    expect(cache.handles(get(`${ESM}/react@^18`))).toBe(false);
    expect(cache.handles(get(`${ESM}/react@18.3.1`, { method: 'POST', body: 'x' }))).toBe(false);
    expect(cache.handles(get('https://other.example/react@18.3.1'))).toBe(false);
    expect(cache.handles(get(`${ESM}/react@18.3.1`, { headers: { Range: 'bytes=0-9' } }))).toBe(false);
  });

  it('the second load of a module is served from Cache Storage with zero fetches', async () => {
    const { cache, fetched, storage } = setup();
    const url = `${ESM}/react@18.3.1/es2022/react.mjs`;
    expect(await (await cache.respond(get(url))).text()).toBe(`module ${url}`);
    expect(fetched).toEqual([url]);
    const again = await cache.respond(get(url));
    expect(await again.text()).toBe(`module ${url}`);
    expect(again.headers.get('content-type')).toBe('text/javascript');
    expect(fetched).toEqual([url]);
    expect([...storage.stores.keys()]).toEqual([CDN_MODULE_CACHE_NAME]);
    expect([...storage.stores.get(CDN_MODULE_CACHE_NAME)!.keys()]).toEqual([url]);
  });

  it('keys by the full URL, so another version or query is another entry', async () => {
    const { cache, fetched } = setup();
    await cache.respond(get(`${ESM}/react@18.3.1`));
    await cache.respond(get(`${ESM}/react@18.3.2`));
    await cache.respond(get(`${ESM}/react@18.3.1?dev`));
    expect(fetched).toHaveLength(3);
  });

  it('keeps intercepting after an HTTP error and does not store the failed response', async () => {
    const storage = fakeCacheStorage();
    let calls = 0;
    const cache = createCdnModuleCache({
      origins: [ESM],
      open: cacheStorageOpener(CDN_MODULE_CACHE_NAME, storage),
      fetch: async () => (++calls === 1 ? new Response('unavailable', { status: 500 }) : new Response('ok')),
    });
    const url = `${ESM}/react@18.3.1`;
    expect((await cache.respond(get(url))).status).toBe(500);
    expect(cache.handles(get(url))).toBe(true);
    expect(await (await cache.respond(get(url))).text()).toBe('ok');
    expect(calls).toBe(2);
  });

  it('rethrows a fetch TypeError and stops intercepting later CDN requests', async () => {
    const failure = new TypeError('Failed to fetch');
    const cache = createCdnModuleCache({
      origins: [ESM],
      open: cacheStorageOpener(CDN_MODULE_CACHE_NAME, fakeCacheStorage()),
      fetch: async () => { throw failure; },
    });
    const request = get(`${ESM}/react@18.3.1`);
    expect(cache.handles(request)).toBe(true);
    await expect(cache.respond(request)).rejects.toBe(failure);
    expect(cache.handles(request)).toBe(false);
  });

  it('regression: a range or latest URL is not handled, so it is never written to the cache', async () => {
    const { cache, storage } = setup();
    for (const url of [`${ESM}/react@^18`, `${ESM}/react@latest`, `${ESM}/react`]) expect(cache.handles(get(url))).toBe(false);
    expect(storage.stores.size).toBe(0);
  });

  it('falls back to the network where Cache Storage is unavailable', async () => {
    const fetched: string[] = [];
    const cache = createCdnModuleCache({
      origins: [ESM],
      open: cacheStorageOpener('x', undefined),
      fetch: async (request) => (fetched.push(request.url), new Response('net')),
    });
    const url = `${ESM}/react@18.3.1`;
    expect(await (await cache.respond(get(url))).text()).toBe('net');
    expect(await (await cache.respond(get(url))).text()).toBe('net');
    expect(fetched).toEqual([url, url]);
  });
});
