import { describe, expect, it } from 'vitest';
import { gunzipSync, gzipSync } from 'fflate';
import { VirtualFileSystem } from '../../src/vfs.js';
import { installPackages, unpackTarball, type UnpackContext } from '../../src/installer/install.js';
import { fflateGunzip, GunzipLimitError, isGunzipLimitError, type Gunzip } from '../../src/installer/gunzip.js';
import type { CodeScanner } from '../../src/system/codeScanner.js';
import { tar } from '../../src/installer/tar.js';
import { fakeRegistry, REGISTRY } from './fakeRegistry.js';

const tgz = () => gzipSync(tar({ 'package/package.json': '{"name":"x","version":"1.0.0"}', 'package/index.js': 'module.exports = 1;' }));

describe('fflateGunzip', () => {
  it('inflates what gzipSync made', async () => {
    const raw = new TextEncoder().encode('hello hello hello');
    expect(await fflateGunzip(gzipSync(raw))).toEqual(raw);
  });

  it('regression: inflates a member followed by zero padding in full (gunzipSync alone returns it truncated or empty)', async () => {
    const raw = new Uint8Array(50_000).map((_, i) => (i * 13) % 241);
    expect(await fflateGunzip(new Uint8Array([...gzipSync(raw), ...new Uint8Array(512)]))).toEqual(raw);
    expect(await fflateGunzip(gzipSync(new Uint8Array(0)))).toEqual(new Uint8Array(0));
  });

  it('rejects data that is not gzip', async () => {
    await expect(fflateGunzip(new Uint8Array(32))).rejects.toThrow(/invalid gzip data/);
  });
});

describe('unpackTarball gunzip port', () => {
  it('regression: uses the injected gunzip, and the default when none is given', async () => {
    const calls: number[] = [];
    const spy: Gunzip = async (bytes) => (calls.push(bytes.length), gunzipSync(bytes));
    const bytes = tgz();
    const fs = new VirtualFileSystem();
    await unpackTarball(fs, '/a', bytes, { onScanIncomplete: 'warn', name: 'x', version: '1.0.0', warn: () => undefined, gunzip: spy });
    expect(calls).toEqual([bytes.length]);
    expect(fs.readText('/a/index.js')).toBe('module.exports = 1;');
    const plain = new VirtualFileSystem();
    await unpackTarball(plain, '/a', bytes);
    expect(plain.readText('/a/index.js')).toBe('module.exports = 1;');
  });
});

describe('installPackages gunzip option', () => {
  const packages = { a: { versions: { '1.0.0': {} } }, b: { versions: { '1.0.0': {} } } };
  const pkg = { dependencies: { a: '^1.0.0', b: '^1.0.0' } };
  const fresh = () => {
    const fs = new VirtualFileSystem();
    fs.writeTree({ 'package.json': JSON.stringify(pkg) });
    return fs;
  };

  it('regression: every tarball goes through the injected gunzip', async () => {
    const registry = await fakeRegistry(packages);
    const fs = fresh();
    let calls = 0;
    await installPackages({ fs, fetch: registry.fetch, registry: REGISTRY, gunzip: async (bytes) => (calls++, gunzipSync(bytes)) });
    expect(calls).toBe(2);
    expect(fs.readText('/node_modules/a/index.js')).toBe('module.exports = "a@1.0.0";');
  });

  // Replaces "a rejecting gunzip fails the install with its error": a rejecting port is now retried with fflate,
  // so a valid tarball installs; the failing case (both decoders reject) is in 'unpackTarball decode fallback'.
  it('regression: a rejecting gunzip falls back to fflate, so a valid tarball still installs', async () => {
    const registry = await fakeRegistry(packages);
    const fs = fresh();
    await installPackages({ fs, fetch: registry.fetch, registry: REGISTRY, gunzip: async () => Promise.reject(new Error('corrupt gzip stream')) });
    expect(fs.readText('/node_modules/a/index.js')).toBe('module.exports = "a@1.0.0";');
  });
});

describe('unpackTarball decode fallback', () => {
  const ctx = (gunzip: Gunzip, extra: Partial<UnpackContext> = {}): UnpackContext => ({ onScanIncomplete: 'warn', name: 'pkg', version: '2.0.0', warn: () => undefined, gunzip, ...extra });
  const reject: Gunzip = async () => Promise.reject(new Error('native decode failed'));

  it('regression: a tarball with trailing zero padding after the gzip member installs through the fflate retry', async () => {
    const padded = new Uint8Array([...tgz(), ...new Uint8Array(512)]);
    const fs = new VirtualFileSystem();
    await unpackTarball(fs, '/a', padded, ctx(reject));
    expect(fs.readText('/a/index.js')).toBe('module.exports = 1;');
  });

  it('regression: when fflate fails too the error names the package', async () => {
    const fs = new VirtualFileSystem();
    await expect(unpackTarball(fs, '/a', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), ctx(reject))).rejects.toThrow(/Could not gunzip pkg@2\.0\.0/);
    expect(fs.exists('/a')).toBe(false);
  });

  it('regression: the output cap error is rethrown, never retried with fflate', async () => {
    const fs = new VirtualFileSystem();
    let portRan = false;
    const bytes = tgz();
    const capped: Gunzip = async () => {
      portRan = true; // a retry would call fflate, which inflates this valid tarball and installs it
      throw new GunzipLimitError(10);
    };
    const error = await unpackTarball(fs, '/a', bytes, ctx(capped)).catch((e: unknown) => e);
    expect(portRan).toBe(true);
    expect(isGunzipLimitError(error)).toBe(true);
    expect(error).toBeInstanceOf(GunzipLimitError);
    expect(fs.exists('/a')).toBe(false); // nothing written: a retry would have installed it
  });

  it('regression: an abort that lands while gunzip runs writes nothing and never reaches the scanner', async () => {
    const controller = new AbortController();
    let scanned = false;
    const scanner = { scan: async () => ((scanned = true), []) } as unknown as CodeScanner;
    const aborting: Gunzip = async (bytes) => {
      controller.abort();
      return gunzipSync(bytes);
    };
    const fs = new VirtualFileSystem();
    await expect(unpackTarball(fs, '/a', tgz(), ctx(aborting, { signal: controller.signal, scanner }))).rejects.toThrow();
    expect(scanned).toBe(false);
    expect(fs.exists('/a')).toBe(false);
  });
});
