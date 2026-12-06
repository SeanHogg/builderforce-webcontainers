/** A service's tsconfig `paths` aliases into sibling folders are read with it: the OWNING package of each target, through the same acceptance as a `package.json` link. */
import { realpathSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { expandLinkedRoots } from '../../src/launcher/server/linkedRoots.js';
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

const tsconfig = (paths: Record<string, string[]>, extra: Record<string, unknown> = {}) => JSON.stringify({ compilerOptions: { paths, ...extra } });

describe('expandLinkedRoots with tsconfig paths', () => {
  it('regression: aliases at ../packages/a/src/index.ts and ../packages/b/src/* insert packages/a and packages/b after the service', async () => {
    const root = project({
      'api/package.json': '{}',
      'api/tsconfig.json': tsconfig({ '@a/x': ['../packages/a/src/index.ts'], '@b/*': ['../packages/b/src/*'], '@own/*': ['./src/*'] }),
      'packages/a/package.json': '{}', 'packages/a/src/index.ts': 'a',
      'packages/b/package.json': '{}', 'packages/b/src/x.ts': 'b',
      'web/package.json': '{}',
    });
    expect(await expandLinkedRoots(root, ['api', 'web'])).toEqual(['api', 'packages/a', 'packages/b', 'web']);
  });

  it('puts the package.json links first, then the tsconfig owners, each once', async () => {
    const root = project({
      'api/package.json': JSON.stringify({ dependencies: { b: 'link:../packages/b' } }),
      'api/tsconfig.json': tsconfig({ '@a/*': ['../packages/a/src/*'], '@b': ['../packages/b/src/index.ts'] }),
      'packages/a/package.json': '{}', 'packages/b/package.json': '{}',
    });
    expect(await expandLinkedRoots(root, ['api'])).toEqual(['api', 'packages/b', 'packages/a']);
  });

  it('reads JSONC, falls back to jsconfig.json, and merges a relative extends inside the service when the child has no paths', async () => {
    const jsonc = project({
      'api/tsconfig.json': '{ // c\n "compilerOptions": { "paths": { "@a": ["../packages/a/index.ts",], }, }, }',
      'packages/a/package.json': '{}',
    });
    expect(await expandLinkedRoots(jsonc, ['api'])).toEqual(['api', 'packages/a']);
    const js = project({ 'api/jsconfig.json': tsconfig({ '@a': ['../packages/a/index.ts'] }), 'packages/a/package.json': '{}' });
    expect(await expandLinkedRoots(js, ['api'])).toEqual(['api', 'packages/a']);
    const extended = project({
      'api/tsconfig.json': JSON.stringify({ extends: './tsconfig.base.json' }),
      'api/tsconfig.base.json': tsconfig({ '@a': ['../packages/a/index.ts'] }),
      'packages/a/package.json': '{}',
    });
    expect(await expandLinkedRoots(extended, ['api'])).toEqual(['api', 'packages/a']);
  });

  it('follows an owner\'s package.json links but not its tsconfig', async () => {
    const root = project({
      'api/tsconfig.json': tsconfig({ '@a': ['../packages/a/index.ts'] }),
      'packages/a/package.json': JSON.stringify({ dependencies: { c: 'link:../c' } }),
      'packages/a/tsconfig.json': tsconfig({ '@b': ['../b/index.ts'] }),
      'packages/b/package.json': '{}', 'packages/c/package.json': '{}',
    });
    expect(await expandLinkedRoots(root, ['api'])).toEqual(['api', 'packages/a', 'packages/c']);
  });

  it('regression: a target in an excluded or git-ignored directory is not added', async () => {
    const root = project({
      '.gitignore': 'vendor/\n',
      'api/tsconfig.json': tsconfig({ '@v': ['../vendor/v/src/index.ts'], '@d': ['../dist/d/index.ts'], '@ok': ['../packages/ok/index.ts'] }),
      'vendor/v/package.json': '{}', 'dist/d/package.json': '{}', 'packages/ok/package.json': '{}',
    });
    const ignore = createProjectIgnore(root);
    expect(await expandLinkedRoots(root, ['api'], { ignore, excluded: new Set(['dist']) })).toEqual(['api', 'packages/ok']);
  });

  it('regression: a target with no owning package.json warns once for the service, not once per alias', async () => {
    const root = project({
      'api/tsconfig.json': tsconfig({ '@l1': ['../loose/a.ts'], '@l2': ['../loose/b.ts'], '@l3': ['../loose/deep/c.ts'], '@ok': ['../packages/ok/index.ts'] }),
      'packages/ok/package.json': '{}', 'loose/a.ts': 'a',
    });
    const warnings: string[] = [];
    expect(await expandLinkedRoots(root, ['api'], { onWarning: (message) => warnings.push(message) })).toEqual(['api', 'packages/ok']);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/api\/tsconfig\.json.*3 location\(s\) with no owning package\.json/);
  });

  it('regression: the cap cutting the list short is reported', async () => {
    const files: Record<string, string> = {};
    const paths: Record<string, string[]> = {};
    for (let i = 0; i < 5; i++) {
      paths[`@p${i}`] = [`../packages/p${i}/index.ts`];
      files[`packages/p${i}/package.json`] = '{}';
    }
    files['api/tsconfig.json'] = tsconfig(paths);
    const warnings: string[] = [];
    expect(await expandLinkedRoots(project(files), ['api'], { maxExtra: 2, onWarning: (message) => warnings.push(message) })).toEqual(['api', 'packages/p0', 'packages/p1']);
    expect(warnings.filter((message) => /cut short/.test(message))).toHaveLength(1);
  });

  it('regression: the cap is per service, so earlier services linking up to it leave the last one its own links', async () => {
    // web links 2, api 2 more (4 in all, over the cap of 2 per request it once was); docs still gets packages/docs.
    const files: Record<string, string> = {};
    for (const name of ['w0', 'w1', 'a0', 'a1', 'docs']) files[`packages/${name}/package.json`] = '{}';
    files['web/tsconfig.json'] = tsconfig({ '@w0': ['../packages/w0/index.ts'], '@w1': ['../packages/w1/index.ts'] });
    files['api/tsconfig.json'] = tsconfig({ '@a0': ['../packages/a0/index.ts'], '@a1': ['../packages/a1/index.ts'] });
    files['docs/tsconfig.json'] = tsconfig({ '@docs': ['../packages/docs/src/index.ts'] });
    const warnings: string[] = [];
    expect(await expandLinkedRoots(project(files), ['web', 'api', 'docs'], { maxExtra: 2, onWarning: (message) => warnings.push(message) }))
      .toEqual(['web', 'packages/w0', 'packages/w1', 'api', 'packages/a0', 'packages/a1', 'docs', 'packages/docs']);
  });

  it('regression: a service whose transitive links the cap stops is reported, not trimmed silently', async () => {
    // svc links p0 and p1 (the cap of 2); p0 links p2, which the cap leaves out.
    const files: Record<string, string> = {
      'svc/package.json': JSON.stringify({ dependencies: { p0: 'link:../packages/p0', p1: 'link:../packages/p1' } }),
      'packages/p0/package.json': JSON.stringify({ dependencies: { p2: 'link:../p2' } }),
      'packages/p1/package.json': '{}',
      'packages/p2/package.json': '{}',
    };
    const warnings: string[] = [];
    expect(await expandLinkedRoots(project(files), ['svc'], { maxExtra: 2, onWarning: (message) => warnings.push(message) })).toEqual(['svc', 'packages/p0', 'packages/p1']);
    expect(warnings).toEqual(['svc: its linked packages were cut short at 2 (cap 64 per service); what packages/p0 links (and any later linked package) is not read with it.']);
  });

  it('a package an earlier service linked is not added again for a later one', async () => {
    const files: Record<string, string> = { 'packages/shared/package.json': '{}' };
    files['web/tsconfig.json'] = tsconfig({ '@s': ['../packages/shared/index.ts'] });
    files['api/tsconfig.json'] = tsconfig({ '@s': ['../packages/shared/index.ts'] });
    expect(await expandLinkedRoots(project(files), ['web', 'api'])).toEqual(['web', 'packages/shared', 'api']);
  });

  it('regression: spent owner lookups are reported, and reach no further than the budget', async () => {
    const files: Record<string, string> = {};
    const paths: Record<string, string[]> = {};
    // Each target sits 4 directories below a package-less folder: with maxExtra 1 the lookup budget is 4.
    for (let i = 0; i < 3; i++) paths[`@d${i}`] = [`../deep${i}/a/b/c/x.ts`];
    files['api/tsconfig.json'] = tsconfig(paths);
    const warnings: string[] = [];
    expect(await expandLinkedRoots(project(files), ['api'], { maxExtra: 1, onWarning: (message) => warnings.push(message) })).toEqual(['api']);
    expect(warnings.some((message) => /cut short/.test(message))).toBe(true);
  });

  it('regression: ancestors already resolved are not looked at again (two aliases share one owner lookup)', async () => {
    const root = project({
      'api/tsconfig.json': tsconfig({ '@a': ['../packages/a/src/one/x.ts'], '@b': ['../packages/a/src/one/y.ts'], '@c': ['../packages/a/src/two/z.ts'] }),
      'packages/a/package.json': '{}',
    });
    const warnings: string[] = [];
    // maxExtra 1: 4 owner lookups. one/ -> src -> a (3 lookups); the second alias is cached; two/ is 1 more, then src is cached.
    expect(await expandLinkedRoots(root, ['api'], { maxExtra: 1, onWarning: (message) => warnings.push(message) })).toEqual(['api', 'packages/a']);
    expect(warnings).toEqual([]);
  });

  it('a malformed tsconfig is reported and grants nothing', async () => {
    const root = project({ 'api/tsconfig.json': '{ nope', 'packages/a/package.json': '{}' });
    const warnings: string[] = [];
    expect(await expandLinkedRoots(root, ['api'], { onWarning: (message) => warnings.push(message) })).toEqual(['api']);
    expect(warnings[0]).toMatch(/api\/tsconfig\.json is not valid JSON/);
  });

  it('a tsconfig path into the project root or above grants nothing', async () => {
    const root = project({ 'api/tsconfig.json': tsconfig({ '@r': ['../index.ts'], '@up': ['../../x/index.ts'] }), 'package.json': '{}' });
    expect(await expandLinkedRoots(root, ['api'])).toEqual(['api']);
  });
});
