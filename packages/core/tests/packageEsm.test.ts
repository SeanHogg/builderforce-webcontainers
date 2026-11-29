import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
import { createEsbuildBundler } from '../src/bundler.js';
import { PackageEsmError, packageToEsm } from '../src/packageEsm.js';
import { VirtualFileSystem } from '../src/vfs.js';

const bundler = createEsbuildBundler(esbuild);

/** A package unpacked where the proxy puts it: `/node_modules/<name>/`. */
function installed(name: string, files: Record<string, string>): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  fs.writeTree(files, `/node_modules/${name}`);
  return fs;
}

function toEsm(fs: VirtualFileSystem, name: string, options: { subpath?: string; dev?: boolean } = {}) {
  return packageToEsm({
    fs,
    name,
    subpath: options.subpath ?? '',
    dev: options.dev ?? true,
    bundler,
    importUrl: (dep, subpath) => `/${dep}@1.0.0${subpath}`,
    isBuiltin: (n) => n === 'path' || n === 'fs',
  });
}

describe('packageToEsm: CommonJS packages', () => {
  const fs = installed('lib-cjs', {
    'package.json': JSON.stringify({ name: 'lib-cjs', version: '1.0.0', main: 'index.js' }),
    'index.js': `module.exports = require('./impl');`,
    'impl.js': `const dep = require('dep-pkg'); const path = require('path'); exports.hello = () => dep.name + path.sep; exports.env = process.env.NODE_ENV;`,
  });

  it('bundles its own files and keeps other packages as imports of their proxy URL', async () => {
    const code = await toEsm(fs, 'lib-cjs');
    expect(code).toContain('"/dep-pkg@1.0.0"');
    expect(code).toContain('"path"');
    expect(code).not.toContain('./impl');
  });

  it('exports module.exports as default and the names a static scan finds', async () => {
    const code = await toEsm(fs, 'lib-cjs');
    expect(code).toMatch(/export\s*\{[^}]*\bdefault\b/);
    expect(code).toMatch(/export\s*\{[^}]*\bhello\b/);
    expect(code).toMatch(/export\s*\{[^}]*\benv\b/);
  });

  it('defines NODE_ENV from `dev`', async () => {
    expect(await toEsm(fs, 'lib-cjs', { dev: true })).toContain('"development"');
    expect(await toEsm(fs, 'lib-cjs', { dev: false })).toContain('"production"');
  });
});

describe('packageToEsm: ES module packages', () => {
  const fs = installed('lib-esm', {
    'package.json': JSON.stringify({
      name: 'lib-esm',
      version: '1.0.0',
      type: 'module',
      exports: { '.': { import: './dist/index.js', require: './dist/index.cjs' }, './client': './dist/client.js' },
    }),
    'dist/index.js': `import { shared } from './shared.js'; export const main = 'main:' + shared;`,
    'dist/shared.js': `export const shared = 'shared';`,
    'dist/client.js': `import react from 'react'; export const client = react;`,
    'dist/index.cjs': `exports.main = 'cjs';`,
  });

  it('resolves `exports` conditions for a browser (import, not require) and keeps named exports', async () => {
    const code = await toEsm(fs, 'lib-esm');
    expect(code).toContain('main:');
    expect(code).not.toContain("'cjs'");
    expect(code).toMatch(/export\s*\{[^}]*\bmain\b/);
  });

  it('serves a subpath through `exports` and imports other packages by URL', async () => {
    const code = await toEsm(fs, 'lib-esm', { subpath: '/client' });
    expect(code).toContain('"/react@1.0.0"');
    expect(code).not.toContain('main:');
  });

  it('refuses a subpath the package does not export', async () => {
    await expect(toEsm(fs, 'lib-esm', { subpath: '/private' })).rejects.toMatchObject({ code: 'unresolved' });
  });

  it('prefers a `module` build for a root import when there is no `exports`', async () => {
    const legacy = installed('legacy', {
      'package.json': JSON.stringify({ name: 'legacy', main: 'cjs.js', module: 'esm.js' }),
      'cjs.js': `exports.kind = 'cjs-build';`,
      'esm.js': `export const kind = 'esm-build';`,
    });
    const code = await toEsm(legacy, 'legacy');
    expect(code).toContain('esm-build');
    expect(code).not.toContain('cjs-build');
  });
});

describe('packageToEsm: what one module URL cannot serve', () => {
  it('regression: a package that import()s its own files is refused with a typed error, not served broken', async () => {
    const fs = installed('lazy', {
      'package.json': JSON.stringify({ name: 'lazy', type: 'module', main: 'index.js' }),
      'index.js': `export const load = () => import('./other.js');`,
      'other.js': `export const other = 1;`,
    });
    const error = await toEsm(fs, 'lazy').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PackageEsmError);
    expect((error as PackageEsmError).code).toBe('code-splitting');
  });

  it('refuses a non-JavaScript file the module imports', async () => {
    const fs = installed('assets', {
      'package.json': JSON.stringify({ name: 'assets', main: 'index.js' }),
      'index.js': `exports.logo = require('./logo.png');`,
      'logo.png': 'binary',
    });
    await expect(toEsm(fs, 'assets')).rejects.toMatchObject({ code: 'unsupported-file' });
  });
});
