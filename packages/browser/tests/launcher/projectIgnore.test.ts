/**
 * `.gitignore` rules in the launcher's project snapshot and change check (`projectIgnore.ts`), and the
 * linked local packages read with their service (`linkedRoots.ts`).
 */
import { realpathSync, symlinkSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { expandLinkedRoots } from '../../src/launcher/server/linkedRoots.js';
import { isExcludedPath, readProjectChange, readProjectTree } from '../../src/launcher/server/projectFiles.js';
import { createProjectIgnore } from '../../src/launcher/server/projectIgnore.js';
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

describe('readProjectTree with .gitignore', () => {
  it('regression: a nested ignored directory and a root-ignored file are never read', async () => {
    const root = project({
      '.gitignore': '*.log\n',
      'a.ts': 'a',
      'debug.log': 'log',
      'web/.gitignore': 'public/ort/\ngenerated.json\n',
      'web/src/main.ts': 'm',
      'web/public/ort/model.onnx': 'big',
      'web/generated.json': '{}',
      'web/keep.json': '{}',
      'web/deep/trace.log': 'log',
    });
    const tree = await readProjectTree(root);
    expect(Object.keys(tree.files).sort()).toEqual(['.gitignore', 'a.ts', 'web/.gitignore', 'web/keep.json', 'web/src/main.ts']);
    expect(tree).toMatchObject({ capped: 0, skipped: [] });
  });

  it('regression: a negation re-includes a file, and a deeper .gitignore overrides a shallower one', async () => {
    const root = project({
      '.gitignore': '*.txt\n!keep.txt\n',
      'drop.txt': 'x',
      'keep.txt': 'k',
      'sub/.gitignore': '!drop.txt\n',
      'sub/drop.txt': 'back',
    });
    const tree = await readProjectTree(root);
    expect(Object.keys(tree.files).sort()).toEqual(['.gitignore', 'keep.txt', 'sub/.gitignore', 'sub/drop.txt']);
  });

  it('regression: env files are kept although ignored; other ignored files are not', async () => {
    const root = project({
      '.gitignore': '.env\n.env.*\n.dev.vars\nsecret.txt\n',
      '.env': 'A=1',
      '.env.local': 'B=2',
      '.dev.vars': 'C=3',
      'api/.dev.vars': 'D=4',
      'secret.txt': 's',
    });
    const tree = await readProjectTree(root);
    expect(Object.keys(tree.files).sort()).toEqual(['.dev.vars', '.env', '.env.local', '.gitignore', 'api/.dev.vars']);
  });

  it('regression: .git/info/exclude is honored, with the lowest precedence', async () => {
    const root = project({ '.git/info/exclude': '*.tmp\nlocal.txt\n', '.gitignore': '!local.txt\n', 'a.tmp': 'x', 'local.txt': 'l', 'a.ts': 'a' });
    expect(Object.keys((await readProjectTree(root)).files).sort()).toEqual(['.gitignore', 'a.ts', 'local.txt']);
  });

  it('regression: a project with no .gitignore reads exactly as before', async () => {
    const root = project({ 'a.log': 'a', 'b/c.txt': 'c', 'public/ort/x.bin': 'x' });
    expect(Object.keys((await readProjectTree(root)).files)).toEqual(['a.log', 'b/c.txt', 'public/ort/x.bin']);
  });

  it('regression: a first root that is ignored is not walked, and a first root reads its own .gitignore', async () => {
    const root = project({ '.gitignore': 'gen/\n', 'gen/a.ts': 'a', 'svc/.gitignore': 'out.txt\n', 'svc/out.txt': 'o', 'svc/main.ts': 'm' });
    const tree = await readProjectTree(root, undefined, undefined, ['gen', 'svc']);
    expect(Object.keys(tree.files).sort()).toEqual(['.gitignore', 'svc/.gitignore', 'svc/main.ts']);
  });
});

describe('git semantics of the ignore rules', () => {
  it('regression: a file under an ignored directory cannot be re-included (build/ then !build/keep.js), in the walk and in isExcludedPath', async () => {
    const root = project({ '.gitignore': 'build/\n!build/keep.js\n', 'build/keep.js': 'k', 'build/x.js': 'x', 'ok.ts': 'o' });
    expect(Object.keys((await readProjectTree(root)).files).sort()).toEqual(['.gitignore', 'ok.ts']);
    const ignore = createProjectIgnore(root);
    await ignore.refresh('');
    expect(isExcludedPath('build/keep.js', undefined, ignore)).toBe(true);
  });

  it('regression: an anchored /x in a nested .gitignore matches only in that directory', async () => {
    const root = project({ 'web/.gitignore': '/x\n', 'web/x': '1', 'web/sub/x': '2', 'x': '3' });
    expect(Object.keys((await readProjectTree(root)).files).sort()).toEqual(['web/.gitignore', 'web/sub/x', 'x']);
  });

  it('regression: foo/ matches a directory, not a file named foo', async () => {
    const root = project({ '.gitignore': 'foo/\n', foo: 'file', 'bar/foo/a.txt': 'a', 'bar/b.txt': 'b' });
    expect(Object.keys((await readProjectTree(root)).files).sort()).toEqual(['.gitignore', 'bar/b.txt', 'foo']);
  });

  it('regression: an env file inside an ignored directory stays dropped, and an .env DIRECTORY is not kept', async () => {
    const root = project({ '.gitignore': 'secrets/\n.env/\n', 'secrets/.env': 'A=1', '.env/a.txt': 'a', 'ok.ts': 'o' });
    expect(Object.keys((await readProjectTree(root)).files).sort()).toEqual(['.gitignore', 'ok.ts']);
    const ignore = createProjectIgnore(root);
    await ignore.refresh('');
    expect(isExcludedPath('secrets/.env', undefined, ignore)).toBe(true);
  });

  it('regression: ensureLoaded loads the rules above a path no walk has listed, and a missing .gitignore drops its rules', async () => {
    const root = project({ 'deep/nest/.gitignore': 'x.txt\n', 'deep/nest/x.txt': 'x' });
    const ignore = createProjectIgnore(root);
    expect(isExcludedPath('deep/nest/x.txt', undefined, ignore)).toBe(false); // rules not loaded yet
    await ignore.ensureLoaded('deep/nest/x.txt');
    expect(isExcludedPath('deep/nest/x.txt', undefined, ignore)).toBe(true);
    await ignore.refresh('deep/nest', false); // its .gitignore is gone
    expect(isExcludedPath('deep/nest/x.txt', undefined, ignore)).toBe(false);
  });

  it('regression: matching is case-insensitive only when asked (git follows the filesystem)', async () => {
    const root = project({ '.gitignore': '*.LOG\n' });
    const insensitive = createProjectIgnore(root, { ignoreCase: true });
    const sensitive = createProjectIgnore(root, { ignoreCase: false });
    await insensitive.refresh('');
    await sensitive.refresh('');
    expect(insensitive.ignores('a.log', false)).toBe(true);
    expect(sensitive.ignores('a.log', false)).toBe(false);
    expect(sensitive.ignores('a.LOG', false)).toBe(true);
  });
});

describe('isExcludedPath and readProjectChange with ignore rules', () => {
  it('regression: an ignored path, or one under an ignored directory, is excluded; env files are not', async () => {
    const root = project({ '.gitignore': 'build/\n*.log\n.env\n', 'web/.gitignore': 'cache/\n' });
    const ignore = createProjectIgnore(root);
    await ignore.refresh('');
    await ignore.refresh('web');
    expect(isExcludedPath('build/x.js', undefined, ignore)).toBe(true);
    expect(isExcludedPath('a/b.log', undefined, ignore)).toBe(true);
    expect(isExcludedPath('web/cache/y', undefined, ignore)).toBe(true);
    expect(isExcludedPath('.env', undefined, ignore)).toBe(false);
    expect(isExcludedPath('src/a.ts', undefined, ignore)).toBe(false);
    expect(isExcludedPath('build/x.js')).toBe(false); // without the rules, nothing changes
  });

  it('regression: a changed ignored file is not read, and refreshing a .gitignore applies its new rules', async () => {
    const root = project({ 'a.log': 'a', '.gitignore': '*.log\n' });
    const ignore = createProjectIgnore(root);
    await ignore.refresh('');
    expect(await readProjectChange(root, 'a.log', undefined, undefined, ignore)).toBeNull();
    const { writeFileSync } = await import('node:fs');
    writeFileSync(`${root}/.gitignore`, '');
    await ignore.refresh('');
    expect(await readProjectChange(root, 'a.log', undefined, undefined, ignore)).toEqual({ path: 'a.log', content: 'a' });
  });
});

describe('expandLinkedRoots', () => {
  const pkg = (dependencies: Record<string, string>, field = 'dependencies') => JSON.stringify({ name: 'x', [field]: dependencies });

  it('regression: link: and file: directories follow their service, in order; outside targets, tarballs and workspace: are dropped', async () => {
    const root = project({
      'frontend/package.json': pkg({ a: 'link:../packages/a', b: 'file:../packages/b', c: 'link:../../outside', d: 'file:../vendor/d.tgz', e: 'workspace:*', f: '^1.0.0' }),
      'api/package.json': pkg({ g: 'link:../packages/g' }, 'devDependencies'),
      'packages/a/index.ts': 'a',
      'packages/b/index.ts': 'b',
      'packages/g/index.ts': 'g',
    });
    expect(await expandLinkedRoots(root, ['frontend', '/api/'])).toEqual(['frontend', 'packages/a', 'packages/b', 'api', 'packages/g']);
  });

  it('regression: links are followed transitively, and a cycle or repeat is read once', async () => {
    const root = project({
      'svc/package.json': pkg({ a: 'link:../packages/a' }),
      'packages/a/package.json': pkg({ b: 'link:../b', svc: 'link:../../svc' }),
      'packages/b/package.json': pkg({ a: 'link:../a' }),
    });
    expect(await expandLinkedRoots(root, ['svc', 'svc'])).toEqual(['svc', 'packages/a', 'packages/b']);
  });

  it('regression: the number of added roots is capped, and a service without a package.json adds none', async () => {
    const deps: Record<string, string> = {};
    for (let i = 0; i < 10; i++) deps[`p${i}`] = `link:../packages/p${i}`;
    const files: Record<string, string> = { 'svc/package.json': pkg(deps) };
    for (let i = 0; i < 10; i++) files[`packages/p${i}/index.ts`] = 'p';
    const root = project(files);
    expect(await expandLinkedRoots(root, ['svc'], { maxExtra: 3 })).toEqual(['svc', 'packages/p0', 'packages/p1', 'packages/p2']);
    expect(await expandLinkedRoots(root, ['nope'])).toEqual(['nope']);
  });

  it('regression: absolute, drive-letter and ../ file: targets, and a symlinked target, are refused', async () => {
    const outside = project({ 'pkg/index.ts': 'o' });
    const root = project({
      'svc/package.json': pkg({ a: `file:${outside}/pkg`, b: 'file:C:\\Windows', c: 'file:../../../escape', d: 'link:../packages/real', e: 'link:../packages/ln' }),
      'packages/real/index.ts': 'r',
    });
    try {
      symlinkSync(`${outside}/pkg`, `${root}/packages/ln`, 'dir');
    } catch {
      // no symlink privilege: the other refusals still hold
    }
    expect(await expandLinkedRoots(root, ['svc'])).toEqual(['svc', 'packages/real']);
  });

  it('regression: an excluded or git-ignored target is neither added nor followed, and does not use the cap', async () => {
    const root = project({
      '.gitignore': 'gen/\n',
      'svc/package.json': pkg({ a: 'link:../node_modules/x', b: 'link:../gen/pkg', c: 'link:../packages/ok' }),
      'node_modules/x/package.json': pkg({ deep: 'link:../../packages/deep' }),
      'gen/pkg/index.ts': 'g',
      'packages/ok/index.ts': 'k',
      'packages/deep/index.ts': 'd',
    });
    const ignore = createProjectIgnore(root);
    expect(await expandLinkedRoots(root, ['svc'], { ignore, maxExtra: 1 })).toEqual(['svc', 'packages/ok']);
  });

  it('regression: a malformed, unreadable-as-file or oversize package.json is reported, not swallowed; a missing one is silent', async () => {
    const root = project({ 'bad/package.json': '{ nope', 'huge/package.json': ' '.repeat(1024 * 1024 + 1), 'dir/package.json/x': '1' });
    const warnings: string[] = [];
    expect(await expandLinkedRoots(root, ['bad', 'huge', 'dir', 'missing'], { onWarning: (message) => warnings.push(message) })).toEqual(['bad', 'huge', 'dir', 'missing']);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toMatch(/bad\/package\.json is not valid JSON/);
    expect(warnings[1]).toMatch(/huge\/package\.json is larger than/);
    expect(warnings[2]).toMatch(/dir\/package\.json is not a file/);
  });

  it('regression: with a tiny total budget a service reads its linked package before an unrelated folder', async () => {
    const root = project({
      'aaa/other.ts': 'o'.repeat(40),
      'frontend/package.json': pkg({ lib: 'link:../packages/lib' }),
      'packages/lib/index.ts': 'l'.repeat(40),
    });
    const limits = { maxFiles: 100, maxFileBytes: 1_000, maxTotalBytes: 400 };
    const first = await expandLinkedRoots(root, ['frontend']);
    const tight = { ...limits, maxTotalBytes: 40 + (await readProjectTree(root, limits, undefined, ['frontend'])).files['frontend/package.json']!.length };
    const tree = await readProjectTree(root, tight, undefined, first);
    expect(Object.keys(tree.files)).toContain('packages/lib/index.ts');
    expect(Object.keys(tree.files)).not.toContain('aaa/other.ts');
    expect(tree.capped).toBe(1);
  });
});
