/** parsePnpmLock reads EVERY importer of a workspace lock: versions (peer suffixes stripped), `link:` paths, specifiers; and the overrides. */
import { describe, expect, it } from 'vitest';
import { parsePnpmLock } from '../../src/installer/pnpmLock.js';
import { loadLockSources } from '../../src/installer/lockSources.js';
import { VirtualFileSystem } from '../../src/vfs.js';
import { REGISTRY } from './fakeRegistry.js';

const LOCK = `lockfileVersion: '9.0'

overrides:
  brain: workspace:*
  vite@>=8 <8.3.3: ^8.3.3

importers:

  .: {}

  api:
    dependencies:
      '@acme/tools':
        specifier: workspace:*
        version: link:../packages/tools
      mcp:
        specifier: 1.32.2
        version: 1.32.2(zod@4.6.7)
      memory:
        specifier: ^2026.10.100
        version: 2026.10.100(patch_hash=8ed3)(engine@2026.10.67)
    devDependencies:
      vitest:
        specifier: ^4.1.0
        version: 4.1.12

  agent:
    dependencies:
      brain:
        specifier: workspace:*
        version: link:../packages/brain

packages: {}
snapshots: {}
`;

describe('parsePnpmLock importers', () => {
  const lock = parsePnpmLock(LOCK, { registry: REGISTRY })!;

  it('reads every importer, with exact versions stripped of peer and patch suffixes', () => {
    expect([...lock.importers.keys()]).toEqual(['.', 'api', 'agent']);
    expect([...lock.importers.get('api')!.versions]).toEqual([
      ['mcp', '1.32.2'],
      ['memory', '2026.10.100'],
      ['vitest', '4.1.12'],
    ]);
  });

  it('keeps a link: version as the linked directory, relative to the importer', () => {
    expect([...lock.importers.get('api')!.links]).toEqual([['@acme/tools', '../packages/tools']]);
    expect(lock.importers.get('agent')!.links.get('brain')).toBe('../packages/brain');
  });

  it('records the specifiers per field, for --frozen-lockfile', () => {
    expect(lock.importers.get('api')!.specifiers).toEqual({
      dependencies: { '@acme/tools': 'workspace:*', mcp: '1.32.2', memory: '^2026.10.100' },
      devDependencies: { vitest: '^4.1.0' },
      optionalDependencies: {},
    });
  });

  it('reads the overrides, and keeps rootVersions as importer `.`', () => {
    expect(lock.overrides).toEqual({ brain: 'workspace:*', 'vite@>=8 <8.3.3': '^8.3.3' });
    expect(lock.rootVersions).toBe(lock.importers.get('.')!.versions);
  });

  it("reads settings.autoInstallPeers, true unless the lock says false (pnpm's default)", () => {
    expect(lock.autoInstallPeers).toBe(true);
    const off = LOCK.replace("lockfileVersion: '9.0'\n", "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: false\n");
    expect(parsePnpmLock(off, { registry: REGISTRY })!.autoInstallPeers).toBe(false);
  });
});

describe('loadLockSources for a workspace project', () => {
  it('uses the given root lock and importer block, and never reads or writes a lock beside the project', () => {
    const fs = new VirtualFileSystem();
    fs.writeTree({ 'api/package-lock.json': '{"lockfileVersion":3,"packages":{}}' });
    const lock = parsePnpmLock(LOCK, { registry: REGISTRY })!;
    const sources = loadLockSources(fs, '/api', REGISTRY, undefined, false, { lock, importer: 'api' });
    expect(sources.lock).toBeUndefined();
    expect(sources.writeLock).toBe(false);
    expect(sources.rootVersions.get('mcp')).toBe('1.32.2');
    expect(sources.rootLinks.get('@acme/tools')).toBe('../packages/tools');
    expect(loadLockSources(fs, '/new', REGISTRY, undefined, false, { lock, importer: 'new' }).rootVersions.size).toBe(0);
  });
});
