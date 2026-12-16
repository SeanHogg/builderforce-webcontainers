/**
 * `installWorkspace`: every selected project installed from its importer block of the root pnpm-lock.yaml, workspace
 * dependencies linked (copied in like a `link:`), never fetched; --frozen-lockfile, --filter, patches and scripts.
 */
import { describe, expect, it } from 'vitest';
import { installWorkspace, OutdatedLockfileError, type WorkspaceInstallOptions } from '../../src/installer/workspaceInstall.js';
import { installPackages } from '../../src/installer/install.js';
import { PatchError } from '../../src/installer/applyPatch.js';
import { patchHash } from '../../src/installer/packagePatches.js';
import { createMemoryCache } from '../../src/installer/registry.js';
import type { ScriptRunner } from '../../src/installer/installScripts.js';
import { REGISTRY } from './fakeRegistry.js';
import { versionAt, workspaceFixture, WORKSPACE_YAML, type WorkspaceFixture } from './workspaceFixture.js';

/** A pnpm patch of zod@3.23.8 (the fixture tarball's index.js has no final newline): one modified file, one added. */
const ZOD_PATCH_PATH = 'patches/zod@3.23.8.patch';
const ZOD_PATCH = `diff --git a/index.js b/index.js
index 1111111..2222222 100644
--- a/index.js
+++ b/index.js
@@ -1 +1 @@
-module.exports = "zod@3.23.8";
\\ No newline at end of file
+module.exports = "zod@3.23.8 patched";
\\ No newline at end of file
diff --git a/PATCHED.md b/PATCHED.md
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/PATCHED.md
@@ -0,0 +1 @@
+patched by the workspace
`;
const PATCHED_YAML = `${WORKSPACE_YAML}patchedDependencies:\n  zod@3.23.8: ${ZOD_PATCH_PATH}\n`;

const install = ({ fs, registry }: WorkspaceFixture, extra: Partial<WorkspaceInstallOptions> = {}) =>
  installWorkspace({ fs, fetch: registry.fetch, registry: REGISTRY, root: '/', ...extra });

const tarballsOf = (fixture: WorkspaceFixture, name: string) => fixture.registry.tarballRequests().filter((url) => url.includes(`/${name}/-/`));

describe('installWorkspace', () => {
  it('installs every project from its importer block, links workspace: dependencies, and asks the registry for no packument', async () => {
    const fixture = await workspaceFixture();
    const { fs } = fixture;
    const result = await install(fixture);
    // Dependencies first: each project after the workspace projects it depends on.
    expect(result.projects.map(({ project }) => project.importer)).toEqual(['.', 'packages/tools', 'api', 'packages/ui', 'frontend']);
    expect(fixture.registry.packumentRequests()).toEqual([]);
    // The locked versions, not the registry's newer ones.
    expect(versionAt(fs, '/api/node_modules/zod/package.json')).toBe('3.23.8');
    expect(versionAt(fs, '/frontend/node_modules/react/package.json')).toBe('18.3.1');
    expect(versionAt(fs, '/frontend/node_modules/react-dom/package.json')).toBe('18.3.1'); // the peer-suffixed snapshot `18.3.1(react@18.3.1)`
    // workspace:* / workspace:^ are the projects' own source, copied in; their dependencies resolve in the importer's tree.
    expect(fs.readText('/api/node_modules/@acme/tools/index.js')).toBe('module.exports = "tools source";');
    expect(versionAt(fs, '/api/node_modules/leftpad/package.json')).toBe('1.0.0');
    expect(fs.readText('/frontend/node_modules/@acme/ui/index.js')).toBe('module.exports = "ui source";');
    expect(fs.readText('/frontend/node_modules/@acme/tools/index.js')).toBe('module.exports = "tools source";'); // ui's own workspace:*
    expect(versionAt(fs, '/packages/tools/node_modules/leftpad/package.json')).toBe('1.0.0');
    // Excluded by `!packages/ignored`; a directory with no package.json is no project.
    expect(fs.exists('/packages/ignored/node_modules')).toBe(false);
    expect(fs.exists('/packages/notes/node_modules')).toBe(false);
    // No lock is written beside a project.
    expect(fs.exists('/api/package-lock.json')).toBe(false);
    expect(fs.exists('/api/pnpm-lock.yaml')).toBe(false);
  });

  it('downloads a package several projects use once (one shared cache)', async () => {
    const fixture = await workspaceFixture();
    await install(fixture);
    expect(tarballsOf(fixture, 'leftpad')).toHaveLength(1); // api, frontend and packages/tools all install it
  });

  it('--filter "{./api}..." installs api and its workspace dependencies only', async () => {
    const fixture = await workspaceFixture();
    const result = await install(fixture, { filters: ['{./api}...'] });
    expect(result.projects.map(({ project }) => project.importer)).toEqual(['packages/tools', 'api']);
    expect(fixture.fs.exists('/frontend/node_modules')).toBe(false);
    expect(fixture.fs.exists('/node_modules')).toBe(false);
  });

  it('warns about a filter that matched no project and installs the rest', async () => {
    const fixture = await workspaceFixture();
    const result = await install(fixture, { filters: ['{./nope}', '@acme/web'] });
    expect(result.projects.map(({ project }) => project.importer)).toEqual(['frontend']);
    expect(result.warnings).toContain('--filter "{./nope}" matched no project in the workspace');
  });

  it('--frozen-lockfile installs a lock that matches, from the lock only', async () => {
    const fixture = await workspaceFixture();
    await install(fixture, { frozenLockfile: true });
    expect(fixture.registry.packumentRequests()).toEqual([]);
    expect(versionAt(fixture.fs, '/api/node_modules/zod/package.json')).toBe('3.23.8');
  });

  it('--frozen-lockfile fails, naming the dependency, when package.json and the importer block disagree; nothing is installed', async () => {
    const fixture = await workspaceFixture({ apiSpecifierForZod: '^3.0.0' });
    const failure = install(fixture, { frozenLockfile: true });
    await expect(failure).rejects.toBeInstanceOf(OutdatedLockfileError);
    await expect(failure).rejects.toThrow('api: dependencies.zod is "^3.23.0" in package.json but "^3.0.0" in pnpm-lock.yaml');
    expect(fixture.fs.exists('/api/node_modules')).toBe(false);
    expect(fixture.registry.requests).toEqual([]);
  });

  it('--frozen-lockfile fails with no lock, and a dependency the lock lacks never reaches the registry', async () => {
    await expect(install(await workspaceFixture({ lock: false }), { frozenLockfile: true })).rejects.toThrow(/--frozen-lockfile needs \/pnpm-lock\.yaml/);
    const fixture = await workspaceFixture({ files: { 'packages/tools/package.json': JSON.stringify({ name: '@acme/tools', version: '1.0.0', dependencies: { leftpad: '^1.0.0', zod: '^3.24.0' } }) } });
    // packages/tools drifted; filter to api, whose own block matches, so the gap shows up in the copy's tree.
    await expect(install(fixture, { frozenLockfile: true, filters: ['@acme/api'] })).rejects.toThrow('zod@^3.24.0 is missing from pnpm-lock.yaml (--frozen-lockfile).');
    expect(fixture.registry.packumentRequests()).toEqual([]);
  });

  it('without a lock resolves from the registry, still linking workspace projects', async () => {
    const fixture = await workspaceFixture({ lock: false });
    await install(fixture, { filters: ['@acme/api'] });
    expect(versionAt(fixture.fs, '/api/node_modules/zod/package.json')).toBe('3.24.0');
    expect(fixture.fs.readText('/api/node_modules/@acme/tools/index.js')).toBe('module.exports = "tools source";');
    expect(fixture.registry.packumentRequests().some((url) => url.includes('acme'))).toBe(false);
  });

  it('regression: applies the patch pnpm-workspace.yaml declares to the installed package, instead of refusing it', async () => {
    const fixture = await workspaceFixture({ yaml: PATCHED_YAML, files: { [ZOD_PATCH_PATH]: ZOD_PATCH } });
    await install(fixture, { filters: ['@acme/api'] });
    expect(fixture.fs.readText('/api/node_modules/zod/index.js')).toBe('module.exports = "zod@3.23.8 patched";');
    expect(fixture.fs.readText('/api/node_modules/zod/PATCHED.md')).toBe('patched by the workspace\n');
    expect(JSON.parse(fixture.fs.readText('/api/node_modules/.bfwc-patches.json')!)).toEqual({ 'node_modules/zod': patchHash(ZOD_PATCH) });
    expect(fixture.fs.readText('/api/node_modules/leftpad/index.js')).toBe('module.exports = "leftpad@1.0.0";'); // an unpatched package is untouched
  });

  it("falls back to the lock's patchedDependencies when pnpm-workspace.yaml declares none", async () => {
    const fixture = await workspaceFixture({ files: { [ZOD_PATCH_PATH]: ZOD_PATCH } });
    fixture.fs.appendFile('/pnpm-lock.yaml', `\npatchedDependencies:\n  zod@3.23.8:\n    hash: ${patchHash(ZOD_PATCH)}\n    path: ${ZOD_PATCH_PATH}\n`);
    await install(fixture, { filters: ['@acme/api'] });
    expect(fixture.fs.readText('/api/node_modules/zod/index.js')).toBe('module.exports = "zod@3.23.8 patched";');
  });

  it('never takes a patched copy for the unpatched one, or the other way round; the cache keeps the published tarball', async () => {
    const fixture = await workspaceFixture({ yaml: PATCHED_YAML, files: { [ZOD_PATCH_PATH]: ZOD_PATCH } });
    const cache = createMemoryCache();
    await install(fixture, { filters: ['@acme/api'], cache });
    // The patch is dropped: the patched zod@3.23.8 is replaced by the published one, from the cache.
    fixture.fs.writeFile('/pnpm-workspace.yaml', WORKSPACE_YAML);
    const unpatched = await install(fixture, { filters: ['@acme/api'], cache });
    expect(unpatched.removed).toBe(1);
    expect(fixture.fs.readText('/api/node_modules/zod/index.js')).toBe('module.exports = "zod@3.23.8";');
    expect(fixture.fs.exists('/api/node_modules/zod/PATCHED.md')).toBe(false);
    expect(fixture.fs.exists('/api/node_modules/.bfwc-patches.json')).toBe(false);
    expect(tarballsOf(fixture, 'zod')).toHaveLength(1);
    // And back: the unpatched copy is not kept once the patch is declared again.
    fixture.fs.writeFile('/pnpm-workspace.yaml', PATCHED_YAML);
    await install(fixture, { filters: ['@acme/api'], cache });
    expect(fixture.fs.readText('/api/node_modules/zod/index.js')).toBe('module.exports = "zod@3.23.8 patched";');
  });

  it('a hunk that does not apply fails the install, naming the patch, the file and the hunk; the package is not left unpatched', async () => {
    const stale = ZOD_PATCH.replace('-module.exports = "zod@3.23.8";', '-module.exports = "zod@3.0.0";');
    const fixture = await workspaceFixture({ yaml: PATCHED_YAML, files: { [ZOD_PATCH_PATH]: stale } });
    const failure = install(fixture, { filters: ['@acme/api'] });
    await expect(failure).rejects.toBeInstanceOf(PatchError);
    await expect(failure).rejects.toThrow(`patch ${ZOD_PATCH_PATH}, index.js: hunk 1 (@@ -1 +1 @@) does not apply`);
    expect(fixture.fs.exists('/api/node_modules/zod')).toBe(false);
  });

  it('regression: an install that fails part-way leaves the patch record matching the disk', async () => {
    const fixture = await workspaceFixture({ yaml: PATCHED_YAML, files: { [ZOD_PATCH_PATH]: ZOD_PATCH } });
    await install(fixture, { filters: ['@acme/api'] });
    expect(JSON.parse(fixture.fs.readText('/api/node_modules/.bfwc-patches.json')!)).toHaveProperty(['node_modules/zod']);
    // The patch is dropped (zod is reinstalled unpatched) while another package fails to download.
    fixture.fs.writeFile('/pnpm-workspace.yaml', WORKSPACE_YAML);
    fixture.fs.rm('/api/node_modules/leftpad');
    fixture.registry.corrupt('leftpad', '1.0.0');
    await expect(install(fixture, { filters: ['@acme/api'] })).rejects.toThrow();
    // Before: the record still said zod was patched, so a later install with the patch back would keep it unpatched.
    expect(fixture.fs.exists('/api/node_modules/.bfwc-patches.json')).toBe(false);
  });

  it('a declared patch file that does not exist fails before anything installs', async () => {
    const fixture = await workspaceFixture({ yaml: PATCHED_YAML });
    await expect(install(fixture)).rejects.toThrow(`patchedDependencies: the patch for zod@3.23.8, ${ZOD_PATCH_PATH}, does not exist (/${ZOD_PATCH_PATH}).`);
    expect(fixture.fs.exists('/api/node_modules')).toBe(false);
    expect(fixture.registry.requests).toEqual([]);
  });

  it('runs only onlyBuiltDependencies install scripts, and none with ignoreScripts', async () => {
    const yaml = `${WORKSPACE_YAML}onlyBuiltDependencies:\n  - native-thing\n`;
    const tools = JSON.stringify({ name: '@acme/tools', version: '1.0.0', dependencies: { 'native-thing': '^1.0.0' } });
    const ran: string[] = [];
    const scriptRunner: ScriptRunner = async ({ package: id, stage }) => (ran.push(`${id} ${stage}`), 0);
    await install(await workspaceFixture({ yaml, files: { 'packages/tools/package.json': tools } }), { filters: ['@acme/tools'], scriptRunner });
    expect(ran).toEqual(['native-thing@1.0.0 postinstall']);
    ran.length = 0;
    await install(await workspaceFixture({ yaml, files: { 'packages/tools/package.json': tools } }), { filters: ['@acme/tools'], scriptRunner, ignoreScripts: true });
    expect(ran).toEqual([]);
    await install(await workspaceFixture({ files: { 'packages/tools/package.json': tools } }), { filters: ['@acme/tools'], scriptRunner });
    expect(ran).toEqual([]); // the workspace names no package: none runs
  });
});

describe('workspace: outside a workspace', () => {
  it('regression: a plain npm install of a workspace: dependency fails with a reason, never reaching the registry', async () => {
    const fixture = await workspaceFixture({ lock: false });
    fixture.fs.rm('/pnpm-workspace.yaml');
    await expect(installPackages({ fs: fixture.fs, fetch: fixture.registry.fetch, registry: REGISTRY, cwd: '/api' })).rejects.toThrow(/"@acme\/tools@workspace:\*": a workspace: dependency needs a pnpm workspace/);
    expect(fixture.registry.packumentRequests().some((url) => url.includes('acme'))).toBe(false);
  });
});
