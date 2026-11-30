import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { installPackages } from '../../src/installer/install.js';
import { fakeRegistry, REGISTRY, type FixturePackage } from './fakeRegistry.js';

const version = (fs: VirtualFileSystem, location: string) => JSON.parse(fs.readText(`/${location}/package.json`) ?? 'null')?.version;

async function install(packages: Record<string, FixturePackage>, pkg: object) {
  const registry = await fakeRegistry(packages);
  const fs = new VirtualFileSystem();
  fs.writeTree({ 'package.json': JSON.stringify(pkg) });
  const result = await installPackages({ fs, fetch: registry.fetch, registry: REGISTRY });
  return { fs, result };
}

describe('peer dependencies are hoisted as npm does', () => {
  it('regression: the project`s own peerDependencies are installed at the top level (npm 7+)', async () => {
    const { fs } = await install({ host: { versions: { '2.1.0': {} } } }, { name: 'lib', peerDependencies: { host: '^2.0.0' } });
    expect(version(fs, 'node_modules/host')).toBe('2.1.0');
  });

  it('a peer of a hoisted dependency lands at the top level beside it (oxc-walker / oxc-parser shape)', async () => {
    const { fs } = await install(
      {
        framework: { versions: { '1.0.0': { dependencies: { walker: '^1.0.0' } } } },
        walker: { versions: { '1.0.0': { peerDependencies: { parser: '>=0.98.0' } } } },
        parser: { versions: { '0.100.0': {}, '0.150.0': {} } },
      },
      { dependencies: { framework: '1.0.0' } },
    );
    expect(version(fs, 'node_modules/parser')).toBe('0.150.0');
    expect(fs.exists('/node_modules/framework/node_modules/parser')).toBe(false);
  });

  it('a peer the dependent already satisfies through the tree is reused, not duplicated', async () => {
    const { fs } = await install(
      {
        framework: { versions: { '1.0.0': { dependencies: { parser: '^0.100.0', walker: '^1.0.0' } } } },
        walker: { versions: { '1.0.0': { peerDependencies: { parser: '>=0.98.0' } } } },
        parser: { versions: { '0.100.0': {}, '0.150.0': {} } },
      },
      { dependencies: { framework: '1.0.0' } },
    );
    expect(version(fs, 'node_modules/parser')).toBe('0.100.0');
    expect(fs.exists('/node_modules/walker/node_modules')).toBe(false);
  });
});
