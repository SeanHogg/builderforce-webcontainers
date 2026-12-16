/** pnpm's --filter selectors: paths, names, `...` both ways, `^` and `!`, and the dependency order of the result. */
import { describe, expect, it } from 'vitest';
import { parseSelector, selectProjects, workspaceDependencies } from '../../src/installer/workspaceFilter.js';
import type { WorkspaceProject } from '../../src/installer/pnpmWorkspace.js';

const project = (importer: string, name: string | undefined, dependencies: Record<string, string> = {}, devDependencies: Record<string, string> = {}): WorkspaceProject => ({
  dir: importer === '.' ? '/' : `/${importer}`,
  importer,
  manifest: { ...(name ? { name } : {}), version: '1.0.0', dependencies, devDependencies },
});

// root ← nothing; web → ui → core; api → core (dev); docs → (link:) core; cli stands alone.
const ROOT = project('.', 'mono');
const CORE = project('packages/core', '@acme/core');
const UI = project('packages/ui', '@acme/ui', { '@acme/core': 'workspace:^' });
const WEB = project('frontend', '@acme/web', { '@acme/ui': 'workspace:*', react: '^18' });
const API = project('api', '@acme/api', {}, { '@acme/core': 'workspace:*' });
const DOCS = project('docs', 'docs', { core: 'link:../packages/core' });
const CLI = project('tools/cli', '@other/cli');
const ALL = [ROOT, API, DOCS, WEB, CLI, CORE, UI];

const select = (filters: string[], from = '/') => {
  const { projects, unmatched } = selectProjects(ALL, filters, '/', from);
  return { importers: projects.map((p) => p.importer), unmatched };
};

describe('parseSelector', () => {
  it('reads paths, names, ... on either side, ^ and !', () => {
    expect(parseSelector('{./frontend}...')).toMatchObject({ path: './frontend', dependencies: true, dependents: false, exclude: false });
    expect(parseSelector('...@acme/core')).toMatchObject({ name: '@acme/core', dependents: true });
    expect(parseSelector('@acme/web^...')).toMatchObject({ name: '@acme/web', dependencies: true, excludeSelf: true });
    expect(parseSelector('...^{packages/core}')).toMatchObject({ path: 'packages/core', dependents: true, excludeSelf: true });
    expect(parseSelector('!./docs')).toMatchObject({ path: './docs', exclude: true });
  });

  it('refuses an empty selector and a git-ref one, naming it', () => {
    expect(() => parseSelector('...')).toThrow(/--filter "\.\.\." selects nothing/);
    expect(() => parseSelector('[origin/main]')).toThrow(/--filter "\[origin\/main\]": git-ref selectors are not supported/);
  });
});

describe('workspaceDependencies', () => {
  it('follows workspace: specs (every field) and link:/file: paths to another project, never registry ranges', () => {
    expect(workspaceDependencies(WEB, ALL)).toEqual([UI]);
    expect(workspaceDependencies(API, ALL)).toEqual([CORE]);
    expect(workspaceDependencies(DOCS, ALL)).toEqual([CORE]);
    expect(workspaceDependencies(CLI, ALL)).toEqual([]);
  });
});

describe('selectProjects', () => {
  it('selects every project, dependencies first, when there is no filter', () => {
    expect(select([]).importers).toEqual(['.', 'packages/core', 'api', 'docs', 'packages/ui', 'frontend', 'tools/cli']);
  });

  it('{./path} is that directory only; a trailing ... adds its workspace dependencies transitively', () => {
    expect(select(['{./frontend}']).importers).toEqual(['frontend']);
    expect(select(['{./frontend}...']).importers).toEqual(['packages/core', 'packages/ui', 'frontend']);
    expect(select(['{./frontend}...', '{./api}...']).importers).toEqual(['packages/core', 'api', 'packages/ui', 'frontend']);
  });

  it('{./path/**} takes the projects under it, the directory itself included', () => {
    const nested = [...ALL, project('packages', 'packages-root')];
    expect(selectProjects(nested, ['{./packages/**}'], '/').projects.map((p) => p.importer)).toEqual(['packages/core', 'packages/ui', 'packages']);
    expect(select(['{packages/*}']).importers).toEqual(['packages/core', 'packages/ui']);
  });

  it('regression: {./path} stays exact, as pnpm 10 does: a project nested below it needs {./path/**}', () => {
    const nested = [...ALL, project('packages', 'packages-root')];
    expect(selectProjects(nested, ['{./packages}'], '/').projects.map((p) => p.importer)).toEqual(['packages']);
  });

  it('resolves a path selector against the directory the command ran in', () => {
    expect(select(['{./ui}'], '/packages').importers).toEqual(['packages/ui']);
    expect(select(['{../api}'], '/packages').importers).toEqual(['api']);
  });

  it('matches names exactly, by glob, and a bare name to its one scoped project', () => {
    expect(select(['@acme/api']).importers).toEqual(['api']);
    expect(select(['@acme/*']).importers).toEqual(['packages/core', 'api', 'packages/ui', 'frontend']);
    expect(select(['cli']).importers).toEqual(['tools/cli']);
  });

  it('a leading ... adds the dependents; ^ leaves the matched project out', () => {
    expect(select(['...@acme/core']).importers).toEqual(['packages/core', 'api', 'docs', 'packages/ui', 'frontend']);
    expect(select(['...^@acme/core']).importers).toEqual(['api', 'docs', 'packages/ui', 'frontend']);
    expect(select(['@acme/web^...']).importers).toEqual(['packages/core', 'packages/ui']);
  });

  it('! removes what it selects; only exclusions start from every project', () => {
    expect(select(['!{./docs}', '!@other/*']).importers).toEqual(['.', 'packages/core', 'api', 'packages/ui', 'frontend']);
    expect(select(['{./frontend}...', '!@acme/core']).importers).toEqual(['packages/ui', 'frontend']);
  });

  it('reports a selector that matched nothing (pnpm carries on)', () => {
    expect(select(['{./nope}', '@acme/web'])).toEqual({ importers: ['frontend'], unmatched: ['{./nope}'] });
  });

  it('matches nothing with a path outside the workspace root', () => {
    const nested = ALL.map((p) => ({ ...p, dir: p.importer === '.' ? '/ws' : `/ws/${p.importer}` }));
    expect(selectProjects(nested, ['{/elsewhere}'], '/ws').unmatched).toEqual(['{/elsewhere}']);
    expect(selectProjects(nested, ['{./api}'], '/ws').projects.map((p) => p.dir)).toEqual(['/ws/api']);
  });
});
