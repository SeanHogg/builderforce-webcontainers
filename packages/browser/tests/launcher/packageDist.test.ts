/** A linked package's own `dist` (declared by its package.json entry) is read by the tree walk and the change reader; no other `dist` is. */
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { expandLinkedRoots } from '../../src/launcher/server/linkedRoots.js';
import { declaresDistEntry, isDefaultDist, isExcludedProjectPath } from '../../src/launcher/server/packageDist.js';
import { EXCLUDED_DIRECTORIES, PROJECT_LIMITS } from '../../src/launcher/protocol.js';
import { readProjectChange, readProjectTree, resolveExcludedDirectories, type ProjectLimits } from '../../src/launcher/server/projectFiles.js';
import { createProjectIgnore } from '../../src/launcher/server/projectIgnore.js';
import { tempProject } from './launcherHelpers.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function project(files: Record<string, string>): string {
  const made = tempProject(files);
  cleanups.push(made.cleanup);
  return realpathSync(made.dir);
}

const PACKAGE = JSON.stringify({ name: 'ui', exports: { '.': { import: './dist/index.mjs' } } });

const files = (): Record<string, string> => ({
  'frontend/package.json': JSON.stringify({ dependencies: { ui: 'link:../packages/ui' } }),
  'frontend/src/app.ts': 'app',
  'frontend/dist/app.js': 'frontend build',
  'packages/ui/package.json': PACKAGE,
  'packages/ui/src/index.ts': 'src',
  'packages/ui/dist/index.mjs': 'entry',
  'packages/ui/dist/chunks/chunk-a.mjs': 'chunk',
  'packages/ui/dist/dist/nested.js': 'nested dist',
  'packages/plain/package.json': JSON.stringify({ name: 'plain', main: 'src/index.js' }),
  'packages/plain/dist/out.js': 'unrelated build',
  'dist/root.js': 'root build',
});

/** The files the launcher selects for the page: the service's `first` roots expanded with its links, then the rest of the project. */
async function selected(root: string, excluded?: ReadonlySet<string>, ignore = createProjectIgnore(root)): Promise<string[]> {
  const first = await expandLinkedRoots(root, ['frontend'], { excluded, ignore });
  return Object.keys((await readProjectTree(root, undefined, excluded, first, ignore)).files).sort();
}

describe('a linked package\'s declared dist', () => {
  it('regression: the package entry and its runtime chunks are read; every other dist stays excluded', async () => {
    const paths = await selected(project(files()));
    expect(paths).toContain('packages/ui/dist/index.mjs');
    expect(paths).toContain('packages/ui/dist/chunks/chunk-a.mjs');
    expect(paths.filter((path) => path.includes('dist/') && !path.startsWith('packages/ui/dist/'))).toEqual([]);
    expect(paths).not.toContain('packages/ui/dist/dist/nested.js');
  });

  it('regression: ignoredDirs naming dist keeps the package dist excluded, alongside another ignored directory', async () => {
    const paths = await selected(project(files()), resolveExcludedDirectories(['dist', 'tmp']));
    expect(paths.some((path) => path.includes('dist/'))).toBe(false);
  });

  it('regression: other ignoredDirs do not close the package dist', async () => {
    const paths = await selected(project(files()), resolveExcludedDirectories(['tmp']));
    expect(paths).toContain('packages/ui/dist/index.mjs');
  });

  it('regression: a .gitignore that ignores dist keeps it excluded', async () => {
    const root = project({ ...files(), 'packages/ui/.gitignore': 'dist\n' });
    expect((await selected(root)).some((path) => path.startsWith('packages/ui/dist/'))).toBe(false);
  });

  it('regression: a package whose manifest declares no dist entry reads no dist', async () => {
    const root = project({ ...files(), 'packages/ui/package.json': JSON.stringify({ name: 'ui', main: 'src/index.ts' }) });
    expect((await selected(root)).some((path) => path.startsWith('packages/ui/dist/'))).toBe(false);
  });
});

describe('a change under a linked package\'s declared dist', () => {
  it('regression: is read like any file; an unrelated, root, nested or explicitly ignored dist is not', async () => {
    const root = project(files());
    expect(await readProjectChange(root, 'packages/ui/dist/chunks/chunk-a.mjs')).toEqual({ path: 'packages/ui/dist/chunks/chunk-a.mjs', content: 'chunk' });
    expect(await readProjectChange(root, 'packages/plain/dist/out.js')).toBeNull();
    expect(await readProjectChange(root, 'frontend/dist/app.js')).toBeNull();
    expect(await readProjectChange(root, 'dist/root.js')).toBeNull();
    expect(await readProjectChange(root, 'packages/ui/dist/dist/nested.js')).toBeNull();
    expect(await readProjectChange(root, 'packages/ui/dist/index.mjs', undefined, resolveExcludedDirectories(['dist']))).toBeNull();
  });

  it('regression: a deleted file of the package dist is reported deleted, and node_modules inside it stays excluded', async () => {
    const root = project(files());
    expect(await readProjectChange(root, 'packages/ui/dist/gone.mjs')).toEqual({ path: 'packages/ui/dist/gone.mjs', deleted: true });
    expect(await readProjectChange(root, 'packages/ui/dist/node_modules/x.js')).toBeNull();
  });

  it('regression: a gitignored package dist is not read', async () => {
    const root = project({ ...files(), '.gitignore': 'packages/ui/dist\n' });
    expect(await readProjectChange(root, 'packages/ui/dist/index.mjs', undefined, undefined, createProjectIgnore(root))).toBeNull();
  });
});

describe('isDefaultDist', () => {
  it('is true only for the default sets that hold dist', () => {
    expect(isDefaultDist(resolveExcludedDirectories())).toBe(true);
    expect(isDefaultDist(resolveExcludedDirectories(['tmp']))).toBe(true);
    expect(isDefaultDist(resolveExcludedDirectories(['dist']))).toBe(false);
    expect(isDefaultDist(new Set(['dist']))).toBe(false);
    expect(isDefaultDist(new Set(EXCLUDED_DIRECTORIES))).toBe(false);
    expect(isDefaultDist(new Set([...EXCLUDED_DIRECTORIES, 'tmp']))).toBe(false);
    expect(isDefaultDist(new Set(['tmp']))).toBe(false);
  });

  it('leaves no sentinel member in the set', () => {
    expect(resolveExcludedDirectories(['dist']).has('\0dist')).toBe(false);
  });
});

describe('excluded sets and caps around a package dist', () => {
  it('regression: a caller-supplied set holding dist keeps every dist excluded, in the tree and for a change', async () => {
    const root = project(files());
    const custom = new Set([...EXCLUDED_DIRECTORIES, 'tmp']);
    expect((await selected(root, custom)).some((path) => path.includes('dist/'))).toBe(false);
    expect(await readProjectChange(root, 'packages/ui/dist/index.mjs', undefined, custom)).toBeNull();
    expect(await readProjectChange(root, 'packages/ui/dist/index.mjs', undefined, new Set(['dist']))).toBeNull();
  });

  it('regression: an explicitly ignored ancestor of a package reads nothing under it', async () => {
    const root = project(files());
    const excluded = resolveExcludedDirectories(['packages']);
    expect((await selected(root, excluded)).some((path) => path.startsWith('packages/'))).toBe(false);
    expect(await readProjectChange(root, 'packages/ui/dist/index.mjs', undefined, excluded)).toBeNull();
    expect(await readProjectChange(root, 'packages/ui/src/index.ts', undefined, excluded)).toBeNull();
  });

  it('regression: a root .gitignore of the package excludes its dist and the rest of it', async () => {
    const root = project({ ...files(), '.gitignore': 'packages/ui/\n' });
    expect(await readProjectChange(root, 'packages/ui/dist/index.mjs', undefined, undefined, createProjectIgnore(root))).toBeNull();
    expect((await selected(root)).some((path) => path.startsWith('packages/ui/'))).toBe(false);
  });

  it('regression: a dist/chunks directory link out of the project loads no ignore rules and reads nothing through it', async () => {
    const root = project(files());
    const outside = project({ '.gitignore': '!*', 'chunk-b.mjs': 'outside' });
    try {
      symlinkSync(outside, join(root, 'packages', 'ui', 'dist', 'linked'), 'junction'); // a junction on Windows, a symlink elsewhere
    } catch {
      return; // no link privilege on this machine
    }
    const loaded: string[] = [];
    const real = createProjectIgnore(root);
    const ignore = { ...real, ensureLoaded: (path: string) => (loaded.push(path), real.ensureLoaded(path)) };
    for (const path of ['packages/ui/dist/linked/chunk-b.mjs', 'packages/ui/dist/linked/gone.mjs', 'packages/ui/dist/linked/deep/gone.mjs']) {
      expect(await isExcludedProjectPath(root, path, undefined, ignore)).toBe(true);
      expect(await readProjectChange(root, path, undefined, undefined, ignore)).toBeNull();
    }
    expect(loaded.some((path) => path.includes('linked'))).toBe(false);
    // The unlinked rest of the same dist is still read, a deleted file's missing tail included.
    expect(await isExcludedProjectPath(root, 'packages/ui/dist/chunks/chunk-a.mjs', undefined, ignore)).toBe(false);
    expect(await isExcludedProjectPath(root, 'packages/ui/dist/chunks/gone.mjs', undefined, ignore)).toBe(false);
    mkdirSync(join(root, 'packages', 'ui', 'dist', 'plain'));
    writeFileSync(join(root, 'packages', 'ui', 'dist', 'plain', 'x.mjs'), 'x');
    expect(await isExcludedProjectPath(root, 'packages/ui/dist/plain/x.mjs', undefined, ignore)).toBe(false);
  });

  it('regression: package dist files count against the caps like any file', async () => {
    const root = project(files());
    const read = async (limits?: ProjectLimits) => {
      const ignore = createProjectIgnore(root);
      const first = await expandLinkedRoots(root, ['frontend'], { excluded: undefined, ignore });
      return readProjectTree(root, limits, undefined, first, ignore);
    };
    const all = await read();
    const total = Object.keys(all.files).length + Object.keys(all.binary).length;
    const capped = await read({ maxFiles: total - 2, maxFileBytes: PROJECT_LIMITS.maxFileBytes, maxTotalBytes: PROJECT_LIMITS.maxTotalBytes });
    expect(Object.keys(capped.files).length + Object.keys(capped.binary).length).toBe(total - 2);
    expect(capped.capped).toBe(2);
  });
});

describe('declaresDistEntry', () => {
  it.each([
    [{ main: './dist/index.js' }, true],
    [{ module: 'dist/index.mjs' }, true],
    [{ exports: { '.': { import: './dist/index.mjs' } } }, true],
    [{ exports: ['./src/a.js', './dist/b.js'] }, true],
    [{ main: 'src/index.js', exports: './src/index.js' }, false],
    [{ main: './distinct/index.js' }, false],
    [{ scripts: { build: 'dist/x' } }, false],
    [{}, false],
  ])('%j → %s', (manifest, expected) => {
    expect(declaresDistEntry(manifest)).toBe(expected);
  });
});
