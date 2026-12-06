import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, aliasTargets, pathAliasesFrom, resolveAlias } from '../src/index.js';

describe('pathAliasesFrom / aliasTargets', () => {
  it('regression: a trailing `*` target keeps its directory (the old reading dropped the slash and probed `srcdocuments`)', () => {
    const aliases = pathAliasesFrom({ '@pkg/tools/*': ['../packages/tools/src/*'] }, '/api');
    expect(aliasTargets(aliases[0]!, '@pkg/tools/documents')).toEqual(['/packages/tools/src/documents']);
  });

  it('regression: a `*` in the middle of a target is filled in (`dist/*/index.js`)', () => {
    const aliases = pathAliasesFrom({ '@mem/*': ['./node_modules/@mem/dist/*/index.js'] }, '/api');
    expect(aliasTargets(aliases[0]!, '@mem/handoff')).toEqual(['/api/node_modules/@mem/dist/handoff/index.js']);
  });

  it('matches a suffix after the `*`, and an exact pattern only exactly', () => {
    const aliases = pathAliasesFrom({ '@a/*.css': ['./styles/*.css'], '@exact': ['./one.ts'] }, '/');
    const [css, exact] = [aliases.find((a) => a.wildcard)!, aliases.find((a) => !a.wildcard)!];
    expect(aliasTargets(css, '@a/theme.css')).toEqual(['/styles/theme.css']);
    expect(aliasTargets(css, '@a/theme.js')).toEqual([]);
    expect(aliasTargets(exact, '@exact')).toEqual(['/one.ts']);
    expect(aliasTargets(exact, '@exact/more')).toEqual([]);
  });

  it('orders the longest prefix first and keeps every target in order', () => {
    const aliases = pathAliasesFrom({ '@/*': ['./a/*'], '@/components/*': ['./b/*', './c/*'] }, '/');
    expect(aliases.map((a) => a.prefix)).toEqual(['@/components/', '@/']);
    expect(aliasTargets(aliases[0]!, '@/components/X')).toEqual(['/b/X', '/c/X']);
  });

  it('resolveAlias probes through the same targets', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/packages/tools/src/documents.ts', 'export {}');
    expect(resolveAlias(fs, pathAliasesFrom({ '@pkg/tools/*': ['../packages/tools/src/*'] }, '/api'), '@pkg/tools/documents')).toBe('/packages/tools/src/documents.ts');
  });
});
