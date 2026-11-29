import { createEsmShCdnFactory, createMemoryCache, esmShCdnFactory, type PackageCdnFactory } from '@seanhogg/builderforce-webcontainers-core';
import { describe, expect, it } from 'vitest';
import { offlineCdnFactory } from '../src/offlineCdn.js';

const BUILD = { dev: false };

describe('offlineCdnFactory', () => {
  it('regression: `cdnCache: false` is the opt-out, the given cdn untouched', () => {
    const custom: PackageCdnFactory = () => ({ urlFor: (name) => `https://cdn.example.com/${name}` });
    expect(offlineCdnFactory(custom, false)).toBe(custom);
    expect(offlineCdnFactory(undefined, false)).toBeUndefined();
  });

  it('is on by default: esm.sh with its ranges pinned to exact versions', async () => {
    const cdn = offlineCdnFactory(undefined, undefined, createMemoryCache())!;
    expect(cdn.origins).toEqual(esmShCdnFactory.origins);
    const built = await cdn({}, BUILD); // no dependencies: nothing to look up, so no network
    expect(built.urlFor('lodash', '/fp')).toBe('https://esm.sh/lodash/fp');
  });

  it('pins a custom cdn and keeps its origins', async () => {
    const mirror = createEsmShCdnFactory({ origin: 'https://mirror-offline.test' });
    const cdn = offlineCdnFactory(mirror, undefined, createMemoryCache())!;
    expect(cdn.origins).toEqual(['https://mirror-offline.test']);
    const built = await cdn({}, BUILD);
    expect(built.urlFor('vue', '')).toBe('https://mirror-offline.test/vue');
  });
});
