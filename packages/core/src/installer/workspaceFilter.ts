/**
 * pnpm's `--filter` selectors over a workspace's projects (pnpmWorkspace.ts), as pnpm reads them:
 *
 * - `{./path}` (or a bare `./path`): the project in that directory; `{./path/**}`: the projects under it, the
 *   directory itself included. Relative to the directory the command ran in.
 * - a package name, with an optional glob (`@scope/*`); a bare name with no exact match takes the one scoped
 *   project of that name (`web` → `@acme/web`).
 * - a trailing `...`: the selected projects plus their workspace dependencies, transitively (`^...`: the dependencies only).
 * - a leading `...`: the selected projects plus the projects that depend on them, transitively (`...^`: the dependents only).
 * - a leading `!`: exclude what the rest selects.
 *
 * No selector, or only exclusions, starts from every project. A workspace dependency is one declared with the
 * `workspace:` protocol, or a `link:`/`file:` path to another project's directory. The result is in dependency
 * order: a project comes after the workspace projects it depends on.
 */
import { join, normalizePath } from '../paths.js';
import { globToRegExp } from '../glob.js';
import { parseDependency } from './spec.js';
import { IMPORTER_FIELDS } from './pnpmLock.js';
import { importerOf, workspaceGlobMatches, type WorkspaceProject } from './pnpmWorkspace.js';

export interface ProjectSelector {
  /** `!`: what this selects is removed. */
  exclude: boolean;
  /** Leading `...`: add the dependents. */
  dependents: boolean;
  /** Trailing `...`: add the dependencies. */
  dependencies: boolean;
  /** `^` beside a `...`: the matched projects themselves are not selected, only their dependencies / dependents. */
  excludeSelf: boolean;
  /** A directory selector, relative to where the command ran (`./api`, `packages/**`). */
  path?: string;
  /** A package name selector (a glob). */
  name?: string;
}

/** Read one `--filter` value. An empty selector, or a git-ref one (`[origin/main]`), is an error naming it. */
export function parseSelector(raw: string): ProjectSelector {
  let rest = raw.trim();
  const selector: ProjectSelector = { exclude: false, dependents: false, dependencies: false, excludeSelf: false };
  if (rest.startsWith('!')) {
    selector.exclude = true;
    rest = rest.slice(1);
  }
  if (rest.startsWith('...')) {
    selector.dependents = true;
    rest = rest.slice(3);
    if (rest.startsWith('^')) {
      selector.excludeSelf = true;
      rest = rest.slice(1);
    }
  }
  if (rest.endsWith('...')) {
    selector.dependencies = true;
    rest = rest.slice(0, -3);
    if (rest.endsWith('^')) {
      selector.excludeSelf = true;
      rest = rest.slice(0, -1);
    }
  }
  if (rest.includes('[')) throw new Error(`--filter "${raw}": git-ref selectors are not supported.`);
  const braced = /^\{(.*)\}$/.exec(rest);
  if (braced) selector.path = braced[1]!.trim();
  else if (rest.startsWith('.') || rest.startsWith('/')) selector.path = rest;
  else if (rest) selector.name = rest;
  if (!selector.path && !selector.name) throw new Error(`--filter "${raw}" selects nothing: give a {./path} or a package name.`);
  return selector;
}

/** The workspace projects `project` depends on (its `workspace:` and in-workspace `link:`/`file:` dependencies). */
export function workspaceDependencies(project: WorkspaceProject, projects: readonly WorkspaceProject[]): WorkspaceProject[] {
  return workspaceDependencyIndex(projects).dependenciesOf(project);
}

/** Build the two lookup tables once when resolving many projects of one workspace. */
export function workspaceDependencyIndex(projects: readonly WorkspaceProject[]) {
  const byName = new Map(projects.filter((p) => typeof p.manifest.name === 'string').map((p) => [p.manifest.name!, p]));
  const byDir = new Map(projects.map((p) => [p.dir, p]));
  return { byDir, dependenciesOf: (project: WorkspaceProject) => dependenciesOf(project, byName, byDir) };
}

function dependenciesOf(project: WorkspaceProject, byName: ReadonlyMap<string, WorkspaceProject>, byDir: ReadonlyMap<string, WorkspaceProject>): WorkspaceProject[] {
  const found = new Set<WorkspaceProject>();
  for (const field of IMPORTER_FIELDS) {
    for (const [name, range] of Object.entries(project.manifest[field] ?? {})) {
      if (typeof range !== 'string') continue;
      let target: WorkspaceProject | undefined;
      try {
        const spec = parseDependency(name, range);
        if (spec.workspace !== undefined) target = byName.get(spec.registryName);
        else if (spec.local !== undefined) target = byDir.get(normalizePath(join(project.dir, spec.local)));
      } catch {
        continue; // not a workspace dependency (a git or URL spec): the installer reports it
      }
      if (target && target !== project) found.add(target);
    }
  }
  return [...found];
}

/** The projects the path or name of `selector` matches (before `...` and `^`). */
function matched(selector: ProjectSelector, projects: readonly WorkspaceProject[], root: string, from: string): WorkspaceProject[] {
  if (selector.path !== undefined) {
    // A glob stays as written through the path arithmetic (`*` is an ordinary character to it).
    const at = selector.path.startsWith('/') ? normalizePath(selector.path) : join(from, selector.path);
    const rel = importerOf(root, at);
    if (rel === undefined) return []; // outside the workspace
    const pattern = rel === '.' ? '' : rel;
    return projects.filter((p) => workspaceGlobMatches(p.importer === '.' ? '' : p.importer, pattern));
  }
  const name = selector.name!;
  const re = globToRegExp(name);
  const exact = projects.filter((p) => typeof p.manifest.name === 'string' && re.test(p.manifest.name));
  if (exact.length || /[*?/]/.test(name)) return exact;
  const scoped = projects.filter((p) => typeof p.manifest.name === 'string' && p.manifest.name.endsWith(`/${name}`));
  return scoped.length === 1 ? scoped : [];
}

/** Every project reachable from `start` along `next`, `start` excluded unless reached again. */
function reach(start: Iterable<WorkspaceProject>, next: (p: WorkspaceProject) => readonly WorkspaceProject[]): Set<WorkspaceProject> {
  const seen = new Set<WorkspaceProject>();
  const stack = [...start].flatMap(next);
  while (stack.length) {
    const p = stack.pop()!;
    if (seen.has(p)) continue;
    seen.add(p);
    stack.push(...next(p));
  }
  return seen;
}

/** Dependencies first, in discovery order otherwise; a cycle is broken where it is met. */
function dependencyOrder(selected: ReadonlySet<WorkspaceProject>, projects: readonly WorkspaceProject[], dependsOn: (p: WorkspaceProject) => readonly WorkspaceProject[]): WorkspaceProject[] {
  const out: WorkspaceProject[] = [];
  const state = new Map<WorkspaceProject, 'visiting' | 'done'>();
  const visit = (p: WorkspaceProject) => {
    if (state.has(p)) return;
    state.set(p, 'visiting');
    for (const dep of dependsOn(p)) if (selected.has(dep)) visit(dep);
    state.set(p, 'done');
    out.push(p);
  };
  for (const p of projects) if (selected.has(p)) visit(p);
  return out;
}

export interface Selection {
  /** The selected projects, dependencies first. */
  projects: WorkspaceProject[];
  /** The `--filter` values that matched no project (pnpm carries on; the caller reports them). */
  unmatched: string[];
}

/**
 * The projects the `--filter` values select. `root` is the workspace root, `from` the directory the command ran in
 * (path selectors are relative to it; default the root).
 */
export function selectProjects(projects: readonly WorkspaceProject[], filters: readonly string[], root: string, from: string = root): Selection {
  const index = workspaceDependencyIndex(projects);
  const deps = new Map(projects.map((p) => [p, index.dependenciesOf(p)]));
  const dependsOn = (p: WorkspaceProject) => deps.get(p) ?? [];
  const dependents = new Map<WorkspaceProject, WorkspaceProject[]>(projects.map((p) => [p, []]));
  for (const p of projects) for (const dep of dependsOn(p)) dependents.get(dep)!.push(p);

  const selectors = filters.map((raw) => ({ raw, selector: parseSelector(raw) }));
  const unmatched: string[] = [];
  const expand = (selector: ProjectSelector, raw: string): Set<WorkspaceProject> => {
    const hit = matched(selector, projects, root, from);
    if (hit.length === 0) unmatched.push(raw);
    const out = new Set<WorkspaceProject>(selector.excludeSelf ? [] : hit);
    if (selector.dependencies) for (const p of reach(hit, dependsOn)) out.add(p);
    if (selector.dependents) for (const p of reach(hit, (p) => dependents.get(p) ?? [])) out.add(p);
    return out;
  };
  const includes = selectors.filter((s) => !s.selector.exclude);
  const selected = new Set<WorkspaceProject>(includes.length ? [] : projects);
  for (const { raw, selector } of includes) for (const p of expand(selector, raw)) selected.add(p);
  for (const { raw, selector } of selectors.filter((s) => s.selector.exclude)) for (const p of expand(selector, raw)) selected.delete(p);
  return { projects: dependencyOrder(selected, projects, dependsOn), unmatched };
}
