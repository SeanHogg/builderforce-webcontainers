/**
 * `LaunchInfo.manifestRel`: the manifest's project-relative path in the case the DISK has (the case the project watch
 * reports), which the server (`changeScope.ts`) and the page (`manifestWatch.ts`) both compare exactly.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { manifestRelativeOnDisk } from '../../src/manifest/locate.js';
import { normalizeProjectPath } from '../../src/shared/projectPath.js';
import { buildLaunchInfo } from '../../src/launcher/server/launchInfo.js';
import { changeInScope } from '../../src/launcher/server/changeScope.js';
import type { LauncherHosts } from '../../src/launcher/server/hosts.js';
import { createReadScope } from '../../src/launcher/server/readScope.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const hosts = { pageOrigin: 'https://localhost:9', relayOrigin: 'https://127.0.0.1:9', appOriginTemplate: 'https://{key}.localhost:9' } as LauncherHosts;

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bfwc-manifest-rel-'));
  roots.push(dir);
  mkdirSync(join(dir, '.builderforce'));
  writeFileSync(join(dir, '.builderforce', 'builderforce.json'), '{"version":1}');
  return dir;
}

describe('manifestRelativeOnDisk', () => {
  it('is project-relative and `/`-separated', async () => {
    const root = project();
    expect(await manifestRelativeOnDisk(root, join(root, '.builderforce', 'builderforce.json'))).toBe('.builderforce/builderforce.json');
  });

  it('regression: reflects the disk\'s case, never the spelled one, where the file system folds case', async () => {
    const root = project();
    const spelled = join(root, '.Builderforce', 'BuilderForce.json');
    const rel = await manifestRelativeOnDisk(root, spelled);
    // Whether the file system folded the other spelling is read from `realpath` itself: if it resolves to a path of
    // another case, the answer is the disk's case; if it throws or returns the spelling, the spelled path is kept
    // (a case-sensitive file system, or one that folds without changing case, as a Linux case-folding directory does).
    const resolved = await realpath(spelled).catch(() => null);
    const folded = resolved !== null && normalizeProjectPath(relative(await realpath(root), resolved)) !== '.Builderforce/BuilderForce.json';
    expect(rel).toBe(folded ? '.builderforce/builderforce.json' : '.Builderforce/BuilderForce.json');
    expect(await manifestRelativeOnDisk(root, join(root, '.builderforce', 'builderforce.json'))).toBe('.builderforce/builderforce.json');
  });

  it('keeps the spelled path for a manifest that is not there', async () => {
    const root = project();
    expect(await manifestRelativeOnDisk(root, join(root, 'builderforce.json'))).toBe('builderforce.json');
  });

  it('launch.json carries it as manifestRel', async () => {
    const root = project();
    const info = await buildLaunchInfo({ root, projectId: 'p1', hosts, dotnet: { dir: null, reason: 'none' }, aiRelay: false });
    expect(info.manifestRel).toBe('.builderforce/builderforce.json');
    const missing = await buildLaunchInfo({ root: mkdtempSync(join(tmpdir(), 'bfwc-manifest-rel-')), projectId: 'p1', hosts, dotnet: { dir: null, reason: 'none' }, aiRelay: false });
    roots.push(missing.projectDir);
    expect(missing.manifestRel).toBe('.builderforce/builderforce.json');
  });
});

describe('changeInScope', () => {
  it('regression: a scoped read admits the manifest and its folder, matches exactly (another case is out), and still refuses other outside paths', () => {
    const scope = createReadScope(['services/web']);
    const rel = '.builderforce/builderforce.json';
    expect(scope.includes(rel)).toBe(false); // the bug: the scope alone drops the manifest
    expect(changeInScope(rel, scope, rel)).toBe(true);
    expect(changeInScope('builderforce.json', scope, 'builderforce.json')).toBe(true);
    expect(changeInScope('docs/readme.md', scope, rel)).toBe(false);
    expect(changeInScope('services/web/a.ts', scope, rel)).toBe(true);
    expect(changeInScope('anything', undefined, undefined)).toBe(true);
    expect(changeInScope('.Builderforce/builderforce.json', scope, rel)).toBe(false);
    expect(changeInScope('.builderforce', scope, rel)).toBe(true);
  });
});
