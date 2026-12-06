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
import { mapLimit } from '../../src/shared/mapLimit.js';
import { EXCLUDED_DIRECTORIES } from '../../src/launcher/protocol.js';
import { reserveCandidates } from '../../src/launcher/server/reserveCandidates.js';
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

describe('mapLimit', () => {
  it('regression: never has more than the limit in flight, and returns results in item order', async () => {
    let inFlight = 0;
    let peak = 0;
    const items = Array.from({ length: 100 }, (_, i) => i);
    const results = await mapLimit(items, 8, async (item) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, (100 - item) % 7)); // finish out of order
      inFlight--;
      return item * 2;
    });
    expect(peak).toBeLessThanOrEqual(8);
    expect(peak).toBeGreaterThan(1);
    expect(results).toEqual(items.map((item) => item * 2));
  });

  it('handles an empty list and rethrows the first failure', async () => {
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
    await expect(mapLimit([1, 2, 3], 2, async (item) => { if (item === 2) throw new Error('boom'); return item; })).rejects.toThrow('boom');
  });

  it('refuses a limit that is not an integer >= 1', async () => {
    for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) await expect(mapLimit([1], limit, async (n) => n)).rejects.toThrow(RangeError);
  });
});

describe('reserveCandidates', () => {
  const limits = { maxFiles: 3, maxFileBytes: 10, maxTotalBytes: 20 };
  const file = (size: number) => ({ real: `/r/${size}`, size });

  it('oversize, outside and directory candidates consume no slot; a dangling link is none', () => {
    const { outcomes, selected } = reserveCandidates([file(11), 'outside', 'directory', null, file(1), file(2), file(3)], limits, { count: 0, total: 0 });
    expect(outcomes).toEqual(['skipped', 'skipped', 'skipped', 'none', 0, 1, 2]);
    expect(selected.map((s) => s.index)).toEqual([4, 5, 6]);
  });

  it('caps by count in candidate order, using the slots already committed', () => {
    const { outcomes } = reserveCandidates([file(1), file(1), file(1)], limits, { count: 2, total: 0 });
    expect(outcomes).toEqual([0, 'capped', 'capped']);
  });

  it('the total-bytes boundary is inclusive, and each selected file gets the bytes left', () => {
    const { outcomes, selected } = reserveCandidates([file(10), file(10), file(1)], limits, { count: 0, total: 0 });
    expect(outcomes).toEqual([0, 1, 'capped']); // 10 + 10 = 20 fits exactly; one byte more does not
    expect(selected.map((s) => s.maxBytes)).toEqual([10, 10]);
    expect(reserveCandidates([file(5)], limits, { count: 0, total: 16 }).outcomes).toEqual(['capped']);
    expect(reserveCandidates([file(4)], limits, { count: 0, total: 16 }).selected[0]!.maxBytes).toBe(4);
  });
});

describe('readProjectTree concurrent reads', () => {
  it('regression: 200 files are read with the serial order, skipped and capped (assets deferred, first root first)', async () => {
    const files: Record<string, string> = { 'svc/main.ts': 'svc', 'svc/logo.png': 'png', 'a.png': 'png', 'z.ts': 'z' };
    const expected: string[] = ['svc/main.ts', 'svc/logo.png'];
    const rootSources: string[] = ['z.ts'];
    for (let i = 0; i < 100; i++) {
      const name = `d${String(i % 10)}/f${String(i).padStart(3, '0')}.ts`;
      files[name] = `file ${i}`;
      rootSources.push(name);
    }
    for (let i = 0; i < 96; i++) files[`img/p${String(i).padStart(3, '0')}.png`] = `img ${i}`;
    const root = project(files);
    const tree = await readProjectTree(root, undefined, undefined, ['svc']);
    // Breadth-first: root files (z.ts), then d0..d9 in order, then img/; assets (a.png, img/*) after every source.
    const sources = ['z.ts', ...Array.from({ length: 10 }, (_, d) => rootSources.filter((p) => p.startsWith(`d${d}/`)).sort()).flat()];
    const assets = ['a.png', ...Array.from({ length: 96 }, (_, i) => `img/p${String(i).padStart(3, '0')}.png`)];
    expect(Object.keys(tree.files)).toEqual([...expected, ...sources, ...assets]);
    expect(tree).toMatchObject({ binary: {}, skipped: [], capped: 0 });
    expect(Object.keys(tree.files)).toHaveLength(2 + 101 + 97);
  });

  it('regression: caps stay exact with concurrent reads (maxFiles N yields N files + the rest counted)', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 60; i++) files[`f${String(i).padStart(2, '0')}.txt`] = 'x';
    const root = project(files);
    const tree = await readProjectTree(root, { maxFiles: 45, maxFileBytes: 10, maxTotalBytes: 1_000 });
    expect(Object.keys(tree.files)).toEqual(Array.from({ length: 45 }, (_, i) => `f${String(i).padStart(2, '0')}.txt`));
    expect(tree).toMatchObject({ capped: 15, skipped: [] });
  });

  it('regression: the total-bytes cap is respected exactly with concurrent reads', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 40; i++) files[`f${String(i).padStart(2, '0')}.txt`] = 'abcde'; // 5 bytes each
    const root = project(files);
    const tree = await readProjectTree(root, { maxFiles: 100, maxFileBytes: 10, maxTotalBytes: 100 });
    expect(Object.keys(tree.files)).toHaveLength(20);
    expect(tree).toMatchObject({ capped: 20, skipped: [] });
  });

  it('regression: oversize and outside-link files free their slots, across more than one chunk (maxFiles 40 over 50 files)', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 50; i++) files[`f${String(i).padStart(2, '0')}.txt`] = i % 5 === 0 ? 'x'.repeat(50) : 'x'; // every 5th is oversize
    const root = project(files);
    const outside = project({ 'secret.txt': 'secret' });
    let linked = true;
    try {
      symlinkSync(join(outside, 'secret.txt'), join(root, 'f01-link.txt'), 'file');
    } catch {
      linked = false; // no symlink privilege: the oversize cases still hold
    }
    const tree = await readProjectTree(root, { maxFiles: 40, maxFileBytes: 10, maxTotalBytes: 1_000 });
    // 10 oversize (skipped), 40 small files read: the slots the skipped ones did not use go to later files.
    expect(Object.keys(tree.files)).toHaveLength(40);
    expect(tree.skipped.filter((path) => path !== 'f01-link.txt')).toHaveLength(10);
    expect(tree.skipped.includes('f01-link.txt')).toBe(linked);
    expect(tree.capped).toBe(0);
  });

  it('regression: under a file cap sources are read and assets are cut first', async () => {
    const root = project({ 'a/logo.png': 'p', 'b.ts': 'b', 'c/d.ts': 'd', 'e.wasm': 'w' });
    const tree = await readProjectTree(root, { maxFiles: 2, maxFileBytes: 100, maxTotalBytes: 1_000 });
    expect(Object.keys(tree.files)).toEqual(['b.ts', 'c/d.ts']);
    expect(tree).toMatchObject({ capped: 2, skipped: [] });
  });

  it('regression: under a file cap a first root is read in full before the rest of the project', async () => {
    const root = project({ 'a/1.ts': '1', 'a/2.ts': '2', 'svc/x.ts': 'x', 'svc/y.ts': 'y', 'svc/z.ts': 'z' });
    const tree = await readProjectTree(root, { maxFiles: 4, maxFileBytes: 100, maxTotalBytes: 1_000 }, undefined, ['svc']);
    expect(Object.keys(tree.files)).toEqual(['svc/x.ts', 'svc/y.ts', 'svc/z.ts', 'a/1.ts']);
    expect(tree.capped).toBe(1);
  });

  it('regression: a directory that cannot be read rejects the read', async () => {
    const root = project({ 'a.txt': 'a' });
    await expect(readProjectTree(join(root, 'missing'))).rejects.toThrow();
  });

  it('regression: .wrangler, .vscode-test, .turbo and .gradle directories are never read', async () => {
    const root = project({ '.wrangler/state/a.txt': 'a', '.vscode-test/vscode/b.js': 'b', 'pkg/.turbo/c.log': 'c', '.gradle/d.bin': 'd', 'src/ok.ts': 'ok' });
    expect(Object.keys((await readProjectTree(root)).files)).toEqual(['src/ok.ts']);
    for (const name of ['.wrangler', '.vscode-test', '.turbo', '.gradle']) expect(EXCLUDED_DIRECTORIES).toContain(name);
    expect(isExcludedPath('x/.wrangler/y')).toBe(true);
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
