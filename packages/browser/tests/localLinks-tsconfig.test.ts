/** `tsconfigLinkTargets` and its helpers: the one reading of tsconfig `paths` aliases into sibling folders. */
import { describe, expect, it } from 'vitest';
import { jsonc } from '../src/shared/jsonc.js';
import { ownerCandidates, pickTsconfig, readCappedJsonc, serviceTsconfigTargets, tsconfigLinkTargets, tsconfigParent, MAX_MANIFEST_BYTES } from '../src/shared/localLinks.js';

const config = (paths: Record<string, unknown>, baseUrl?: string) => ({ compilerOptions: { ...(baseUrl === undefined ? {} : { baseUrl }), paths } });

describe('tsconfigLinkTargets', () => {
  it('resolves exact and wildcard targets against the tsconfig directory, in order, each once', () => {
    const tsconfig = config({
      '@a/x': ['../packages/a/src/index.ts'],
      '@b/*': ['../packages/b/src/*'],
      '@a/y': ['../packages/a/src/index.ts', '../packages/c/lib/y.ts'],
    });
    expect(tsconfigLinkTargets(tsconfig, 'api')).toEqual(['packages/a/src/index.ts', 'packages/b/src', 'packages/c/lib/y.ts']);
    expect(tsconfigLinkTargets(tsconfig, '/home/project/api')).toEqual(['/home/project/packages/a/src/index.ts', '/home/project/packages/b/src', '/home/project/packages/c/lib/y.ts']);
  });

  it('resolves against baseUrl relative to the tsconfig directory', () => {
    expect(tsconfigLinkTargets(config({ '@a/*': ['a/src/*'] }, '../packages'), 'api')).toEqual(['packages/a/src']);
    expect(tsconfigLinkTargets(config({ '@a': ['packages/a/index.ts'] }, '..'), 'api')).toEqual(['packages/a/index.ts']);
  });

  it('ignores a target inside the service directory (its own sources), and .d.ts targets', () => {
    const tsconfig = config({ '@/*': ['./src/*'], own: ['./node_modules/x/index.js'], types: ['../packages/a/types.d.ts'], dts: ['../packages/a/x.d.mts'], ok: ['../packages/ok/index.ts'] });
    expect(tsconfigLinkTargets(tsconfig, 'api')).toEqual(['packages/ok/index.ts']);
  });

  it('drops a target that climbs above a relative root, absolute targets and an absolute baseUrl', () => {
    expect(tsconfigLinkTargets(config({ up: ['../../outside/x.ts'], abs: ['/etc/x.ts'], win: ['C:\\x.ts'], ok: ['../ok/x.ts'] }), 'api')).toEqual(['ok/x.ts']);
    expect(tsconfigLinkTargets(config({ a: ['../a/x.ts'] }, '/abs'), 'api')).toEqual([]);
    expect(tsconfigLinkTargets(config({ a: ['x.ts'] }, '../../..'), 'api')).toEqual([]);
  });

  it('measures "inside the service" against a separate service directory when given (an extended parent)', () => {
    expect(tsconfigLinkTargets(config({ a: ['../src/x.ts', '../../packages/a/x.ts'] }), 'api/config', 'api')).toEqual(['packages/a/x.ts']);
  });

  it('reads JSONC with comments and trailing commas', () => {
    const text = `{
      // aliases
      "compilerOptions": {
        /* block */ "paths": { "@a/*": ["../packages/a/src/*",], "url": ["../packages/u/x.ts"] }, // trailing
      },
    }`;
    expect(tsconfigLinkTargets(jsonc(text), 'api')).toEqual(['packages/a/src', 'packages/u/x.ts']);
  });

  it('returns nothing for garbage', () => {
    for (const bad of [null, undefined, 'x', 3, [], {}, { compilerOptions: null }, { compilerOptions: { paths: 'x' } }, { compilerOptions: { paths: { a: 'x', b: [3, null, ''] } } }]) expect(tsconfigLinkTargets(bad, 'api')).toEqual([]);
  });
});

describe('tsconfigParent and serviceTsconfigTargets', () => {
  it('names a relative extends inside the service directory, only when the child has no paths', () => {
    expect(tsconfigParent({ extends: './base' }, 'api')).toBe('api/base.json');
    expect(tsconfigParent({ extends: './base.json' }, '/p/api')).toBe('/p/api/base.json');
    expect(tsconfigParent({ extends: './base', compilerOptions: { paths: { a: ['../a/x.ts'] } } }, 'api')).toBeNull();
    expect(tsconfigParent({ extends: './base', compilerOptions: { paths: {} } }, 'api')).toBe('api/base.json');
  });

  it('refuses an extends outside the service directory, a package name, and non-strings', () => {
    for (const extendsValue of ['../base.json', '@tsconfig/node20/tsconfig.json', 'base', 3, null]) expect(tsconfigParent({ extends: extendsValue }, 'api')).toBeNull();
    expect(tsconfigParent('x', 'api')).toBeNull();
  });

  it('takes the parent\'s paths, relative to the parent\'s directory, when given', () => {
    const parent = { file: 'api/cfg/base.json', config: config({ a: ['../../packages/a/x.ts'] }) };
    expect(serviceTsconfigTargets({ extends: './cfg/base.json' }, 'api', parent)).toEqual(['packages/a/x.ts']);
    expect(serviceTsconfigTargets(config({ a: ['../packages/a/x.ts'] }), 'api')).toEqual(['packages/a/x.ts']);
  });
});

describe('ownerCandidates', () => {
  it('walks from a file\'s directory up to, not including, the project root', () => {
    expect(ownerCandidates('packages/code/src/walk/index.ts', '', 'api')).toEqual(['packages/code/src/walk', 'packages/code/src', 'packages/code', 'packages']);
  });

  it('starts at the target itself when it is not a file name (a wildcard directory)', () => {
    expect(ownerCandidates('packages/b/src', '', 'api')).toEqual(['packages/b/src', 'packages/b', 'packages']);
  });

  it('stops before the workspace for an absolute path, and before a directory holding the service', () => {
    expect(ownerCandidates('/w/packages/a/x.ts', '/w', '/w/api')).toEqual(['/w/packages/a', '/w/packages']);
    expect(ownerCandidates('/outside/a/x.ts', '/w', '/w/api')).toEqual([]);
    expect(ownerCandidates('apps/shared/x.ts', '', 'apps/web')).toEqual(['apps/shared']);
  });
});

describe('pickTsconfig and readCappedJsonc', () => {
  it('picks tsconfig.json, else jsconfig.json, in the service directory', () => {
    const has = (...files: string[]) => (path: string) => files.includes(path);
    expect(pickTsconfig('/p/api', has('/p/api/tsconfig.json', '/p/api/jsconfig.json'))).toBe('/p/api/tsconfig.json');
    expect(pickTsconfig('/p/api', has('/p/api/jsconfig.json'))).toBe('/p/api/jsconfig.json');
    expect(pickTsconfig('api', has('api/tsconfig.json'))).toBe('api/tsconfig.json');
    expect(pickTsconfig('/p/api', has())).toBeUndefined();
  });

  it('reads JSONC under the manifest size cap, or says why not', () => {
    expect(readCappedJsonc('{ /* c */ "a": 1, }')).toEqual({ config: { a: 1 } });
    expect(readCappedJsonc(undefined)).toEqual({ problem: 'absent' });
    expect(readCappedJsonc('{ nope')).toMatchObject({ problem: 'invalid' });
    expect(readCappedJsonc('{}', MAX_MANIFEST_BYTES + 1)).toEqual({ problem: 'too-large' });
  });
});
