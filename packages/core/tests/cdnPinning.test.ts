/**
 * regressions from the validation harness (validation/specs/04-packages.spec.ts):
 * - offline: every CDN URL the preview requests must name an exact version, or the module cache cannot keep it
 *   (`react-refresh/runtime` was bare; `scheduler@^0.23.2` was esm.sh's own link for react-dom's dependency);
 * - package proxy: it served react-refresh's production build in dev, and linked `react` by a URL other than the app's.
 */
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
import { createEsbuildBundler } from '../src/bundler.js';
import { DevServer } from '../src/devServer.js';
import { REACT_REFRESH_VERSION, refreshRuntimePins } from '../src/hot/reactRefresh.js';
import { createEsmShCdn, createEsmShCdnFactory, type PackageCdnFactory } from '../src/packageCdn.js';
import { packageToEsm } from '../src/packageEsm.js';
import { createPinnedCdnFactory, pinTransitiveDependencies } from '../src/pinnedPackageCdn.js';
import { VirtualFileSystem } from '../src/vfs.js';
import { project, styles, text, transformer } from './helpers.js';

/** A CDN whose URL spells the version it was given for a package (`name@version`), or the bare name. */
const recordingCdn = (seen: Array<Record<string, string>>): PackageCdnFactory => (dependencies) => {
  seen.push({ ...dependencies });
  return { urlFor: (name, subpath) => `https://cdn.test/${name}${dependencies[name] ? `@${dependencies[name]}` : ''}${subpath}` };
};

function reactProject(extra: Record<string, string> = {}): VirtualFileSystem {
  return project({
    'package.json': JSON.stringify({ dependencies: { react: '18.3.1', 'react-dom': '18.3.1', ...extra } }),
    'tsconfig.json': '{ "compilerOptions": { "jsx": "react-jsx" } }',
    'index.html': '<!doctype html><html><head></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
    'src/main.tsx': `import { createRoot } from 'react-dom/client';\ncreateRoot(document.getElementById('root')!).render(<p />);`,
  });
}

describe('the react-refresh runtime URL', () => {
  it('regression: names an exact version when the project does not declare react-refresh', async () => {
    const seen: Array<Record<string, string>> = [];
    const server = new DevServer({ fs: reactProject(), transformer, base: '/__bfwc/p1/', cdn: recordingCdn(seen), styles });
    const page = text((await server.handle('/')).body);
    expect(page).toContain(`import * as runtime from "https://cdn.test/react-refresh@${REACT_REFRESH_VERSION}/runtime"`);
    expect(REACT_REFRESH_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("keeps the project's own range for react-refresh when it declares one", async () => {
    const seen: Array<Record<string, string>> = [];
    const server = new DevServer({ fs: reactProject({ 'react-refresh': '0.17.0' }), transformer, base: '/__bfwc/p1/', cdn: recordingCdn(seen), styles });
    expect(text((await server.handle('/')).body)).toContain('https://cdn.test/react-refresh@0.17.0/runtime');
  });

  it('refreshRuntimePins pins only what the project leaves undeclared', () => {
    expect(refreshRuntimePins({ react: '18.3.1' })).toEqual({ 'react-refresh': REACT_REFRESH_VERSION });
    expect(refreshRuntimePins({ 'react-refresh': '^0.14.0' })).toEqual({});
  });
});

describe('pinTransitiveDependencies', () => {
  /** `<origin>/<name>@<range>/package.json` → the manifest of `versions[name]`. */
  function cdn(versions: Record<string, string>, manifests: Record<string, object>) {
    const urls: string[] = [];
    const fetch = async (url: string) => {
      urls.push(url);
      const name = url.replace(/^https:\/\/[^/]+\//, '').replace(/@[^/]+\/package\.json$/, '');
      return { ok: versions[name] !== undefined, json: async () => ({ name, version: versions[name], ...manifests[name] }) };
    };
    return { urls, fetch };
  }

  it("regression: pins the undeclared package a declared one depends on (react-dom's scheduler) to its exact version", async () => {
    const fake = cdn({ react: '18.3.1', 'react-dom': '18.3.1', scheduler: '0.23.2' }, { 'react-dom': { dependencies: { scheduler: '^0.23.2' } } });
    const pinned = await pinTransitiveDependencies({ react: '18.3.1', 'react-dom': '18.3.1' }, { origin: 'https://trans-a.test', fetch: fake.fetch });
    expect(pinned).toEqual({ react: '18.3.1', 'react-dom': '18.3.1', scheduler: '0.23.2' });
  });

  it('regression: pins the whole closure, not one level (peer and optional dependencies included)', async () => {
    const fake = cdn(
      { app: '1.0.0', mid: '2.0.0', leaf: '3.0.0', peer: '4.0.0', opt: '5.0.0' },
      { app: { dependencies: { mid: '^2.0.0' } }, mid: { dependencies: { leaf: '^3.0.0' }, peerDependencies: { peer: '^4.0.0' } }, leaf: { optionalDependencies: { opt: '^5.0.0' } } },
    );
    const pinned = await pinTransitiveDependencies({ app: '1.0.0' }, { origin: 'https://trans-closure.test', fetch: fake.fetch });
    expect(pinned).toEqual({ app: '1.0.0', mid: '2.0.0', leaf: '3.0.0', peer: '4.0.0', opt: '5.0.0' });
  });

  it('leaves out what it cannot resolve and what two packages ask for at different ranges', async () => {
    const fake = cdn(
      { a: '1.0.0', b: '1.0.0', shared: '2.0.0' },
      { a: { dependencies: { shared: '^2.0.0', gone: '^1.0.0' } }, b: { dependencies: { shared: '^1.0.0' } } },
    );
    const pinned = await pinTransitiveDependencies({ a: '1.0.0', b: '1.0.0' }, { origin: 'https://trans-b.test', fetch: fake.fetch });
    expect(pinned).toEqual({ a: '1.0.0', b: '1.0.0' });
  });

  it('is only done when asked for: the default factory makes no extra requests', async () => {
    const fake = cdn({ react: '18.3.1' }, {});
    const factory = createPinnedCdnFactory(createEsmShCdnFactory({ origin: 'https://trans-c.test' }), { fetch: fake.fetch });
    await factory({ react: '^18' }, { dev: false });
    expect(fake.urls).toEqual(['https://trans-c.test/react@^18/package.json']);
  });

  it('regression: with `transitive`, the URL that carries the dependency names it exactly', async () => {
    const fake = cdn({ react: '18.3.1', 'react-dom': '18.3.1', scheduler: '0.23.2' }, { 'react-dom': { dependencies: { scheduler: '^0.23.2' }, peerDependencies: { react: '^18.3.1' } } });
    const factory = createPinnedCdnFactory(createEsmShCdnFactory({ origin: 'https://trans-d.test' }), { fetch: fake.fetch, transitive: true });
    const built = await factory({ react: '^18', 'react-dom': '^18' }, { dev: true });
    const url = built.urlFor('react-dom', '/client');
    expect(decodeURIComponent(url)).toContain('scheduler@0.23.2');
    expect(decodeURIComponent(url)).not.toMatch(/@[\^~]/);
  });
});

describe('createEsmShCdn exactPinsOnly (the package proxy)', () => {
  const dependencies = { react: '18.3.1', 'react-dom': '18.3.1', vite: '5.4.11' };

  it('regression: an unresolved range never reaches deps=; it is dropped and reported', () => {
    const warnings: string[] = [];
    const cdn = createEsmShCdn({ origin: 'https://proxy.test', dependencies: { react: '18.3.1', lodash: '^4.17.0', local: 'workspace:*' }, exactPinsOnly: true, warn: (message) => warnings.push(message) });
    const url = cdn.urlFor('react', '');
    expect(url).toBe('https://proxy.test/react@18.3.1?dev');
    expect(decodeURIComponent(url)).not.toMatch(/[\^~]/);
    expect(cdn.urlFor('lodash', '')).toBe('https://proxy.test/lodash@^4.17.0?deps=react%4018.3.1&dev');
    expect(cdn.urlFor('local', '')).not.toMatch(/deps=[^&]*(lodash|local)/);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('lodash@^4.17.0');
  });

  it('a normalised exact version (v-prefixed) is sent as the exact version, with no warning', () => {
    const warnings: string[] = [];
    const cdn = createEsmShCdn({ origin: 'https://proxy.test', dependencies: { react: 'v18.3.1' }, exactPinsOnly: true, warn: (message) => warnings.push(message) });
    expect(cdn.urlFor('lodash', '')).toContain('deps=react%4018.3.1');
    expect(warnings).toEqual([]);
  });

  it('default (esm.sh): a declared package still carries only the pins it links to', () => {
    const cdn = createEsmShCdn({ origin: 'https://esm.test', dependencies, manifests: { react: {}, 'react-dom': { peerDependencies: { react: '18.3.1' } }, vite: {} } });
    expect(cdn.urlFor('react', '')).toBe('https://esm.test/react@18.3.1?dev');
    expect(cdn.urlFor('react-dom', '')).toBe('https://esm.test/react-dom@18.3.1?deps=react%4018.3.1&dev');
  });
});

describe('packageToEsm: a NODE_ENV entry shim', () => {
  const files = {
    'package.json': JSON.stringify({ name: 'shim', version: '1.0.0', main: 'runtime.js' }),
    'runtime.js': `if (process.env.NODE_ENV === 'production') {\n  module.exports = require('./cjs/runtime.production.min.js');\n} else {\n  module.exports = require('./cjs/runtime.development.js');\n}\n`,
    'cjs/runtime.production.min.js': `throw Error('React Refresh runtime should not be included in the production bundle.');`,
    'cjs/runtime.development.js': `exports.injectIntoGlobalHook = function () { return 'dev'; };`,
  };
  const build = (dev: boolean) => {
    const fs = new VirtualFileSystem();
    fs.writeTree(files, '/node_modules/shim');
    return packageToEsm({ fs, name: 'shim', subpath: '', dev, bundler: createEsbuildBundler(esbuild), importUrl: (name, subpath) => `/${name}@1.0.0${subpath}`, isBuiltin: () => false });
  };

  it('regression: the development build never loads the production one (its top-level throw)', async () => {
    const code = await build(true);
    expect(code).not.toContain('should not be included in the production bundle');
    expect(code).toContain('injectIntoGlobalHook');
  });

  it('the production build loads only the production one', async () => {
    const code = await build(false);
    expect(code).toContain('should not be included in the production bundle');
    expect(code).not.toContain('injectIntoGlobalHook');
  });
});
