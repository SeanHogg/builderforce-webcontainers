/**
 * The policy for the local packages an application's view may read (`linkedPackages.ts` finds them,
 * `fsScope.ts` applies this): which linked directories are accepted, and what is hidden even inside an
 * accepted one. Pure, over absolute normalised paths.
 *
 * "Foreign" here is EVERY known service directory but the view's own, whatever application it belongs to:
 * the services of one application are as separate as two applications (a frontend must not read the
 * api's keys by linking `../api`).
 */
import { basename, isInsideDir } from '@seanhogg/builderforce-webcontainers-core';
import { isEnvFile } from '../shared/secretFiles.js';

/** `.npmrc` (registry tokens), in any letter case: the ONE definition of that name. */
export const isNpmrcName = (name: string): boolean => /^\.npmrc$/i.test(name);

/** A file hidden by its name beneath a linked directory (and the workspace's own `.npmrc`): env files and `.npmrc`. */
export const isSecretBasename = (name: string): boolean => isEnvFile(name) || isNpmrcName(name);

export interface LinkedPolicy {
  /** The project directory (`/`: nothing is accepted, there is no project to confine a link to). */
  workspace: string;
  /** The service directory of the view. */
  root: string;
  /** Every known service directory except `root` (declared by a spec or spawned). */
  foreignRoots: readonly string[];
}

/**
 * Whether the view may read `dir` as a linked package: not the workspace (or outside it), not the service directory or
 * one that holds it, and not a directory that is, holds or lies inside any other service's directory.
 */
export function acceptsLinked(policy: LinkedPolicy, dir: string): boolean {
  const { workspace, root, foreignRoots } = policy;
  if (workspace === '/') return false;
  if (dir === workspace || !isInsideDir(dir, workspace) || isInsideDir(root, dir)) return false;
  // A linked directory named like a secret (`.env.d`, or below one) is refused outright.
  if (dir.slice(workspace.length).split('/').some((segment) => segment !== '' && isSecretBasename(segment))) return false;
  // `foreignRoots` already leaves out the view's own application's workspace-rooted service; another application's stays, and refuses every link.
  return !foreignRoots.some((other) => isInsideDir(other, dir) || isInsideDir(dir, other));
}

/** `linked` reduced to the directories {@link acceptsLinked} admits, each once. */
export function acceptLinked(policy: LinkedPolicy, linked: readonly string[]): string[] {
  return [...new Set(linked)].filter((dir) => acceptsLinked(policy, dir));
}

/**
 * Whether `path` is hidden because it is reached through a linked directory: inside one (and not inside the
 * service directory itself), and either named like a secret at ANY level below the linked directory
 * (`/pkg/.env/x` too) or inside another service's directory.
 */
export function hiddenThroughLink(path: string, root: string, linked: readonly string[], foreignRoots: readonly string[]): boolean {
  if (isInsideDir(path, root)) return false;
  const dir = linked.find((candidate) => isInsideDir(path, candidate));
  if (dir === undefined) return false;
  // The linked directory's own name counts too (`.env.d`), then every level below it.
  if (isSecretBasename(basename(dir)) || path.slice(dir.length).split('/').some((segment) => segment !== '' && isSecretBasename(segment))) return true;
  return foreignRoots.some((other) => isInsideDir(path, other));
}
