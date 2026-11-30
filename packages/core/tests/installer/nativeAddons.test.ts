import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { installPackages, type InstallOptions } from '../../src/installer/install.js';
import { NATIVE_PACKAGES, NativeAddonError, nativeAddonErrorFor, nativeEntryOf, nativeNeedOf, packageOfPath } from '../../src/installer/nativeAddons.js';
import { wasmBuildOf } from '../../src/installer/wasmBuilds.js';
import { fakeRegistry, REGISTRY, type FixturePackage } from './fakeRegistry.js';

async function setup(packages: Record<string, FixturePackage>, pkg: object) {
  const registry = await fakeRegistry(packages);
  const fs = new VirtualFileSystem();
  fs.writeTree({ 'package.json': JSON.stringify(pkg) });
  const run = (extra: Partial<InstallOptions> = {}) => installPackages({ fs, fetch: registry.fetch, registry: REGISTRY, ...extra });
  return { fs, run };
}

const name = (fs: VirtualFileSystem, location: string) => JSON.parse(fs.readText(`/${location}/package.json`) ?? 'null')?.name;

describe('native addon registry (data)', () => {
  it('maps known packages to a wasm twin or an alternative', () => {
    expect(nativeEntryOf('esbuild')?.wasm?.name).toBe('esbuild-wasm');
    expect(nativeEntryOf('@swc/core')?.wasm?.name).toBe('@swc/wasm');
    expect(nativeEntryOf('bcrypt')?.wasm?.name).toBe('bcryptjs');
    expect(nativeEntryOf('sharp')?.wasm).toBeUndefined();
    expect(nativeEntryOf('sharp')?.alternative).toMatch(/jimp/);
    expect(nativeEntryOf('better-sqlite3')?.alternative).toMatch(/sql\.js/);
    expect(nativeEntryOf('constructor')).toBeUndefined(); // never an inherited key
    expect(Object.keys(NATIVE_PACKAGES)).toContain('sharp');
  });

  it('the resolver twin keeps the range, unless the twin versions on its own', () => {
    expect(wasmBuildOf({ name: 'esbuild', registryName: 'esbuild', range: '^0.25.0' })).toMatchObject({ registryName: 'esbuild-wasm', range: '^0.25.0' });
    expect(wasmBuildOf({ name: 'bcrypt', registryName: 'bcrypt', range: '^5.1.1' })).toMatchObject({ registryName: 'bcryptjs', range: 'latest' });
    expect(wasmBuildOf({ name: 'sharp', registryName: 'sharp', range: '^0.33.0' })).toBeUndefined();
  });

  it('detects need from the name, binding.gyp or a .node file; a package with a twin is never reported', () => {
    expect(nativeNeedOf('sharp', [])).toBe('known-native');
    expect(nativeNeedOf('esbuild', ['binding.gyp'])).toBeUndefined();
    expect(nativeNeedOf('thing', ['index.js', 'binding.gyp'])).toBe('binding.gyp');
    expect(nativeNeedOf('thing', ['prebuilds/x.node'])).toBe('addon-file');
    expect(nativeNeedOf('thing', ['index.js'])).toBeUndefined();
  });

  it('NativeAddonError names the package and the alternative', () => {
    const error = new NativeAddonError('sharp', nativeEntryOf('sharp')?.alternative, 'known-native');
    expect(error.message).toMatch(/sharp needs a native addon/);
    expect(error.message).toMatch(/jimp/);
    expect(error.code).toBe('ERR_DLOPEN_FAILED');
    expect(new NativeAddonError('mystery').message).toMatch(/No WebAssembly build/);
  });

  it('nativeAddonErrorFor derives the package from a required .node path', () => {
    expect(packageOfPath('/home/p/node_modules/@scope/pkg/build/x.node')).toBe('@scope/pkg');
    expect(nativeAddonErrorFor('/p/node_modules/better-sqlite3/build/Release/b.node').message).toMatch(/better-sqlite3 needs a native addon.*sql\.js/);
    expect(nativeAddonErrorFor('/p/x.node').packageName).toBe('/p/x.node');
  });
});

describe('installing native packages', () => {
  it('installs bcryptjs under the name bcrypt, whatever bcrypt\'s range', async () => {
    const { fs, run } = await setup({ bcryptjs: { versions: { '3.0.2': {} } }, bcrypt: { versions: { '5.1.1': {} } } }, { dependencies: { bcrypt: '^5.1.1' } });
    await run();
    expect(name(fs, 'node_modules/bcrypt')).toBe('bcryptjs');
  });

  it('installs @swc/wasm under @swc/core', async () => {
    const { fs, run } = await setup({ '@swc/wasm': { versions: { '1.4.0': {} } }, '@swc/core': { versions: { '1.4.0': {} } } }, { dependencies: { '@swc/core': '^1.4.0' } });
    await run();
    expect(name(fs, 'node_modules/@swc/core')).toBe('@swc/wasm');
  });

  it('regression: a native-only dependency still installs, with a warning that names the alternative', async () => {
    const { fs, run } = await setup({ sharp: { versions: { '0.33.0': {} } } }, { dependencies: { sharp: '^0.33.0' } });
    const result = await run();
    expect(fs.exists('/node_modules/sharp/package.json')).toBe(true);
    expect(result.warnings.join('\n')).toMatch(/sharp@0.33.0: sharp needs a native addon.*jimp/);
  });

  it("nativeAddons: 'error' throws NativeAddonError for it, but not for an optional one", async () => {
    const strict = await setup({ sharp: { versions: { '0.33.0': {} } } }, { dependencies: { sharp: '^0.33.0' } });
    await expect(strict.run({ nativeAddons: 'error' })).rejects.toBeInstanceOf(NativeAddonError);
    const optional = await setup({ sharp: { versions: { '0.33.0': {} } } }, { optionalDependencies: { sharp: '^0.33.0' } });
    const result = await optional.run({ nativeAddons: 'error' });
    expect(result.warnings.join('\n')).not.toMatch(/native addon/);
  });

  it('flags a package that ships binding.gyp or a .node file', async () => {
    const { run } = await setup(
      { gyp: { versions: { '1.0.0': { files: { 'binding.gyp': '{}', 'index.js': '' } } } }, prebuilt: { versions: { '1.0.0': { files: { 'build/a.node': 'x', 'index.js': '' } } } } },
      { dependencies: { gyp: '1.0.0', prebuilt: '1.0.0' } },
    );
    const text = (await run()).warnings.join('\n');
    expect(text).toMatch(/gyp@1.0.0: gyp needs a native addon/);
    expect(text).toMatch(/prebuilt@1.0.0: prebuilt needs a native addon/);
  });
});
