import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { installPackages } from '../../src/installer/install.js';
import { parseDependency } from '../../src/installer/spec.js';
import { fakeRegistry, REGISTRY } from './fakeRegistry.js';

const REGISTRY_PACKAGES = { leaf: { versions: { '1.0.0': {} } } };

async function setup(files: Record<string, string>, cwd = '/app') {
  const registry = await fakeRegistry(REGISTRY_PACKAGES);
  const fs = new VirtualFileSystem();
  fs.writeTree(files);
  const run = (ci = false) => installPackages({ fs, fetch: registry.fetch, registry: REGISTRY, cwd, ci });
  return { fs, run };
}

const lib = (extra: object = {}) => JSON.stringify({ name: 'lib', version: '1.2.3', dependencies: { leaf: '^1.0.0' }, ...extra });

describe('link: and file: directory dependencies', () => {
  it('parses a directory, and still declines a tarball and git spec', () => {
    expect(parseDependency('lib', 'link:../lib')).toMatchObject({ name: 'lib', local: '../lib' });
    expect(parseDependency('lib', 'file:../lib')).toMatchObject({ local: '../lib' });
    expect(() => parseDependency('lib', 'file:../lib.tgz')).toThrow(/only registry packages/);
    // regression: pnpm workspaces (2026-12-16). A `workspace:` spec is a workspace project to link, no longer declined.
    expect(parseDependency('lib', 'workspace:*')).toMatchObject({ name: 'lib', registryName: 'lib', workspace: '*' });
    expect(() => parseDependency('lib', 'git+https://x/y.git')).toThrow(/only registry packages/);
  });

  it('copies a root link: and hoists its registry dependency beside it', async () => {
    const { fs, run } = await setup({
      'app/package.json': JSON.stringify({ name: 'app', dependencies: { lib: 'link:../lib' } }),
      'lib/package.json': lib(),
      'lib/index.js': 'module.exports = 1;',
      'lib/src/deep.js': 'x',
      'lib/node_modules/ignored/index.js': 'no',
    });
    const result = await run();
    expect(fs.readText('/app/node_modules/lib/index.js')).toBe('module.exports = 1;');
    expect(fs.readText('/app/node_modules/lib/src/deep.js')).toBe('x');
    expect(fs.exists('/app/node_modules/lib/node_modules/ignored')).toBe(false);
    expect(fs.isFile('/app/node_modules/leaf/package.json')).toBe(true);
    expect(result.lockfile.packages['node_modules/lib']?.resolved).toBe('file:../lib');
  });

  it('installs a file: directory, and a package with no version as 0.0.0', async () => {
    const { fs, run } = await setup({
      'app/package.json': JSON.stringify({ dependencies: { '@acme/lib': 'file:../lib' } }),
      'lib/package.json': JSON.stringify({ name: '@acme/lib' }),
    });
    const result = await run();
    expect(fs.isFile('/app/node_modules/@acme/lib/package.json')).toBe(true);
    expect(result.lockfile.packages['node_modules/@acme/lib']?.version).toBe('0.0.0');
  });

  it('resolves a link: declared inside a local package against that package', async () => {
    const { fs, run } = await setup({
      'app/package.json': JSON.stringify({ dependencies: { lib: 'link:../lib' } }),
      'lib/package.json': JSON.stringify({ name: 'lib', version: '1.0.0', dependencies: { inner: 'link:../inner' } }),
      'inner/package.json': JSON.stringify({ name: 'inner', version: '1.0.0' }),
      'inner/index.js': 'i',
    });
    await run();
    expect(fs.readText('/app/node_modules/inner/index.js')).toBe('i');
  });

  it('declines a link: that points back at the project', async () => {
    const { run } = await setup({ 'app/package.json': JSON.stringify({ dependencies: { app: 'link:.' } }) });
    await expect(run()).rejects.toThrow(/points back at the project/);
  });

  it('declines a tarball spec', async () => {
    const { run } = await setup({ 'app/package.json': JSON.stringify({ dependencies: { lib: 'file:../lib.tgz' } }) });
    await expect(run()).rejects.toThrow(/only registry packages/);
  });

  it('says so when the directory has no package.json', async () => {
    const { run } = await setup({ 'app/package.json': JSON.stringify({ dependencies: { lib: 'link:../missing' } }) });
    await expect(run()).rejects.toThrow('"lib@link:../missing": no package.json at /missing.');
  });

  it('copies changed source again on the next install, also under ci, and drops deleted files', async () => {
    const { fs, run } = await setup({
      'app/package.json': JSON.stringify({ dependencies: { lib: 'link:../lib' } }),
      'lib/package.json': lib(),
      'lib/index.js': 'one',
      'lib/old.js': 'old',
    });
    await run();
    fs.writeFile('/lib/index.js', 'two');
    fs.rm('/lib/old.js');
    await run(true);
    expect(fs.readText('/app/node_modules/lib/index.js')).toBe('two');
    expect(fs.exists('/app/node_modules/lib/old.js')).toBe(false);
    expect(fs.isFile('/app/node_modules/leaf/package.json')).toBe(true);
  });
});
