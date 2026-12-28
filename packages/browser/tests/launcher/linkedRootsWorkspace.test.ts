/**
 * The launcher server follows `workspace:` dependencies to the pnpm workspace projects they name, through the SAME
 * resolution the page's views use (shared/workspaceProjectLinks.ts), so a scoped service is never granted a directory
 * the server did not read with it.
 */
import { realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { expandLinkedRoots } from '../../src/launcher/server/linkedRoots.js';
import { projectWorkspaceReader } from '../../src/launcher/server/projectWorkspaceReader.js';
import { linkedPackageDirs } from '../../src/node/linkedPackages.js';
import { tempProject } from './launcherHelpers.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const pkg = (name: string, dependencies: Record<string, string> = {}) => JSON.stringify({ name, version: '1.0.0', dependencies });

const FILES: Record<string, string> = {
  'pnpm-workspace.yaml': 'packages:\n  - frontend\n  - api\n  - packages/*\n',
  'package.json': pkg('root'),
  'frontend/package.json': pkg('web', { '@acme/ui': 'workspace:^', react: '^19.0.0' }),
  'api/package.json': pkg('api', { '@acme/tools': 'workspace:*' }),
  'packages/ui/package.json': pkg('@acme/ui', { '@acme/tools': 'workspace:*' }),
  'packages/ui/src/index.ts': 'export {};',
  'packages/tools/package.json': pkg('@acme/tools'),
  'packages/other/package.json': pkg('@acme/other'),
};

function project(files: Record<string, string>): string {
  const made = tempProject(files);
  cleanups.push(made.cleanup);
  return realpathSync(made.dir);
}

describe('expandLinkedRoots with workspace: dependencies', () => {
  it('regression: workspace: specs are followed to the projects they name, transitively', async () => {
    const root = project(FILES);
    expect(await expandLinkedRoots(root, ['frontend'])).toEqual(['frontend', 'packages/ui', 'packages/tools']);
  });

  it('regression: the server reads exactly what the page grants the service', async () => {
    const root = project(FILES);
    const WS = '/home/project';
    const fs = new VirtualFileSystem();
    for (const [path, text] of Object.entries(FILES)) fs.writeFile(`${WS}/${path}`, text);
    for (const service of ['frontend', 'api']) {
      const server = (await expandLinkedRoots(root, [service])).slice(1).sort();
      const page = linkedPackageDirs(fs, `${WS}/${service}`, WS).map((dir) => dir.slice(WS.length + 1)).sort();
      expect(server, service).toEqual(page);
    }
  });

  it('without a pnpm-workspace.yaml a workspace: spec links nothing', async () => {
    const files = { ...FILES };
    delete files['pnpm-workspace.yaml'];
    expect(await expandLinkedRoots(project(files), ['frontend'])).toEqual(['frontend']);
  });

  it('reports a workspace file it cannot read, and follows nothing through it', async () => {
    const warnings: string[] = [];
    const root = project({ ...FILES, 'pnpm-workspace.yaml': 'packages: [unclosed' });
    expect(await expandLinkedRoots(root, ['frontend'], { onWarning: (m) => warnings.push(m) })).toEqual(['frontend']);
    expect(warnings.some((m) => /pnpm-workspace\.yaml: its projects could not be read/.test(m))).toBe(true);
  });
});

describe('projectWorkspaceReader', () => {
  it('reads the project with its root at /, and never through a symlink', async () => {
    const root = project(FILES);
    const reader = projectWorkspaceReader(root);
    expect(await reader.isFile('/pnpm-workspace.yaml')).toBe(true);
    expect(await reader.readText('/packages/tools/package.json')).toBe(pkg('@acme/tools'));
    expect((await reader.entries('/packages')).map((e) => e.name)).toEqual(['other', 'tools', 'ui']);
    expect(await reader.isFile('/../outside')).toBe(false);
    let linked = false;
    try {
      symlinkSync(join(root, 'packages', 'tools'), join(root, 'packages', 'alias'), 'junction');
      linked = true;
    } catch (error) {
      // A platform that refuses symlinks here (no privilege): the containment check below has nothing to test.
      expect(error).toBeInstanceOf(Error);
    }
    if (linked) {
      expect(await reader.isFile('/packages/alias/package.json')).toBe(false);
      expect((await reader.entries('/packages')).map((e) => e.name)).toEqual(['other', 'tools', 'ui']);
    }
  });
});
