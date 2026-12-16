/** Reading a workspace's patches, which tree packages get one, and the record of patched copies. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { APPLIED_PATCHES_FILE, applyPackagePatch, loadPackagePatches, patchedId, patchesForTree, patchHash, readAppliedPatches, writeAppliedPatches } from '../../src/installer/packagePatches.js';
import { parsePnpmLock } from '../../src/installer/pnpmLock.js';
import type { ResolvedPackage } from '../../src/installer/tree.js';

const node = (name: string, version: string, localDir?: string) =>
  ({ location: `node_modules/${name}`, name, dev: false, optional: false, manifest: { name, version, dist: { tarball: '' }, localDir } }) as ResolvedPackage;

describe('patchHash', () => {
  it('is sha256 hex of the text, the same for CRLF and LF', () => {
    expect(patchHash('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(patchHash('a\r\nb\r\n')).toBe(patchHash('a\nb\n'));
    expect(patchHash('a\n')).not.toBe(patchHash('b\n'));
  });
});

describe('loadPackagePatches', () => {
  it('reads every declared patch relative to the root, with its hash', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/ws/frontend/patches/x.patch', 'diff\n');
    expect(loadPackagePatches(fs, '/ws', { 'x@1.0.0': 'frontend/patches/x.patch' })).toEqual({
      'x@1.0.0': { key: 'x@1.0.0', path: 'frontend/patches/x.patch', text: 'diff\n', hash: patchHash('diff\n') },
    });
  });

  it('names a declared patch file that does not exist', () => {
    expect(() => loadPackagePatches(new VirtualFileSystem(), '/ws', { '@s/y@2.0.0': 'p/y.patch' })).toThrow('patchedDependencies: the patch for @s/y@2.0.0, p/y.patch, does not exist (/ws/p/y.patch).');
  });
});

describe('patchesForTree', () => {
  const patch = { key: 'a@1.0.0', path: 'p/a.patch', text: '', hash: 'h' };

  it('regression: a patched registry package gets its patch (it is no longer refused); a workspace copy never does', () => {
    const tree = [node('a', '1.0.0'), node('b', '1.0.0'), node('a-local', '1.0.0', '/packages/a')];
    expect([...patchesForTree(tree, { 'a@1.0.0': patch, 'a-local': patch })]).toEqual([['node_modules/a', patch]]);
    expect(patchesForTree(tree, undefined).size).toBe(0);
  });
});

describe('the record of patched copies', () => {
  it('a patched copy has another identity than the unpatched one', () => {
    expect(patchedId('a@1.0.0', 'abc')).toBe('a@1.0.0(patch_hash=abc)');
    expect(patchedId('a@1.0.0', undefined)).toBe('a@1.0.0');
  });

  it('round-trips, is removed when empty, and an unreadable record is empty', () => {
    const fs = new VirtualFileSystem();
    for (const name of ['a', 'z']) fs.writeFile(`/api/node_modules/${name}/package.json`, '{}');
    // regression: a location with no installed package (pruned, or removed after a failed patch) is not recorded.
    writeAppliedPatches(fs, '/api', new Map([['node_modules/z', 'h2'], ['node_modules/a', 'h1'], ['node_modules/gone', 'h3']]));
    expect([...readAppliedPatches(fs, '/api')]).toEqual([['node_modules/a', 'h1'], ['node_modules/z', 'h2']]);
    writeAppliedPatches(fs, '/api', new Map());
    expect(fs.exists(`/api/${APPLIED_PATCHES_FILE}`)).toBe(false);
    fs.writeFile(`/api/${APPLIED_PATCHES_FILE}`, '{ not json');
    expect(readAppliedPatches(fs, '/api').size).toBe(0);
  });
});

describe('applyPackagePatch', () => {
  const patch = (text: string) => ({ key: 'p@1.0.0', path: 'patches/p.patch', text, hash: patchHash(text) });

  it('patches the unpacked package', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/node_modules/p/index.js', 'old\n');
    applyPackagePatch(fs, '/node_modules/p', patch('--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-old\n+new\n'));
    expect(fs.readText('/node_modules/p/index.js')).toBe('new\n');
  });

  it('removes the package when the patch does not apply, so it is never left installed unpatched', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/node_modules/p/package.json', '{}');
    fs.writeFile('/node_modules/p/index.js', 'other\n');
    expect(() => applyPackagePatch(fs, '/node_modules/p', patch('--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-old\n+new\n'))).toThrow(/patch patches\/p\.patch, index\.js: hunk 1/);
    expect(fs.exists('/node_modules/p')).toBe(false);
  });
});

describe("the lock's patchedDependencies", () => {
  it('reads entries that name their file; a hash-only entry has none', () => {
    const lock = parsePnpmLock(
      `lockfileVersion: '9.0'\n\npatchedDependencies:\n  '@opennextjs/cloudflare@1.20.20':\n    hash: 4e8c\n    path: frontend/patches/@opennextjs__cloudflare@1.20.20.patch\n  node-llama-cpp@3.15.1: 9f00\n\nimporters:\n\n  .: {}\n`,
      { registry: 'https://registry.test' },
    );
    expect(lock?.patchedDependencies).toEqual({ '@opennextjs/cloudflare@1.20.20': 'frontend/patches/@opennextjs__cloudflare@1.20.20.patch' });
  });
});
