/** pnpm-workspace.yaml and the projects its `packages` globs find, as pnpm finds them. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { findWorkspaceRoot, importerOf, parsePnpmWorkspace, workspaceGlobMatches, workspaceProjects } from '../../src/installer/pnpmWorkspace.js';

const tree = (files: Record<string, string>) => {
  const fs = new VirtualFileSystem();
  fs.writeTree(files);
  return fs;
};
const pkg = (name: string) => JSON.stringify({ name });

describe('parsePnpmWorkspace', () => {
  it('reads packages, patchedDependencies and onlyBuiltDependencies', () => {
    const config = parsePnpmWorkspace(`packages:\n  - api\n  - 'packages/*'\n  - '!**/node_modules/**'\npatchedDependencies:\n  'a@1.0.0': patches/a.patch\nonlyBuiltDependencies:\n  - esbuild\n`);
    expect(config).toEqual({ packages: ['api', 'packages/*', '!**/node_modules/**'], patchedDependencies: { 'a@1.0.0': 'patches/a.patch' }, onlyBuiltDependencies: ['esbuild'] });
  });

  it('reads an empty file as no packages, and leaves onlyBuiltDependencies unset when it is not given', () => {
    expect(parsePnpmWorkspace('')).toEqual({ packages: [], patchedDependencies: {}, onlyBuiltDependencies: undefined });
  });

  it('names the file when it is not YAML or not a mapping', () => {
    expect(() => parsePnpmWorkspace('packages: [', '/w/pnpm-workspace.yaml')).toThrow(/\/w\/pnpm-workspace\.yaml is not valid YAML/);
    expect(() => parsePnpmWorkspace('- a\n- b\n')).toThrow(/must be a YAML mapping/);
  });
});

describe('workspaceGlobMatches', () => {
  it('matches a directory as pnpm does, against <dir>/package.json', () => {
    expect(workspaceGlobMatches('api', 'api')).toBe(true);
    expect(workspaceGlobMatches('api', './api/')).toBe(true);
    expect(workspaceGlobMatches('api/sub', 'api')).toBe(false);
    expect(workspaceGlobMatches('packages/a', 'packages/*')).toBe(true);
    expect(workspaceGlobMatches('packages/a/b', 'packages/*')).toBe(false);
    expect(workspaceGlobMatches('packages', 'packages/*')).toBe(false);
  });

  it('takes the directory itself and everything below for a trailing **', () => {
    expect(workspaceGlobMatches('vendor', 'vendor/**')).toBe(true);
    expect(workspaceGlobMatches('vendor/a/b', 'vendor/**')).toBe(true);
    expect(workspaceGlobMatches('x/node_modules/y', '**/node_modules/**')).toBe(true);
    expect(workspaceGlobMatches('node_modules', '**/node_modules/**')).toBe(true);
    expect(workspaceGlobMatches('nodemodules', '**/node_modules/**')).toBe(false);
  });

  it('matches the root only with an empty or `.` pattern', () => {
    expect(workspaceGlobMatches('', '.')).toBe(true);
    expect(workspaceGlobMatches('', 'api')).toBe(false);
  });
});

describe('workspaceProjects', () => {
  it('finds the root and every matching directory with a package.json, minus the ! exclusions', () => {
    const fs = tree({
      'package.json': pkg('root'),
      'api/package.json': pkg('api'),
      'packages/a/package.json': pkg('a'),
      'packages/b/package.json': pkg('b'),
      'packages/skip/package.json': pkg('skip'),
      'packages/plain/readme.md': 'no manifest',
      'agent/package.json': pkg('agent'),
      'agent/ext/one/package.json': pkg('one'),
      'agent/vendor/lib/package.json': pkg('vendored'),
      'agent/ext/one/node_modules/dep/package.json': pkg('dep'),
      'other/package.json': pkg('other'),
    });
    const projects = workspaceProjects(fs, '/', ['api', 'packages/*', '!packages/skip', 'agent/**', '!agent/vendor/**', '!**/node_modules/**']);
    expect(projects.map((p) => [p.importer, p.manifest.name])).toEqual([
      ['.', 'root'],
      ['agent', 'agent'],
      ['agent/ext/one', 'one'],
      ['api', 'api'],
      ['packages/a', 'a'],
      ['packages/b', 'b'],
    ]);
    expect(projects[1]!.dir).toBe('/agent');
  });

  it('works under a nested root and skips a root with no package.json', () => {
    const fs = tree({ 'ws/api/package.json': pkg('api') });
    expect(workspaceProjects(fs, '/ws', ['api']).map((p) => [p.importer, p.dir])).toEqual([['api', '/ws/api']]);
  });

  it('names a project package.json that is not JSON', () => {
    const fs = tree({ 'package.json': pkg('root'), 'api/package.json': '{ nope' });
    expect(() => workspaceProjects(fs, '/', ['api'])).toThrow(/\/api\/package\.json is not valid JSON/);
  });
});

describe('findWorkspaceRoot and importerOf', () => {
  it('finds the nearest pnpm-workspace.yaml at or above a directory', () => {
    const fs = tree({ 'ws/pnpm-workspace.yaml': 'packages: []', 'ws/api/src/x.ts': '' });
    expect(findWorkspaceRoot(fs, '/ws/api/src')).toBe('/ws');
    expect(findWorkspaceRoot(fs, '/ws')).toBe('/ws');
    expect(findWorkspaceRoot(fs, '/elsewhere')).toBeUndefined();
  });

  it('gives the lock importer key of a directory', () => {
    expect(importerOf('/ws', '/ws')).toBe('.');
    expect(importerOf('/ws', '/ws/packages/a')).toBe('packages/a');
    expect(importerOf('/', '/api')).toBe('api');
    expect(importerOf('/ws', '/other')).toBeUndefined();
  });
});
