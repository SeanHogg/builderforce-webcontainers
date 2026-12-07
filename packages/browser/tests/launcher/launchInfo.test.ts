import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { packagePath } from './sourcePath.js';
import { LEGACY_MANIFEST_DEPRECATION, manifestWritePath } from '../../src/manifest/locate.js';
import { buildLaunchInfo } from '../../src/launcher/server/launchInfo.js';
import type { LauncherHosts } from '../../src/launcher/server/hosts.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const hosts = {
  pageOrigin: 'https://localhost:9',
  relayOrigin: 'https://127.0.0.1:9',
  appOriginTemplate: 'https://{key}.localhost:9',
} as LauncherHosts;

function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bfwc-launch-info-'));
  roots.push(dir);
  return dir;
}

describe('buildLaunchInfo runtime version', () => {
  it('regression: launch.json carries the version from package.json', async () => {
    const { version } = JSON.parse(readFileSync(join(packagePath(), 'package.json'), 'utf8')) as { version: string };
    const info = await buildLaunchInfo({ root: root(), projectId: 'p1', hosts, dotnet: { dir: null, reason: 'none' }, aiRelay: false });
    expect(info.runtimeVersion).toBe(version);
  });
});

describe('buildLaunchInfo frame ancestors', () => {
  it('carries the launcher\'s resolved list (page origin first) to the page, and nothing when none is given', async () => {
    const base = { projectId: 'p1', hosts, dotnet: { dir: null, reason: 'none' } as const, aiRelay: false };
    const list = [hosts.pageOrigin, 'vscode-webview://abc-1'];
    expect((await buildLaunchInfo({ ...base, root: root(), frameAncestors: list })).frameAncestors).toEqual(list);
    expect((await buildLaunchInfo({ ...base, root: root() })).frameAncestors).toBeUndefined();
  });
});

describe('buildLaunchInfo manifest source', () => {
  it('reads a root manifest as legacy and still names the canonical write path when missing', async () => {
    const dir = root();
    writeFileSync(join(dir, 'builderforce.json'), '{"version":1}');
    const legacy = await buildLaunchInfo({ root: dir, projectId: 'p1', hosts, dotnet: { dir: null, reason: 'none' }, aiRelay: false });
    expect(legacy.manifestSource).toBe('legacy');
    expect(legacy.deprecation).toBe(LEGACY_MANIFEST_DEPRECATION);
    expect(legacy.manifestPath).toBe(join(dir, 'builderforce.json'));

    const empty = root();
    const missing = await buildLaunchInfo({ root: empty, projectId: 'p1', hosts, dotnet: { dir: null, reason: 'none' }, aiRelay: false });
    expect(missing.manifestSource).toBe('missing');
    expect(missing.manifestPath).toBe(manifestWritePath(empty));
  });

  it('an override does not become the write path', async () => {
    const dir = root();
    mkdirSync(join(dir, '.builderforce'));
    const info = await buildLaunchInfo({
      root: dir,
      projectId: 'p1',
      hosts,
      manifestText: '{"version":1}',
      dotnet: { dir: null, reason: 'none' }, aiRelay: false,
    });
    expect(info.manifestSource).toBe('override');
    expect(info.manifestPath).toBe(manifestWritePath(dir));
    expect(info.projectDir).toBe(dir);
  });

  it('a manifest linked outside the project is flagged, never read', async () => {
    const dir = root();
    const elsewhere = root();
    writeFileSync(join(elsewhere, 'builderforce.json'), '{"version":1}');
    symlinkSync(elsewhere, join(dir, '.builderforce'), 'junction');
    const info = await buildLaunchInfo({ root: dir, projectId: 'p1', hosts, dotnet: { dir: null, reason: 'none' }, aiRelay: false });
    expect(info).toMatchObject({ manifestText: null, manifestSource: 'missing', manifestOutside: true });
  });
});
