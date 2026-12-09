/**
 * The .NET bundle's layout and which framework a command boots: the net10.0 bundle is the root (a valid single bundle,
 * as before .NET 11), net11.0 is a subdirectory, and frameworks.json maps one to the other. A root without
 * frameworks.json is a legacy single bundle: net10.0 works, net11.0 asks for a newer bundle. Also the target-framework
 * edge cases, the per-framework cache names, and the framework a Worker's load receives.
 */
import { describe, expect, it } from 'vitest';
import { DOTNET_BUNDLE, bundleDirOf, bundleFrameworkFor } from '../src/runtimes/dotnet/dotnetBundle.js';
import { BUNDLE_CACHE_PREFIX, bundleCacheName, staleCaches } from '../src/runtimes/dotnet/dotnetBundleCache.js';
import { readManifest, resolveBundleBase } from '../src/runtimes/dotnet/dotnetLoader.js';
import type { DotnetLoadOptions } from '../src/runtimes/dotnet/index.js';
import { dotnetHost } from './dotnet-helpers.js';
import { recordingRuntime } from './dotnet-fake-runtime.js';
import { readAll } from './php-helpers.js';

const ROOT = 'https://b.test/dotnet/';
const INDEX = JSON.stringify({ format: DOTNET_BUNDLE.indexFormat, frameworks: { 'net10.0': '.', 'net11.0': 'net11.0' } });
/** A static server over `files` (URL → body); anything else is a 404. */
const serve = (files: Record<string, string>): typeof fetch => async (input) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return url in files ? new Response(files[url]) : new Response('not found', { status: 404 });
};

describe('bundleFrameworkFor edge cases', () => {
  it('refuses a minor version of a major, whatever the major', () => {
    for (const tfm of ['net10.5', 'net11.1', 'net8.1']) expect(() => bundleFrameworkFor(tfm), tfm).toThrow(/is not supported/);
  });

  it('regression: surrounding whitespace is trimmed (MSBuild reads <TargetFramework> that way), inner whitespace refuses', () => {
    expect(bundleFrameworkFor(' net10.0 ')).toBe('net10.0');
    expect(bundleFrameworkFor('\tnet11.0\n')).toBe('net11.0');
    expect(() => bundleFrameworkFor('net 10.0')).toThrow(/is not supported/);
  });
});

describe('bundleDirOf', () => {
  it('puts the default framework at the root and the others in a directory named for them', () => {
    expect(bundleDirOf('net10.0')).toBe('.');
    expect(bundleDirOf('net11.0')).toBe('net11.0');
    for (const framework of DOTNET_BUNDLE.frameworks) expect(bundleDirOf(framework) === '.').toBe(framework === DOTNET_BUNDLE.targetFramework);
  });
});

describe('resolveBundleBase', () => {
  it('regression: frameworks.json picks each framework its directory, net10.0 the root itself', async () => {
    const fetchFn = serve({ [`${ROOT}frameworks.json`]: INDEX });
    expect(await resolveBundleBase('https://b.test/dotnet', 'net10.0', fetchFn)).toBe(ROOT);
    expect(await resolveBundleBase(ROOT, 'net11.0', fetchFn)).toBe(`${ROOT}net11.0/`);
    expect(await resolveBundleBase(ROOT, undefined, fetchFn)).toBe(ROOT);
  });

  it('regression: no frameworks.json (404) is a legacy single bundle: net10.0 is the root', async () => {
    expect(await resolveBundleBase(ROOT, 'net10.0', serve({}))).toBe(ROOT);
  });

  it('regression: no frameworks.json and net11.0 asks for a newer bundle', async () => {
    const error = await resolveBundleBase(ROOT, 'net11.0', serve({})).catch((e: Error) => e);
    expect(error).toMatchObject({ name: 'DotnetBundleError', message: expect.stringContaining("this bundle predates .NET 11; serve webcontainers >= 2026.11.58's bundle") });
  });

  it('regression: a legacy root still loads its manifest for net10.0', async () => {
    const manifest = { format: DOTNET_BUNDLE.format, targetFramework: 'net10.0' };
    expect(await readManifest(ROOT, serve({ [`${ROOT}manifest.json`]: JSON.stringify(manifest) }), 'net10.0')).toMatchObject({ targetFramework: 'net10.0' });
  });

  it('refuses a framework the index lacks, naming what it holds', async () => {
    const only10 = serve({ [`${ROOT}frameworks.json`]: JSON.stringify({ format: 1, frameworks: { 'net10.0': '.' } }) });
    await expect(resolveBundleBase(ROOT, 'net11.0', only10)).rejects.toThrow(/has no net11\.0 bundle \(it holds: net10\.0\)/);
  });

  it('refuses an index of another format, one that is not JSON, other HTTP errors, and directories that escape the root', async () => {
    await expect(resolveBundleBase(ROOT, 'net11.0', serve({ [`${ROOT}frameworks.json`]: JSON.stringify({ format: 2, frameworks: {} }) }))).rejects.toThrow(/unreadable frameworks\.json/);
    await expect(resolveBundleBase(ROOT, 'net11.0', serve({ [`${ROOT}frameworks.json`]: '<html>' }))).rejects.toThrow(/is not JSON/);
    await expect(resolveBundleBase(ROOT, 'net11.0', async () => new Response('x', { status: 500 }))).rejects.toThrow(/HTTP 500/);
    for (const dir of ['../x', '/abs', 'https://evil.test/', 'a/../b']) {
      const index = JSON.stringify({ format: 1, frameworks: { 'net11.0': dir } });
      await expect(resolveBundleBase(ROOT, 'net11.0', serve({ [`${ROOT}frameworks.json`]: index })), dir).rejects.toThrow(/unusable directory/);
    }
  });

  it('an unreachable host is a bundle error naming the URL', async () => {
    await expect(resolveBundleBase(ROOT, 'net11.0', async () => Promise.reject(new Error('offline')))).rejects.toThrow(/could not be reached \(https:\/\/b\.test\/dotnet\/frameworks\.json: offline\)/);
  });

  it('regression: net10.0 never fetches frameworks.json, so an unreachable bundle names manifest.json', async () => {
    const fetched: string[] = [];
    const offline: typeof fetch = async (input) => {
      fetched.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      throw new Error('Failed to fetch');
    };
    expect(await resolveBundleBase(ROOT, 'net10.0', offline)).toBe(ROOT);
    expect(fetched).toEqual([]);
    await expect(readManifest(ROOT, offline, 'net10.0')).rejects.toThrow(/could not be reached \(https:\/\/b\.test\/dotnet\/manifest\.json: Failed to fetch\)/);
    expect(fetched).toEqual([`${ROOT}manifest.json`]);
  });
});

describe('bundle cache names', () => {
  const hash = (digit: string) => digit.repeat(32);

  it('regression: the framework is part of the name', () => {
    expect(bundleCacheName('net10.0', hash('a'))).toBe(`${BUNDLE_CACHE_PREFIX}net10.0-${hash('a')}`);
    expect(bundleCacheName('net11.0', hash('a'))).not.toBe(bundleCacheName('net10.0', hash('a')));
  });

  it('regression: only the same framework under another hash is evicted, never the other framework', () => {
    const existing = [bundleCacheName('net10.0', hash('a')), bundleCacheName('net10.0', hash('b')), bundleCacheName('net11.0', hash('c')), 'unrelated-cache'];
    expect(staleCaches(existing, 'net10.0', bundleCacheName('net10.0', hash('a')))).toEqual([bundleCacheName('net10.0', hash('b'))]);
    expect(staleCaches(existing, 'net11.0', bundleCacheName('net11.0', hash('c')))).toEqual([]);
  });

  it('alternating frameworks evicts nothing', () => {
    const net10 = bundleCacheName('net10.0', hash('a'));
    const net11 = bundleCacheName('net11.0', hash('b'));
    expect(staleCaches([net10], 'net11.0', net11)).toEqual([]);
    expect(staleCaches([net10, net11], 'net10.0', net10)).toEqual([]);
  });

  it('drops the caches of before frameworks were named (bfwc-dotnet-<hash>)', () => {
    const legacy = `${BUNDLE_CACHE_PREFIX}${hash('f')}`;
    expect(staleCaches([legacy, 'bfwc-dotnet-other'], 'net10.0', bundleCacheName('net10.0', hash('a')))).toEqual([legacy]);
  });
});

describe('the framework a Worker boots', () => {
  const CSPROJ = (tfm: string) => `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><OutputType>Exe</OutputType></PropertyGroup></Project>`;

  it('regression: a net11.0 project reaches loadDotnet as framework net11.0, and net8.0 as net10.0', async () => {
    const loads: DotnetLoadOptions[] = [];
    const { processes } = dotnetHost({ 'a/a.csproj': CSPROJ('net11.0'), 'a/Program.cs': '', 'b/b.csproj': CSPROJ('net8.0'), 'b/Program.cs': '' }, recordingRuntime(loads));
    for (const cwd of ['/a', '/b']) {
      const proc = processes.run('dotnet', ['build'], { cwd });
      await readAll(proc.combinedOutput);
      expect(await proc.wait()).toBe(0);
    }
    expect(loads.map((load) => load.framework)).toEqual(['net11.0', 'net10.0']);
    processes.dispose();
  });

  it('regression: `dotnet bin/Debug/net11.0/p.dll` boots the net11.0 runtime, and `dotnet p.dll` from that folder too', async () => {
    const loads: DotnetLoadOptions[] = [];
    const { processes } = dotnetHost({ 'p/bin/Debug/net11.0/p.dll': 'x' }, recordingRuntime(loads));
    for (const [cwd, assembly] of [['/p', 'bin/Debug/net11.0/p.dll'], ['/p/bin/Debug/net11.0', 'p.dll']] as const) {
      const proc = processes.run('dotnet', [assembly], { cwd });
      await readAll(proc.combinedOutput);
      expect(await proc.wait()).toBe(0);
    }
    expect(loads.map((load) => load.framework)).toEqual(['net11.0', 'net11.0']);
    processes.dispose();
  });
});
