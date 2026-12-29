/**
 * The launcher reads exactly what some process's view can open (readScope.ts): the service folders, their linked
 * packages, their declared reads and the workspace root's shared files. Nothing outside, when every process is scoped.
 */
import { realpathSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApplicationSpec } from '@seanhogg/builderforce-webcontainers-core/app';
import { encodeFilesLine } from '../../src/launcher/filesStream.js';
import { createLaunchClient } from '../../src/launcher/page/launchConfig.js';
import { projectReadOf } from '../../src/launcher/page/launchPlan.js';
import { expandLinkedRoots } from '../../src/launcher/server/linkedRoots.js';
import { readProjectTree } from '../../src/launcher/server/projectFiles.js';
import { createReadScope } from '../../src/launcher/server/readScope.js';
import { isSharedRootName, SHARED_DEPENDENCIES } from '../../src/shared/sharedRoot.js';
import { SHARED_DEPENDENCIES as VIEW_SHARED_DEPENDENCIES } from '../../src/node/fsScope.js';
import { tempProject } from './launcherHelpers.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function project(files: Record<string, string>) {
  const made = tempProject(files);
  cleanups.push(made.cleanup);
  return realpathSync(made.dir);
}

const FILES: Record<string, string> = {
  'package.json': '{}',
  'pnpm-lock.yaml': 'lock',
  'tsconfig.base.json': '{}',
  'README.md': 'not shared',
  'api/package.json': JSON.stringify({ dependencies: { lib: 'link:../packages/lib' } }),
  'api/src/index.ts': 'api',
  'packages/lib/package.json': '{}',
  'packages/lib/src/index.ts': 'lib',
  'scripts/lib/helper.mjs': 'helper',
  'scripts/other.mjs': 'other',
  'clients/vscode/src/extension.ts': 'never opened',
  'docs-site/src/page.md': 'never opened',
};

async function scopedRead(root: string, first: string[]) {
  const roots = await expandLinkedRoots(root, first);
  return readProjectTree(root, undefined, undefined, roots, undefined, createReadScope(roots));
}

describe('readProjectTree with a read scope', () => {
  it('regression: a file outside every view is not read', async () => {
    const snapshot = await scopedRead(project(FILES), ['api', 'scripts/lib']);
    const read = Object.keys(snapshot.files);
    expect(read).not.toContain('clients/vscode/src/extension.ts');
    expect(read).not.toContain('docs-site/src/page.md');
    expect(read).not.toContain('scripts/other.mjs');
    expect(read).not.toContain('README.md');
    expect(snapshot.capped).toBe(0);
  });

  it('reads a declared read', async () => {
    expect(Object.keys((await scopedRead(project(FILES), ['api', 'scripts/lib'])).files)).toContain('scripts/lib/helper.mjs');
  });

  it('reads a declared read that names one file', async () => {
    expect(Object.keys((await scopedRead(project(FILES), ['api', 'scripts/other.mjs'])).files)).toContain('scripts/other.mjs');
  });

  it('reads a linked package', async () => {
    const read = Object.keys((await scopedRead(project(FILES), ['api'])).files);
    expect(read).toContain('packages/lib/src/index.ts');
    expect(read).toContain('api/src/index.ts');
  });

  it('reads the workspace root\'s shared files, the ones every view can open', async () => {
    const read = Object.keys((await scopedRead(project(FILES), ['api'])).files);
    expect(read).toEqual(expect.arrayContaining(['package.json', 'pnpm-lock.yaml', 'tsconfig.base.json']));
  });

  it('without a scope the whole project is still read', async () => {
    const root = project(FILES);
    const snapshot = await readProjectTree(root, undefined, undefined, await expandLinkedRoots(root, ['api']));
    expect(Object.keys(snapshot.files)).toEqual(expect.arrayContaining(['clients/vscode/src/extension.ts', 'README.md']));
  });
});

describe('createReadScope', () => {
  const scope = createReadScope(['api', '/packages/lib/', 'scripts/lib']);

  it('holds the roots, normalized', () => {
    expect(scope.roots).toEqual(['api', 'packages/lib', 'scripts/lib']);
  });

  it('includes paths inside a root and the workspace root\'s shared entries, nothing else', () => {
    expect(scope.includes('api/src/a.ts')).toBe(true);
    expect(scope.includes('packages/lib')).toBe(true);
    expect(scope.includes('scripts/lib/x.mjs')).toBe(true);
    expect(scope.includes('package.json')).toBe(true);
    expect(scope.includes('tsconfig.json')).toBe(true);
    expect(scope.includes('apiary/x.ts')).toBe(false);
    expect(scope.includes('scripts/other.mjs')).toBe(false);
    expect(scope.includes('README.md')).toBe(false);
    expect(scope.includes('')).toBe(false);
  });

  it('shares ONE list with the views', () => {
    expect(VIEW_SHARED_DEPENDENCIES).toBe(SHARED_DEPENDENCIES);
    expect(isSharedRootName('tsconfig.base.json')).toBe(true);
    expect(isSharedRootName('.npmrc')).toBe(false);
    expect(isSharedRootName('.env')).toBe(false);
  });
});

describe('projectReadOf', () => {
  const spec = (services: Partial<ApplicationSpec['services'][number]>[]) => ({ services: services.map((s, i) => ({ id: `s${i}`, type: 'application', ...s })) }) as unknown as ApplicationSpec;

  it('asks for only the scoped read when every process-running service has a folder', () => {
    expect(projectReadOf(spec([{ root: '/api' }, { root: '/frontend', reads: ['/scripts/lib'] }, { type: 'database' }]), 0)).toEqual({ first: ['/api', '/frontend', '/scripts/lib'], only: true });
  });

  it('reads the whole project for a service at the workspace root, or with setup steps', () => {
    expect(projectReadOf(spec([{ root: '/api' }, {}]), 0).only).toBe(false);
    expect(projectReadOf(spec([{ root: '/api' }, { root: '/' }]), 0).only).toBe(false);
    expect(projectReadOf(spec([{ root: '/api' }]), 1).only).toBe(false);
    expect(projectReadOf(spec([{ root: '/api' }, { container: { build: { context: '.' } } }]), 0).only).toBe(false);
    expect(projectReadOf(spec([{ container: { build: { context: 'site' } } }]), 0)).toEqual({ first: ['/site'], only: true });
  });
});

describe('the launch client asks for the scoped read', () => {
  it('sends only=1 with the first folders', async () => {
    const urls: string[] = [];
    const client = createLaunchClient('tok-tok-tok-tok-tok', vi.fn(async (input: string) => {
      urls.push(input);
      return new Response(encodeFilesLine({ kind: 'end', skipped: [], capped: 0 }), { status: 200 });
    }));
    await client.files(['api', 'scripts/lib'], { only: true });
    await client.files(['api']);
    expect(urls).toEqual(['/__bf/files?first=api&first=scripts%2Flib&only=1', '/__bf/files?first=api']);
  });
});
