/**
 * Reading project files without trusting they stayed put (`projectFiles.ts`): a file
 * whose path no longer resolves to what was checked is never sent, and a deleted
 * directory is one `deleted` change.
 */
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ASSET_EXTENSIONS, isAssetPath, isExcludedPath, isManifestStateEntry, parseFirstRoots, readProjectChange, readProjectTree } from '../../src/launcher/server/projectFiles.js';
import { readContained } from '../../src/shared/containedFile.js';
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

describe('readContained', () => {
  it('reads a file that is still where it was checked', async () => {
    const root = project({ 'a.txt': 'alpha' });
    const absolute = join(root, 'a.txt');
    const bytes = await readContained(root, absolute, { real: realpathSync(absolute) }, 1_000);
    expect(Buffer.from(bytes!).toString('utf8')).toBe('alpha');
  });

  it('drops a file whose path now resolves elsewhere (swapped between the check and the read)', async () => {
    const root = project({ 'a.txt': 'alpha', 'b.txt': 'bravo' });
    // Checked as b.txt, but the path read is a.txt: what the check saw is not what the path is now.
    expect(await readContained(root, join(root, 'a.txt'), { real: realpathSync(join(root, 'b.txt')) }, 1_000)).toBeNull();
  });

  it('drops a file that is gone, grew past the cap, or became a directory', async () => {
    const root = project({ 'a.txt': 'alpha', 'big.txt': 'x'.repeat(50) });
    const gone = join(root, 'a.txt');
    const real = realpathSync(gone);
    rmSync(gone);
    expect(await readContained(root, gone, { real }, 1_000)).toBeNull();
    expect(await readContained(root, join(root, 'big.txt'), { real: realpathSync(join(root, 'big.txt')) }, 10)).toBeNull();
    mkdirSync(join(root, 'dir'));
    expect(await readContained(root, join(root, 'dir'), { real: realpathSync(join(root, 'dir')) }, 1_000)).toBeNull();
  });
});

describe('readProjectTree', () => {
  it('counts the files past a project-wide cap instead of listing each, and still lists an oversize file', async () => {
    const root = project({ 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c', 'd.txt': 'd' });
    const tree = await readProjectTree(root, { maxFiles: 2, maxFileBytes: 10, maxTotalBytes: 100 });
    expect(Object.keys(tree.files)).toEqual(['a.txt', 'b.txt']);
    expect(tree).toMatchObject({ capped: 2, skipped: [] });
    writeFileSync(join(root, 'e.txt'), 'x'.repeat(50));
    // e.txt is oversize but past the file cap: counted from its directory entry alone (no stat), so capped, not skipped.
    expect(await readProjectTree(root, { maxFiles: 2, maxFileBytes: 10, maxTotalBytes: 100 })).toMatchObject({ capped: 3, skipped: [] });
  });

  it('regression: the manifest folder keeps its files and never yields its subdirectories (cache, worktrees)', async () => {
    const root = project({ '.builderforce/builderforce.json': '{}', '.builderforce/cache/a.txt': 'a', '.builderforce/worktrees/x/b.ts': 'b', 'src/a.ts': 'a' });
    const tree = await readProjectTree(root);
    expect(Object.keys(tree.files).sort()).toEqual(['.builderforce/builderforce.json', 'src/a.ts']);
    expect(tree).toMatchObject({ capped: 0, skipped: [] });
  });

  it('regression: a nested .builderforce directory is an ordinary directory', async () => {
    const root = project({ 'sub/.builderforce/cache/x.txt': 'x' });
    expect(Object.keys((await readProjectTree(root)).files)).toEqual(['sub/.builderforce/cache/x.txt']);
  });

  it('regression: past the file cap a file is counted from its entry alone, with no containment check (an outside link is capped, not skipped)', async () => {
    const root = project({ 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c', 'd.txt': 'd', 'e.txt': 'e' });
    const outside = project({ 'secret.txt': 'secret' });
    let linked = true;
    try {
      symlinkSync(join(outside, 'secret.txt'), join(root, 'f-link.txt'), 'file');
    } catch {
      linked = false; // no symlink privilege: the plain count below still holds
    }
    const tree = await readProjectTree(root, { maxFiles: 2, maxFileBytes: 100, maxTotalBytes: 1_000 });
    expect(Object.keys(tree.files)).toEqual(['a.txt', 'b.txt']);
    expect(tree.capped).toBe(linked ? 4 : 3);
    expect(tree.skipped).toEqual([]); // an outside link read through containedFile would be listed here
  });

  it('regression: sources are read before assets, so a total cap cuts the asset (public/big.png sorts before src/app.ts)', async () => {
    const root = project({ 'public/big.png': 'p'.repeat(80), 'src/app.ts': 'app' });
    const tree = await readProjectTree(root, { maxFiles: 100, maxFileBytes: 1_000, maxTotalBytes: 50 });
    expect(Object.keys(tree.files)).toEqual(['src/app.ts']);
    expect(tree).toMatchObject({ capped: 1, skipped: [] });
  });

  it('reads deferred assets after the sources, in walk order, when they fit', async () => {
    const root = project({ 'a/x.png': 'x', 'b.ts': 'b', 'c/y.ts': 'y' });
    expect(Object.keys((await readProjectTree(root)).files)).toEqual(['b.ts', 'c/y.ts', 'a/x.png']);
  });
});

describe('isAssetPath', () => {
  it('is case-insensitive, and a file without an extension is not an asset', () => {
    for (const name of ['a.png', 'A.PNG', 'x.Wasm', 'doc.PdF', 'font.woff2', 'a.tar.gz']) expect(isAssetPath(name)).toBe(true);
    for (const name of ['Makefile', 'a.ts', 'a.json', '.png', 'png']) expect(isAssetPath(name)).toBe(false);
    expect(ASSET_EXTENSIONS.has('.png')).toBe(true);
    expect(Object.isFrozen(ASSET_EXTENSIONS)).toBe(true);
  });
});

describe('isExcludedPath manifest folder', () => {
  it('regression: only subdirectories of the root .builderforce are excluded', () => {
    expect(isExcludedPath('.builderforce/cache/a.txt')).toBe(true);
    expect(isExcludedPath('.builderforce/worktrees/x/b.ts')).toBe(true);
    expect(isExcludedPath('.builderforce/builderforce.json')).toBe(false);
    expect(isExcludedPath('sub/.builderforce/cache/x')).toBe(false);
    expect(isManifestStateEntry('.builderforce/cache', true)).toBe(true);
    expect(isManifestStateEntry('.builderforce/builderforce.json', false)).toBe(false);
  });

  it('regression: a change under .builderforce/cache is not read, one to the manifest is', async () => {
    const root = project({ '.builderforce/builderforce.json': '{}', '.builderforce/cache/a.txt': 'a' });
    expect(await readProjectChange(root, '.builderforce/cache/a.txt')).toBeNull();
    expect(await readProjectChange(root, '.builderforce/builderforce.json')).toEqual({ path: '.builderforce/builderforce.json', content: '{}' });
  });
});

describe('readProjectTree order', () => {
  const limits = { maxFiles: 2, maxFileBytes: 100, maxTotalBytes: 1_000 };

  it('reads a first folder before the caps are used up', async () => {
    const root = project({ 'a/1': '1', 'a/2': '2', 'a/3': '3', 'a/4': '4', 'a/5': '5', 'svc/wrangler.toml': 'name = "api"' });
    const tree = await readProjectTree(root, limits, undefined, ['/svc', 'svc', 'missing', 'a/1', '..']);
    expect(Object.keys(tree.files)).toEqual(['svc/wrangler.toml', 'a/1']);
    expect(tree).toMatchObject({ capped: 4, skipped: [] });
  });

  it('regression: a first root under the manifest folder is not walked', async () => {
    const root = project({ '.builderforce/builderforce.json': '{}', '.builderforce/cache/a.txt': 'a', 'b.txt': 'b' });
    const tree = await readProjectTree(root, undefined, undefined, ['.builderforce/cache']);
    expect(Object.keys(tree.files).sort()).toEqual(['.builderforce/builderforce.json', 'b.txt']);
  });

  it('regression: a first root reads its own assets before the rest of the project, so a total cap cuts the rest', async () => {
    const root = project({ 'other/a.ts': 'a'.repeat(50), 'svc/public/logo.png': 'p'.repeat(60), 'svc/src/main.ts': 'm' });
    const tree = await readProjectTree(root, { maxFiles: 10, maxFileBytes: 100, maxTotalBytes: 70 }, undefined, ['svc']);
    expect(Object.keys(tree.files).sort()).toEqual(['svc/public/logo.png', 'svc/src/main.ts']);
    expect(tree.capped).toBe(1);
  });

  it('reads breadth-first, and a folder inside a first folder only once', async () => {
    const root = project({ 'a/deep/y': 'y', 'b/x': 'x', 'root.txt': 'r' });
    expect(Object.keys((await readProjectTree(root)).files)).toEqual(['root.txt', 'b/x', 'a/deep/y']);
    expect(Object.keys((await readProjectTree(root, undefined, undefined, ['a', 'a/deep'])).files)).toEqual(['a/deep/y', 'root.txt', 'b/x']);
  });
});

describe('parseFirstRoots', () => {
  it('normalizes project folders', () => {
    expect(parseFirstRoots(['/api', 'web//app/', '/'])).toEqual(['api', 'web/app']);
  });

  it('refuses traversal, backslashes, drive letters, NUL, long values and too many', () => {
    for (const value of ['..', 'a/../b', '.', 'a\\b', 'C:/x', '/C:/x', 'a\0', 'x'.repeat(257)]) expect(parseFirstRoots([value])).toBeNull();
    expect(parseFirstRoots(Array.from({ length: 33 }, () => 'api'))).toBeNull();
  });
});

describe('readProjectChange', () => {
  it('a deleted directory is one deleted change for its path', async () => {
    const root = project({ 'web/src/a.ts': 'a' });
    rmSync(join(root, 'web'), { recursive: true, force: true });
    expect(await readProjectChange(root, 'web')).toEqual({ path: 'web', deleted: true });
  });

  it('a changed file is read through the same containment', async () => {
    const root = project({ 'a.txt': 'one' });
    writeFileSync(join(root, 'a.txt'), 'two');
    expect(await readProjectChange(root, 'a.txt')).toEqual({ path: 'a.txt', content: 'two' });
  });
});
