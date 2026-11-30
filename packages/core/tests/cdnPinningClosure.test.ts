/**
 * regressions: the transitive closure the offline CDN pins (validation 04-packages offline case) must be bounded, rooted at the
 * app's runtime dependencies, free of platform-only packages, never force a wrong major, read each manifest once, and be the
 * SAME set online and offline.
 */
import { describe, expect, it } from 'vitest';
import { MAX_DEPS_PINS, createEsmShCdn } from '../src/packageCdn.js';
import { createMemoryCache } from '../src/installer/registry.js';
import { pinTransitiveDependencies } from '../src/pinnedPackageCdn.js';

interface Pkg {
  version: string;
  fields?: object;
}

/** A CDN serving `<origin>/<name>@<range>/package.json`: the version is `registry[name].version`, whatever the range. */
function cdn(registry: Record<string, Pkg>) {
  const urls: string[] = [];
  const fetch = async (url: string) => {
    urls.push(url);
    const name = url.replace(/^https:\/\/[^/]+\//, '').replace(/@[^/]+\/package\.json$/, '');
    const pkg = registry[name];
    return { ok: pkg !== undefined, json: async () => ({ name, version: pkg?.version, ...pkg?.fields }) };
  };
  return { urls, fetch };
}

let origins = 0;
const origin = () => `https://closure-${origins++}.test`;

describe('pinTransitiveDependencies: bounds and rules', () => {
  it('regression: react-dom pins its scheduler, deterministically', async () => {
    const fake = cdn({ react: { version: '18.3.1' }, 'react-dom': { version: '18.3.1', fields: { dependencies: { scheduler: '^0.23.2', 'loose-envify': '^1.1.0' }, peerDependencies: { react: '^18.3.1' } } }, scheduler: { version: '0.23.2' }, 'loose-envify': { version: '1.4.0' } });
    const first = await pinTransitiveDependencies({ react: '18.3.1', 'react-dom': '18.3.1' }, { origin: origin(), fetch: fake.fetch });
    const second = await pinTransitiveDependencies({ 'react-dom': '18.3.1', react: '18.3.1' }, { origin: origin(), fetch: fake.fetch });
    expect(first).toEqual({ react: '18.3.1', 'react-dom': '18.3.1', 'loose-envify': '1.4.0', scheduler: '0.23.2' });
    expect(Object.keys(second).sort()).toEqual(Object.keys(first).sort());
  });

  it('regression: starts from the roots (runtime dependencies), not from every pinned package (tooling)', async () => {
    const fake = cdn({ app: { version: '1.0.0', fields: { dependencies: { used: '^1.0.0' } } }, tool: { version: '1.0.0', fields: { dependencies: { toolchain: '^1.0.0' } } }, used: { version: '1.0.0' }, toolchain: { version: '1.0.0' } });
    const pinned = await pinTransitiveDependencies({ app: '1.0.0', tool: '1.0.0' }, { origin: origin(), fetch: fake.fetch, roots: ['app'] });
    expect(pinned).toEqual({ app: '1.0.0', tool: '1.0.0', used: '1.0.0' });
  });

  it('regression: a platform-only optional package (os/cpu) is not pinned', async () => {
    const fake = cdn({
      esbuild: { version: '0.24.0', fields: { optionalDependencies: { '@esbuild/win32-x64': '0.24.0', portable: '^1.0.0' } } },
      '@esbuild/win32-x64': { version: '0.24.0', fields: { os: ['win32'], cpu: ['x64'] } },
      portable: { version: '1.0.0' },
    });
    const pinned = await pinTransitiveDependencies({ esbuild: '0.24.0' }, { origin: origin(), fetch: fake.fetch });
    expect(pinned).toEqual({ esbuild: '0.24.0', portable: '1.0.0' });
  });

  it('regression: a pin of ours that a deeper package cannot accept is withdrawn, never a forced wrong major', async () => {
    const fake = cdn({
      app: { version: '1.0.0', fields: { dependencies: { a: '^1.0.0', shared: '^2.0.0' } } },
      a: { version: '1.0.0', fields: { dependencies: { shared: '^1.0.0' } } },
      shared: { version: '2.5.0' },
    });
    const pinned = await pinTransitiveDependencies({ app: '1.0.0' }, { origin: origin(), fetch: fake.fetch });
    // shared is wanted at ^2 by app (level one) and pinned at 2.5.0; `a` (level two) needs ^1: the pin goes, `a` still pinned
    expect(pinned).toEqual({ app: '1.0.0', a: '1.0.0' });
  });

  it('regression: each package manifest is read once', async () => {
    const fake = cdn({ app: { version: '1.0.0', fields: { dependencies: { dep: '^1.0.0' } } }, dep: { version: '1.0.0' } });
    await pinTransitiveDependencies({ app: '1.0.0' }, { origin: origin(), fetch: fake.fetch });
    const manifestReads = fake.urls.filter((url) => url.includes('/dep@'));
    expect(manifestReads).toHaveLength(1);
  });

  it('regression: the pin set is the same offline as online (dependency fields are kept beside the resolutions)', async () => {
    const registry = { app: { version: '1.0.0', fields: { dependencies: { mid: '^1.0.0' } } }, mid: { version: '1.2.0', fields: { dependencies: { leaf: '^1.0.0' } } }, leaf: { version: '1.0.1' } };
    const store = createMemoryCache();
    const base = origin();
    const online = await pinTransitiveDependencies({ app: '1.0.0' }, { origin: base, fetch: cdn(registry).fetch, store });
    const offline = cdn({});
    const again = await pinTransitiveDependencies({ app: '1.0.0' }, { origin: base, fetch: offline.fetch, store });
    expect(again).toEqual(online);
    expect(again).toEqual({ app: '1.0.0', mid: '1.2.0', leaf: '1.0.1' });
    expect(offline.urls).toEqual([]);
  });

  it('regression: past MAX_DEPS_PINS it stops and names what it left out', async () => {
    const registry: Record<string, Pkg> = { root: { version: '1.0.0', fields: { dependencies: Object.fromEntries(Array.from({ length: MAX_DEPS_PINS + 3 }, (_, i) => [`d${String(i).padStart(3, '0')}`, '^1.0.0'])) } } };
    for (let i = 0; i < MAX_DEPS_PINS + 3; i++) registry[`d${String(i).padStart(3, '0')}`] = { version: '1.0.0' };
    const warnings: string[] = [];
    const pinned = await pinTransitiveDependencies({ root: '1.0.0' }, { origin: origin(), fetch: cdn(registry).fetch, warn: (message) => warnings.push(message) });
    expect(Object.keys(pinned)).toHaveLength(MAX_DEPS_PINS);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`d${String(MAX_DEPS_PINS - 1).padStart(3, '0')}`);
    expect(warnings[0]).toContain(`d${String(MAX_DEPS_PINS + 2).padStart(3, '0')}`);
  });
});

describe('createEsmShCdn deps cap', () => {
  it('regression: a URL never carries more than MAX_DEPS_PINS pins, and the rest are named once', () => {
    const dependencies = Object.fromEntries(Array.from({ length: MAX_DEPS_PINS + 2 }, (_, i) => [`p${String(i).padStart(3, '0')}`, '1.0.0']));
    const warnings: string[] = [];
    const cdnUrl = createEsmShCdn({ origin: 'https://cap.test', dependencies, warn: (message) => warnings.push(message) }).urlFor('undeclared', '');
    expect(decodeURIComponent(cdnUrl.split('deps=')[1]!.split('&')[0]!).split(',')).toHaveLength(MAX_DEPS_PINS);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`p${String(MAX_DEPS_PINS + 1).padStart(3, '0')}`);
  });
});
