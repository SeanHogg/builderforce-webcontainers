import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { installPackages } from '../../src/installer/install.js';
import { parsePnpmLock } from '../../src/installer/pnpmLock.js';
import { pickLocked } from '../../src/installer/lockfile.js';
import { lockRootVersions, pinRootSpec } from '../../src/installer/lockSources.js';
import { parseDependency } from '../../src/installer/spec.js';
import { wasmBuildOf } from '../../src/installer/wasmBuilds.js';
import { resolveTree } from '../../src/installer/tree.js';
import type { ScriptRunner } from '../../src/installer/installScripts.js';
import { fakeRegistry, REGISTRY, type FixturePackage } from './fakeRegistry.js';

const options = { registry: REGISTRY };

const FIXTURE = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

importers:

  .:
    dependencies:
      react-dom:
        specifier: ^18.0.0
        version: 18.3.1(react@18.3.1)
      lib:
        specifier: link:../lib
        version: link:../lib
    devDependencies:
      ts-six:
        specifier: npm:@typescript/typescript6@^6.0.2
        version: '@typescript/typescript6@6.0.2'
    optionalDependencies:
      fsevents:
        specifier: ^2.3.3
        version: 2.3.3

packages:

  '@scope/pkg@1.0.0':
    resolution: {integrity: sha512-scope}
    engines: {node: '>=18'}

  '@typescript/typescript6@6.0.2':
    resolution: {integrity: sha512-ts6}

  fsevents@2.3.3:
    resolution: {integrity: sha512-fse}
    engines: {node: ^8.16.0}
    os: [darwin]
    cpu: [arm64]

  react-dom@18.3.1:
    resolution: {integrity: sha512-rd}
    peerDependencies:
      react: ^18.3.1
    peerDependenciesMeta:
      react:
        optional: true
    deprecated: 'old'

  react@18.3.1:
    resolution: {integrity: sha512-react}

  tarballed@2.0.0:
    resolution: {integrity: sha512-tb, tarball: https://cdn.example/tarballed-2.0.0.tgz}

  gitdep@1.0.0:
    resolution: {type: git, repo: https://example.com/x.git, commit: abc}

snapshots:

  '@scope/pkg@1.0.0': {}

  '@typescript/typescript6@6.0.2': {}

  fsevents@2.3.3: {}

  react-dom@18.3.1(react@18.3.1):
    dependencies:
      react: 18.3.1
      scoped: '@scope/pkg@1.0.0'
      aliased: npm:ignored@1.0.0

  react-dom@18.3.1(react@18.3.1)(extra@1.0.0):
    dependencies:
      react: 18.3.1
      other: 1.0.0(react@18.3.1)
    optionalDependencies:
      fsevents: 2.3.3

  react@18.3.1: {}

  tarballed@2.0.0: {}

  gitdep@1.0.0: {}
`;

const only = (lock: ReturnType<typeof parsePnpmLock>, name: string) => {
  const found = lock!.manifests.get(name);
  expect(found).toHaveLength(1);
  return found![0]!;
};

describe('parsePnpmLock', () => {
  const lock = parsePnpmLock(FIXTURE, options);

  it('reads integrity and derives the registry tarball URL, scoped or not', () => {
    expect(only(lock, 'react')).toMatchObject({ name: 'react', version: '18.3.1', dist: { integrity: 'sha512-react', tarball: `${REGISTRY}/react/-/react-18.3.1.tgz` } });
    expect(only(lock, '@scope/pkg').dist.tarball).toBe(`${REGISTRY}/@scope/pkg/-/pkg-1.0.0.tgz`);
  });

  it('uses the scoped registry from .npmrc for a scoped package', () => {
    const scoped = parsePnpmLock(FIXTURE, { registry: REGISTRY, npmrc: { scopes: { '@scope': 'https://scope.test/' } } as never });
    expect(only(scoped, '@scope/pkg').dist.tarball).toBe('https://scope.test/@scope/pkg/-/pkg-1.0.0.tgz');
    expect(only(scoped, 'react').dist.tarball).toBe(`${REGISTRY}/react/-/react-18.3.1.tgz`);
  });

  it('keeps an explicit resolution.tarball', () => {
    expect(only(lock, 'tarballed').dist).toEqual({ integrity: 'sha512-tb', tarball: 'https://cdn.example/tarballed-2.0.0.tgz' });
  });

  it('carries engines, os, cpu, peers and deprecation from the package entry', () => {
    expect(only(lock, 'fsevents')).toMatchObject({ engines: { node: '^8.16.0' }, os: ['darwin'], cpu: ['arm64'] });
    expect(only(lock, 'react-dom')).toMatchObject({ peerDependencies: { react: '^18.3.1' }, peerDependenciesMeta: { react: { optional: true } }, deprecated: 'old' });
  });

  it('collapses snapshot variants (peer suffixes) into one manifest with exact dependencies', () => {
    const dom = only(lock, 'react-dom');
    expect(dom.version).toBe('18.3.1');
    // `react` is a peer of react-dom: the tree places it, so the resolved peer is not a hard dependency.
    expect(dom.dependencies).toEqual({ scoped: 'npm:@scope/pkg@1.0.0', aliased: 'npm:ignored@1.0.0', other: '1.0.0' });
    expect(dom.optionalDependencies).toEqual({ fsevents: '2.3.3' });
    expect(Object.values(dom.dependencies!).some((v) => v.includes('('))).toBe(false);
  });

  it('writes aliases in the form parseDependency understands', () => {
    const spec = parseDependency('aliased', only(lock, 'react-dom').dependencies!.aliased!);
    expect(spec).toMatchObject({ name: 'aliased', registryName: 'ignored', range: '1.0.0' });
    expect(lock!.rootVersions.get('ts-six')).toBe('npm:@typescript/typescript6@6.0.2');
    expect(parseDependency('ts-six', lock!.rootVersions.get('ts-six')!)).toMatchObject({ registryName: '@typescript/typescript6', range: '6.0.2' });
  });

  it('collects the root importer versions (all three sections), without link: entries', () => {
    expect([...lock!.rootVersions]).toEqual([
      ['react-dom', '18.3.1'],
      ['ts-six', 'npm:@typescript/typescript6@6.0.2'],
      ['fsevents', '2.3.3'],
    ]);
  });

  it('skips git/directory resolutions', () => {
    expect(lock!.manifests.has('gitdep')).toBe(false);
  });

  it('is undefined for anything that is not lockfileVersion 9', () => {
    expect(parsePnpmLock("lockfileVersion: '6.0'\npackages: {}\n", options)).toBeUndefined();
    expect(parsePnpmLock('lockfileVersion: 5.4\n', options)).toBeUndefined();
    expect(parsePnpmLock('::: not yaml [', options)).toBeUndefined();
    expect(parsePnpmLock('just a string', options)).toBeUndefined();
    expect(parsePnpmLock(undefined, options)).toBeUndefined();
  });
});

describe('pinRootSpec', () => {
  const roots = new Map([['x', '1.0.0'], ['aliased', 'npm:real@2.0.0']]);
  it('pins a satisfied root range to the locked version', () => {
    expect(pinRootSpec(parseDependency('x', '^1.0.0'), roots).range).toBe('1.0.0');
  });
  it('leaves a range the locked version no longer satisfies, and another package, alone', () => {
    expect(pinRootSpec(parseDependency('x', '^2.0.0'), roots).range).toBe('^2.0.0');
    expect(pinRootSpec(parseDependency('aliased', '^2.0.0'), roots).registryName).toBe('aliased');
    expect(pinRootSpec(parseDependency('aliased', 'npm:real@^2.0.0'), roots)).toMatchObject({ registryName: 'real', range: '2.0.0' });
  });
  it('regression: pins a dist-tag or catalog: range to the exact version the lock has', () => {
    expect(pinRootSpec(parseDependency('x', 'latest'), roots).range).toBe('1.0.0');
    expect(pinRootSpec(parseDependency('x', 'catalog:'), roots).range).toBe('1.0.0');
    expect(pinRootSpec(parseDependency('x', 'latest'), new Map([['x', 'npm:other@1.0.0']])).range).toBe('latest'); // another package: not ours to pin
  });
  it("regression: pins a native package's wasm twin to the ORIGINAL's locked version, but not a twin whose releases do not track it", () => {
    const twin = wasmBuildOf(parseDependency('esbuild', '^0.21.0'))!;
    expect(twin.registryName).toBe('esbuild-wasm');
    expect(pinRootSpec(twin, new Map([['esbuild', '0.21.5']]))).toMatchObject({ name: 'esbuild', registryName: 'esbuild-wasm', range: '0.21.5' });
    expect(pinRootSpec(twin, new Map([['esbuild', '0.22.0']])).range).toBe('^0.21.0'); // the lock no longer fits the range
    const anyVersion = wasmBuildOf(parseDependency('bcrypt', '^5.0.0'))!;
    expect(pinRootSpec(anyVersion, new Map([['bcrypt', '5.1.1']]))).toBe(anyVersion);
  });
});

describe('dependencies that are not registry versions', () => {
  const lock = parsePnpmLock(
    `lockfileVersion: '9.0'
packages:
  holder@1.0.0:
    resolution: {integrity: sha512-holder}
snapshots:
  holder@1.0.0:
    dependencies:
      fromgit: https://codeload.github.com/acme/fromgit/tar.gz/abc123
      fromlink: link:../fromlink
      plain: 2.0.0
`,
    options,
  )!;
  const holder = lock.manifests.get('holder')![0]!;

  it('regression: keeps the raw value, so spec.ts rejects it as the registry path does', () => {
    expect(holder.dependencies).toEqual({ fromgit: 'https://codeload.github.com/acme/fromgit/tar.gz/abc123', fromlink: 'link:../fromlink', plain: '2.0.0' });
    const viaRegistry = (() => {
      try {
        parseDependency('fromgit', 'git+https://github.com/acme/fromgit.git');
      } catch (error) {
        return (error as Error).message;
      }
    })();
    expect(viaRegistry).toMatch(/only registry packages are supported/);
    expect(() => parseDependency('fromgit', holder.dependencies!.fromgit!)).toThrow(/only registry packages are supported/);
    expect(parseDependency('fromlink', holder.dependencies!.fromlink!)).toMatchObject({ local: '../fromlink' });
  });
});

/** A v9 lock for fake-registry packages, with their real integrity (read, then the request log is cleared). */
async function pnpmLockFor(
  registry: Awaited<ReturnType<typeof fakeRegistry>>,
  root: Record<string, string>,
  entries: Array<{ name: string; version: string; dependencies?: Record<string, string> }>,
): Promise<string> {
  const integrity = new Map<string, string>();
  for (const { name } of entries) {
    if (integrity.has(name)) continue;
    const res = await registry.fetch(`${REGISTRY}/${name.startsWith('@') ? '@' + encodeURIComponent(name.slice(1)) : name}`, { headers: { accept: 'application/vnd.npm.install-v1+json' } });
    const doc = JSON.parse(new TextDecoder().decode(await res.arrayBuffer())) as { versions: Record<string, { dist: { integrity: string } }> };
    for (const [v, m] of Object.entries(doc.versions)) integrity.set(`${name}@${v}`, m.dist.integrity);
  }
  registry.requests.length = 0;
  const lines = ['lockfileVersion: 9.0'.replace('9.0', "'9.0'"), '', 'importers:', '', '  .:', '    dependencies:'];
  for (const [name, version] of Object.entries(root)) lines.push(`      ${name}:`, '        specifier: x', `        version: ${version}`);
  lines.push('', 'packages:', '');
  for (const e of entries) lines.push(`  ${e.name}@${e.version}:`, `    resolution: {integrity: ${integrity.get(`${e.name}@${e.version}`)}}`, '');
  lines.push('snapshots:', '');
  for (const e of entries) {
    lines.push(`  ${e.name}@${e.version}:`);
    if (e.dependencies) lines.push('    dependencies:', ...Object.entries(e.dependencies).map(([n, v]) => `      ${n}: ${v}`));
    else lines[lines.length - 1] += ' {}';
    lines.push('');
  }
  return lines.join('\n');
}

const PACKAGES: Record<string, FixturePackage> = {
  a: { versions: { '1.0.0': { dependencies: { b: '^1.0.0' } }, '1.1.0': {} } },
  b: { versions: { '1.0.0': {}, '1.2.0': {} } },
  x: { versions: { '1.0.0': {}, '1.1.0': {} } },
  y: { versions: { '1.0.0': { dependencies: { x: '1.1.0' } } } },
  z: { versions: { '1.0.0': {} } },
};

const version = (fs: VirtualFileSystem, location: string) => JSON.parse(fs.readText(`/${location}/package.json`) ?? 'null')?.version;

const ENTRIES: Parameters<typeof pnpmLockFor>[2] = [
  { name: 'a', version: '1.0.0', dependencies: { b: '1.0.0' } },
  { name: 'b', version: '1.0.0' },
  { name: 'x', version: '1.0.0' },
  { name: 'x', version: '1.1.0' },
  { name: 'y', version: '1.0.0', dependencies: { x: '1.1.0' } },
];

async function pnpmProject(pkg: object, extra: Record<string, string> = {}) {
  const registry = await fakeRegistry(PACKAGES);
  const lockText = await pnpmLockFor(registry, { a: '1.0.0', x: '1.0.0', y: '1.0.0' }, ENTRIES);
  const fs = new VirtualFileSystem();
  fs.writeTree({ 'package.json': JSON.stringify(pkg), 'pnpm-lock.yaml': lockText, ...extra });
  return { registry, fs, run: () => installPackages({ fs, fetch: registry.fetch, registry: REGISTRY }) };
}

describe('installPackages with a pnpm-lock.yaml', () => {
  it('regression: resolves from the lock with zero packument requests, installing the locked versions', async () => {
    const { registry, fs, run } = await pnpmProject({ dependencies: { a: '^1.0.0', x: '^1.0.0', y: '^1.0.0' } });
    await run();
    expect(registry.packumentRequests()).toEqual([]);
    expect(version(fs, 'node_modules/a')).toBe('1.0.0'); // the registry's latest satisfying version is 1.1.0
    expect(version(fs, 'node_modules/b')).toBe('1.0.0'); // ... and 1.2.0 for b
    // x@^1 is satisfied by two locked versions: the importer's 1.0.0 wins at the root, y's exact 1.1.0 nests.
    expect(version(fs, 'node_modules/x')).toBe('1.0.0');
    expect(version(fs, 'node_modules/y/node_modules/x')).toBe('1.1.0');
    expect(registry.tarballRequests()).toHaveLength(5);
  });

  it('regression: a dependency missing from the pnpm lock still resolves from the registry', async () => {
    const { registry, fs, run } = await pnpmProject({ dependencies: { a: '^1.0.0', z: '^1.0.0' } });
    await run();
    expect(version(fs, 'node_modules/z')).toBe('1.0.0');
    expect(version(fs, 'node_modules/a')).toBe('1.0.0');
    expect(registry.packumentRequests()).toEqual([`${REGISTRY}/z`]);
  });

  it('regression: installs twice from a pnpm lock with the root at the importer version, no packuments, and no package-lock.json', async () => {
    const { registry, fs, run } = await pnpmProject({ dependencies: { a: '^1.0.0', x: '^1.0.0', y: '^1.0.0' } });
    for (let pass = 0; pass < 2; pass++) {
      const result = await run();
      expect(registry.packumentRequests()).toEqual([]);
      expect(version(fs, 'node_modules/x')).toBe('1.0.0'); // two locked versions satisfy ^1: the importer's wins every time
      expect(version(fs, 'node_modules/y/node_modules/x')).toBe('1.1.0');
      expect(fs.exists('/package-lock.json')).toBe(false); // a pnpm project: nothing written beside pnpm-lock.yaml
      expect(result.lockfile.packages['node_modules/x']?.version).toBe('1.0.0'); // the result still carries the built lockfile
    }
  });

  it('regression: a pnpm lock that changes between installs is followed by the second install', async () => {
    const { registry, fs, run } = await pnpmProject({ dependencies: { a: '^1.0.0', x: '^1.0.0', y: '^1.0.0' } });
    await run();
    expect(version(fs, 'node_modules/x')).toBe('1.0.0');
    fs.writeFile('/pnpm-lock.yaml', await pnpmLockFor(registry, { a: '1.0.0', x: '1.1.0', y: '1.0.0' }, ENTRIES));
    await run();
    expect(registry.packumentRequests()).toEqual([]);
    expect(version(fs, 'node_modules/x')).toBe('1.1.0');
    expect(fs.exists('/node_modules/y/node_modules')).toBe(false); // y's x@1.1.0 now dedupes onto the root
  });

  it('regression: with both locks a plain install follows pnpm-lock.yaml and leaves package-lock.json alone; ci reads package-lock.json', async () => {
    const stale = '{"lockfileVersion":3,"packages":{"":{}}}';
    const { registry, fs, run } = await pnpmProject({ dependencies: { a: '^1.0.0' } }, { 'package-lock.json': stale });
    await run();
    expect(registry.packumentRequests()).toEqual([]);
    expect(version(fs, 'node_modules/a')).toBe('1.0.0'); // the registry's latest is 1.1.0: pnpm's pick
    expect(fs.readText('/package-lock.json')).toBe(stale);
    await expect(installPackages({ fs, fetch: registry.fetch, registry: REGISTRY, ci: true })).rejects.toThrow(/out of sync/); // ci judged package-lock.json
  });

  it('npm ci with only a pnpm-lock.yaml still fails: it needs a package-lock.json', async () => {
    const { registry, fs } = await pnpmProject({ dependencies: { a: '^1.0.0' } });
    await expect(installPackages({ fs, fetch: registry.fetch, registry: REGISTRY, ci: true })).rejects.toThrow(/npm ci needs a package-lock\.json/);
  });

  it('regression: a package-lock.json-only project installed twice keeps its root version instead of the highest locked one', async () => {
    const registry = await fakeRegistry({
      x: { versions: { '1.0.0': {}, '1.1.0': {} }, tags: { latest: '1.0.0' } },
      y: { versions: { '1.0.0': { dependencies: { x: '1.1.0' } } } },
    });
    const fs = new VirtualFileSystem();
    fs.writeTree({ 'package.json': JSON.stringify({ dependencies: { x: '^1.0.0', y: '^1.0.0' } }) });
    const run = () => installPackages({ fs, fetch: registry.fetch, registry: REGISTRY });
    await run();
    expect(version(fs, 'node_modules/x')).toBe('1.0.0');
    expect(version(fs, 'node_modules/y/node_modules/x')).toBe('1.1.0');
    registry.requests.length = 0;
    await run();
    expect(registry.packumentRequests()).toEqual([]);
    expect(version(fs, 'node_modules/x')).toBe('1.0.0');
    expect(version(fs, 'node_modules/y/node_modules/x')).toBe('1.1.0');
  });

  it('regression: a dependency a pnpm lock records as a git/URL spec fails the install like a registry one, not silently', async () => {
    const registry = await fakeRegistry(PACKAGES);
    const lockText = await pnpmLockFor(registry, { a: '1.0.0' }, [{ name: 'a', version: '1.0.0', dependencies: { b: 'https://example.com/b.tgz' } }]);
    const fs = new VirtualFileSystem();
    fs.writeTree({ 'package.json': JSON.stringify({ dependencies: { a: '^1.0.0' } }), 'pnpm-lock.yaml': lockText });
    await expect(installPackages({ fs, fetch: registry.fetch, registry: REGISTRY })).rejects.toThrow(/only registry packages are supported/);
  });
});

describe('lockRootVersions', () => {
  it('reads the top-level entries only: plain, scoped, and another package under an alias; never a nested or local one', () => {
    const entry = (extra: object) => ({ version: '1.0.0', resolved: 'https://r.test/x.tgz', ...extra });
    const roots = lockRootVersions({
      lockfileVersion: 3,
      packages: {
        '': {},
        'node_modules/a': entry({ version: '1.2.3' }),
        'node_modules/@s/p': entry({ version: '2.0.0' }),
        'node_modules/al': entry({ name: 'real', version: '3.0.0' }),
        'node_modules/a/node_modules/b': entry({}),
        'node_modules/lib': entry({ resolved: 'file:../lib' }),
      },
    });
    expect([...roots]).toEqual([['a', '1.2.3'], ['@s/p', '2.0.0'], ['al', 'npm:real@3.0.0']]);
  });
});

describe('regression: install scripts of packages resolved from a pnpm lock', () => {
  it('are warned about when skipped, recorded in the lockfile result, and run when scripts are enabled', async () => {
    const registry = await fakeRegistry({ s: { versions: { '1.0.0': { pkg: { scripts: { postinstall: 'echo hi' } } } } } }); // the packument says nothing: the lock has no hasInstallScript either
    const lockText = await pnpmLockFor(registry, { s: '1.0.0' }, [{ name: 's', version: '1.0.0' }]);
    const make = () => {
      const fs = new VirtualFileSystem();
      fs.writeTree({ 'package.json': JSON.stringify({ dependencies: { s: '^1.0.0' } }), 'pnpm-lock.yaml': lockText });
      return fs;
    };
    const fs = make();
    const skipped = await installPackages({ fs, fetch: registry.fetch, registry: REGISTRY });
    expect(skipped.warnings.join('\n')).toMatch(/skipped install scripts of s@1\.0\.0/);
    expect(skipped.lockfile.packages['node_modules/s']?.hasInstallScript).toBe(true);
    const again = await installPackages({ fs, fetch: registry.fetch, registry: REGISTRY }); // already on disk: still known
    expect(again.warnings.join('\n')).toMatch(/skipped install scripts of s@1\.0\.0/);

    const ran: string[] = [];
    const scriptRunner: ScriptRunner = async (request) => (ran.push(`${request.package}:${request.stage}`), 0);
    const run = await installPackages({ fs: make(), fetch: registry.fetch, registry: REGISTRY, scripts: 'run', scriptRunner });
    expect(ran).toEqual(['s@1.0.0:postinstall']);
    expect(run.warnings.join('\n')).not.toMatch(/skipped install scripts/);
  });
});

const sampleLock = () => readFileSync(fileURLToPath(new URL('./fixtures/pnpm-lock.sample.yaml', import.meta.url)), 'utf8');

describe('a real-shaped v9 lock (fixtures/pnpm-lock.sample.yaml)', () => {
  const lock = parsePnpmLock(sampleLock(), options)!;
  const only1 = (name: string, version: string) => lock.manifests.get(name)!.find((m) => m.version === version)!;

  it('parses a scoped package, an alias, peers, and an os/cpu-restricted optional dependency', () => {
    expect(only1('@scope/ui', '1.2.0')).toMatchObject({ peerDependencies: { react: '^17.0.0 || ^18.0.0' }, engines: { node: '>=18' }, dist: { tarball: `${REGISTRY}/@scope/ui/-/ui-1.2.0.tgz`, integrity: 'sha512-ui120' } });
    expect(only1('fsevents', '2.3.3')).toMatchObject({ os: ['darwin'], cpu: ['arm64', 'x64'] });
    expect(lock.rootVersions.get('ts-six')).toBe('npm:@typescript/typescript6@6.0.2');
    expect(lock.manifests.get('react')!.map((m) => m.version).sort()).toEqual(['17.0.2', '18.3.1']);
  });

  it('collapses the two snapshot variants of @scope/ui without either react as a hard dependency', () => {
    expect(only1('@scope/ui', '1.2.0').dependencies).toEqual({ clsx: '2.1.1' });
    expect(lock.manifests.get('@scope/ui')).toHaveLength(1);
  });

  it('every dependency of every manifest is locked', () => {
    const unresolved: string[] = [];
    for (const m of [...lock.manifests.values()].flat()) {
      for (const [name, range] of Object.entries({ ...m.dependencies, ...m.optionalDependencies })) {
        const spec = parseDependency(name, range);
        if (!pickLocked(lock.manifests, spec.registryName, spec.range)) unresolved.push(`${m.name}@${m.version} -> ${name}@${range}`);
      }
    }
    expect(unresolved).toEqual([]);
  });

  it('regression: a resolved peer is placed by the tree, so variants never nest their own copy of it', async () => {
    const { fsevents, ...rest } = Object.fromEntries(lock.rootVersions);
    const tree = await resolveTree({
      root: { dependencies: rest, optionalDependencies: { fsevents: fsevents! } },
      pick: async (spec) => {
        const hit = pickLocked(lock.manifests, spec.registryName, spec.range);
        if (!hit) throw new Error(`not locked: ${spec.registryName}@${spec.range}`);
        return hit;
      },
      warn: () => undefined,
    });
    expect(tree.get('node_modules/react')?.manifest.version).toBe('18.3.1');
    expect(tree.has('node_modules/@scope/ui/node_modules/react')).toBe(false); // react@17.0.2 (the first variant's peer) did not become a hard dependency
    expect(tree.has('node_modules/react-dom/node_modules/react')).toBe(false);
    expect(tree.get('node_modules/ts-six')?.manifest.name).toBe('@typescript/typescript6');
    expect(tree.has('node_modules/fsevents')).toBe(false); // darwin only
  });
});
