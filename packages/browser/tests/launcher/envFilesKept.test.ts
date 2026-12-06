/** Env files git ignores are still carried by the launcher (`shared/secretFiles.ts`), in any case and with a suffix. */
import { realpathSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { expandLinkedRoots } from '../../src/launcher/server/linkedRoots.js';
import { MAX_LINKED_PACKAGES } from '../../src/shared/localLinks.js';
import { readProjectTree } from '../../src/launcher/server/projectFiles.js';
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

describe('env files under .gitignore', () => {
  it('regression: .dev.vars.staging and .ENV.LOCAL are kept like .env and .dev.vars', async () => {
    const root = project({
      '.gitignore': '.env*\n.ENV*\n.dev.vars*\nignored.txt\n',
      '.env': 'a', '.ENV.LOCAL': 'b', '.dev.vars': 'c', '.dev.vars.staging': 'd', 'ignored.txt': 'x', 'app.ts': 'e',
    });
    const tree = await readProjectTree(root);
    expect(Object.keys(tree.files).sort()).toEqual(['.ENV.LOCAL', '.dev.vars', '.dev.vars.staging', '.env', '.gitignore', 'app.ts']);
  });
});

describe('expandLinkedRoots at the cap', () => {
  it('regression: stops probing directories once the cap is full', async () => {
    const files: Record<string, string> = {};
    const deps: Record<string, string> = {};
    for (let i = 0; i < 8; i++) {
      deps[`p${i}`] = `link:../packages/p${i}`;
      files[`packages/p${i}/package.json`] = '{}';
    }
    files['svc/package.json'] = JSON.stringify({ dependencies: deps });
    const expanded = await expandLinkedRoots(project(files), ['svc'], { maxExtra: 3 });
    expect(expanded).toEqual(['svc', 'packages/p0', 'packages/p1', 'packages/p2']);
    expect(MAX_LINKED_PACKAGES).toBe(64);
  });
});

describe('expandLinkedRoots probe budget', () => {
  const manifestOf = (specs: string[]) => JSON.stringify({ dependencies: Object.fromEntries(specs.map((spec, i) => [`d${i}`, spec])) });

  it('regression: candidates that do not exist use the probe budget (4 x the cap), so a later real one is never probed', async () => {
    const root = project({
      'svc/package.json': manifestOf(['link:../m0', 'link:../m1', 'link:../m2', 'link:../m3', 'link:../real']),
      'real/package.json': '{}',
    });
    expect(await expandLinkedRoots(root, ['svc'], { maxExtra: 1 })).toEqual(['svc']);
  });

  it('regression: a repeated candidate is probed once, so it does not spend the budget twice', async () => {
    const root = project({
      'svc/package.json': manifestOf(['link:../m0', 'link:../m0', 'link:../m1', 'link:../m2', 'link:../real']),
      'real/package.json': '{}',
    });
    expect(await expandLinkedRoots(root, ['svc'], { maxExtra: 1 })).toEqual(['svc', 'real']);
  });
});
