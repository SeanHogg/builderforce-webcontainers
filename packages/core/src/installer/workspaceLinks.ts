/**
 * What one importer's install knows of its pnpm workspace, and the two rules that need it:
 *
 * - A `workspace:` dependency (or a lockfile `version: link:../x`) is the local project's directory, copied into
 *   `node_modules` like any `link:` (the layout the installer already uses), never fetched from the registry. A
 *   `workspace:` range other than `*`, `^` or `~` must hold for the project's own version, as pnpm requires.
 * - `patchedDependencies`: which declared patch a package gets (`patchFor`); reading the patches and applying them
 *   is packagePatches.ts and applyPatch.ts.
 */
import { join } from '../paths.js';
import type { PackagePatch } from './packagePatches.js';
import type { PnpmLock } from './pnpmLock.js';
import type { WorkspaceProject } from './pnpmWorkspace.js';
import { splitNameRange, type ParsedSpec } from './spec.js';
import { satisfies, validRange, valid } from './semver.js';

export interface WorkspaceInstallContext {
  /** The workspace root (absolute). */
  root: string;
  /** This install's importer key (`.`, `api`, `packages/x`). */
  importer: string;
  /** The workspace's projects by package name. */
  projects: ReadonlyMap<string, WorkspaceProject>;
  /** The root pnpm-lock.yaml, parsed once for every importer. */
  lock?: PnpmLock;
  /** `--frozen-lockfile`: a dependency the lock does not have fails instead of reaching the registry. */
  frozen: boolean;
  /** The workspace's `patchedDependencies`, read (packagePatches.ts): each matching registry package is patched after it is unpacked. */
  patches: Readonly<Record<string, PackagePatch>>;
}

const ANY_VERSION = new Set(['*', '^', '~']);

/**
 * The directory a workspace dependency links to. `lockedLink` is the importer block's `link:` path for it (relative to
 * `base`, the importer's directory), which wins as pnpm's own resolution; else the project of that name.
 */
export function workspaceDirOf(spec: ParsedSpec, context: WorkspaceInstallContext | undefined, lockedLink: string | undefined, base: string): string {
  if (lockedLink !== undefined) return join(base, lockedLink);
  const label = `"${spec.name}@workspace:${spec.workspace}"`;
  if (!context) throw new Error(`${label}: a workspace: dependency needs a pnpm workspace (no pnpm-workspace.yaml above ${base}).`);
  const project = context.projects.get(spec.registryName);
  if (!project) throw new Error(`${label}: no project named ${spec.registryName} in the workspace at ${context.root}.`);
  const range = spec.workspace ?? '*';
  const version = project.manifest.version ?? '0.0.0';
  if (!ANY_VERSION.has(range) && validRange(range) && valid(version) && !satisfies(version, range)) {
    throw new Error(`${label}: the workspace's ${spec.registryName} is ${version}, which is not ${range}.`);
  }
  return project.dir;
}

/**
 * The patch the workspace declares for `name@version`, most specific first, as pnpm picks it: the exact
 * `name@version`, then a `name@<range>` that holds for the version, then the bare `name`.
 */
export function patchFor<T>(patched: Readonly<Record<string, T>>, name: string, version: string): T | undefined {
  const exact = patched[`${name}@${version}`];
  if (exact !== undefined) return exact;
  for (const [key, patch] of Object.entries(patched)) {
    const split = splitNameRange(key);
    if (split.name === name && split.range && validRange(split.range) && satisfies(version, split.range)) return patch;
  }
  return patched[name];
}

