/** `workspace:` specs, the directory one links to, and the patches a workspace declares. */
import { describe, expect, it } from 'vitest';
import { parseDependency } from '../../src/installer/spec.js';
import { patchFor, workspaceDirOf, type WorkspaceInstallContext } from '../../src/installer/workspaceLinks.js';
import type { WorkspaceProject } from '../../src/installer/pnpmWorkspace.js';

const tools: WorkspaceProject = { dir: '/packages/tools', importer: 'packages/tools', manifest: { name: '@acme/tools', version: '1.4.0' } };
// regression: the context carries the read patches (`patches`), not the declared paths (`patchedDependencies`).
const context: WorkspaceInstallContext = { root: '/', importer: 'api', projects: new Map([['@acme/tools', tools]]), frozen: false, patches: {} };

describe('workspace: specs', () => {
  it('reads a range, an alias with or without a range, and a relative path', () => {
    expect(parseDependency('@acme/tools', 'workspace:*')).toEqual({ name: '@acme/tools', registryName: '@acme/tools', range: '', workspace: '*' });
    expect(parseDependency('@acme/tools', 'workspace:^1.2.0')).toMatchObject({ registryName: '@acme/tools', workspace: '^1.2.0' });
    expect(parseDependency('t', 'workspace:@acme/tools@^1')).toMatchObject({ name: 't', registryName: '@acme/tools', workspace: '^1' });
    expect(parseDependency('t', 'workspace:@acme/tools')).toMatchObject({ registryName: '@acme/tools', workspace: '*' });
    expect(parseDependency('lib', 'workspace:../lib')).toMatchObject({ local: '../lib' });
    expect(parseDependency('lib', 'workspace:')).toMatchObject({ workspace: '*' });
  });
});

describe('workspaceDirOf', () => {
  it("is the lock's link: path when the importer block has one, else the project of that name", () => {
    expect(workspaceDirOf(parseDependency('@acme/tools', 'workspace:*'), context, '../packages/tools', '/api')).toBe('/packages/tools');
    expect(workspaceDirOf(parseDependency('@acme/tools', 'workspace:^'), context, undefined, '/api')).toBe('/packages/tools');
    expect(workspaceDirOf(parseDependency('anything', '^1.0.0'), undefined, '../packages/x', '/api')).toBe('/packages/x');
  });

  it('holds a real range to the project version, as pnpm does', () => {
    expect(workspaceDirOf(parseDependency('@acme/tools', 'workspace:^1.2.0'), context, undefined, '/api')).toBe('/packages/tools');
    expect(() => workspaceDirOf(parseDependency('@acme/tools', 'workspace:^2.0.0'), context, undefined, '/api')).toThrow(/the workspace's @acme\/tools is 1\.4\.0, which is not \^2\.0\.0/);
  });

  it('names a missing project, and a workspace: spec with no workspace', () => {
    expect(() => workspaceDirOf(parseDependency('nope', 'workspace:*'), context, undefined, '/api')).toThrow(/"nope@workspace:\*": no project named nope in the workspace/);
    expect(() => workspaceDirOf(parseDependency('nope', 'workspace:*'), undefined, undefined, '/api')).toThrow(/needs a pnpm workspace \(no pnpm-workspace\.yaml above \/api\)/);
  });
});

describe('patches', () => {
  const patched = { 'a@1.0.0': 'p/a.patch', b: 'p/b.patch', '@s/c@^2.0.0': 'p/c.patch' };

  it('matches name@version, a bare name, and name@range', () => {
    expect(patchFor(patched, 'a', '1.0.0')).toBe('p/a.patch');
    expect(patchFor(patched, 'a', '1.0.1')).toBeUndefined();
    expect(patchFor(patched, 'b', '9.9.9')).toBe('p/b.patch');
    expect(patchFor(patched, '@s/c', '2.3.0')).toBe('p/c.patch');
    expect(patchFor(patched, '@s/c', '3.0.0')).toBeUndefined();
  });

  it('regression: the most specific declaration wins: exact name@version, then a range, then the bare name', () => {
    const layered = { x: 'bare', 'x@^1.0.0': 'range', 'x@1.2.3': 'exact' };
    expect(patchFor(layered, 'x', '1.2.3')).toBe('exact');
    expect(patchFor(layered, 'x', '1.5.0')).toBe('range');
    expect(patchFor(layered, 'x', '2.0.0')).toBe('bare');
    expect(patchFor({ '@s/c': 'bare', '@s/c@>=2 <3': 'range' }, '@s/c', '2.1.0')).toBe('range');
  });

  it('regression: the refusal is gone: workspaceLinks no longer exports UnsupportedPatchError or refusePatchedPackages', async () => {
    const links = await import('../../src/installer/workspaceLinks.js');
    expect('UnsupportedPatchError' in links).toBe(false);
    expect('refusePatchedPackages' in links).toBe(false);
  });
});
