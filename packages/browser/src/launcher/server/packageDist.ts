/**
 * The one exception to the `dist` exclusion: a real package's own build output. `dist` is excluded by default
 * ({@link EXCLUDED_DIRECTORIES}), but a package whose `package.json` `main`, `module` or `exports` names a file under
 * `dist/` is consumed through it (a linked `../packages/x`), so that one directory is read, runtime chunks included.
 *
 * The rule, for the tree walk and the change reader alike: the path has exactly ONE `dist` segment, below the project
 * root, whose parent directory holds a `package.json` declaring an entry under `dist/`. Every other `dist` stays out,
 * and so does one the integrator named in `ignoredDirs`, any caller-supplied set holding `dist` (only the default
 * sets count, see {@link isDefaultExcludedSet}), or `.gitignore` ignores.
 */
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { containedFile, readContained } from '../../shared/containedFile.js';
import { MAX_MANIFEST_BYTES, readCappedManifest } from '../../shared/localLinks.js';
import type { ProjectIgnore } from './projectIgnore.js';
import { EXCLUDED, isDefaultExcludedSet, isExcludedPath, isUnlinkedDirectory } from './projectPaths.js';

const DIST = 'dist';

/** Whether `dist` is excluded by default only (a default set), so a package's own may still be read. */
export const isDefaultDist = (excluded: ReadonlySet<string>): boolean => excluded.has(DIST) && isDefaultExcludedSet(excluded);

const exceptDist = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();

/** `excluded` without the default `dist` (itself when `dist` is explicit or absent): the hard exclusions alone. */
export function withoutDefaultDist(excluded: ReadonlySet<string> = EXCLUDED): ReadonlySet<string> {
  if (!isDefaultDist(excluded)) return excluded;
  let rest = exceptDist.get(excluded);
  if (!rest) exceptDist.set(excluded, (rest = new Set([...excluded].filter((name) => name !== DIST))));
  return rest;
}

/** Whether a manifest's `main`, `module` or `exports` (any depth) names a file under `dist/`. */
export function declaresDistEntry(manifest: Record<string, unknown>): boolean {
  const under = (value: unknown): boolean =>
    typeof value === 'string' ? /^(\.\/)?dist\//.test(value) : value !== null && typeof value === 'object' && Object.values(value).some(under);
  return under(manifest.main) || under(manifest.module) || under(manifest.exports);
}

/** Whether a directory (project path, `''` the root) may own a readable `dist`: below the root and itself inside no `dist`. */
export const canOwnDist = (directory: string): boolean => directory !== '' && !directory.split('/').includes(DIST);

/**
 * The deepest ancestor-or-self of `directory` (project path, `''` the root) that exists, reached through no symlink or
 * junction; a deleted path's missing tail is skipped. Null when the chain crosses a link (or leaves the project), so
 * nothing under it is read.
 */
async function unlinkedAncestor(root: string, directory: string): Promise<string | null> {
  for (let current = directory; ; current = current.slice(0, Math.max(current.lastIndexOf('/'), 0))) {
    const absolute = join(root, ...(current === '' ? [] : current.split('/')));
    if (await isUnlinkedDirectory(root, absolute)) return current;
    try {
      await lstat(absolute);
      return null; // it exists, yet is a link, a file or outside the project
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    }
    if (current === '') return null;
  }
}

/** Whether `directory` holds a `package.json` (inside the project) declaring an entry under `dist/`. */
export async function readsPackageDist(root: string, directory: string): Promise<boolean> {
  if (!canOwnDist(directory)) return false;
  const absolute = join(root, ...directory.split('/'), 'package.json');
  const found = await containedFile(root, absolute);
  if (found === null || found === 'outside' || found === 'directory' || found.size > MAX_MANIFEST_BYTES) return false;
  const bytes = await readContained(root, absolute, found, MAX_MANIFEST_BYTES);
  if (!bytes) return false;
  const parsed = readCappedManifest(new TextDecoder('utf-8').decode(bytes), bytes.byteLength);
  return 'manifest' in parsed && declaresDistEntry(parsed.manifest);
}

/**
 * {@link isExcludedPath} with the package exception: the ONE predicate for a path whose directory is not listed by a
 * walk (a change). It reads a `package.json` only when the path lies in a default-excluded `dist`.
 */
export async function isExcludedProjectPath(root: string, path: string, excluded: ReadonlySet<string> = EXCLUDED, ignore?: ProjectIgnore, isDirectory = false): Promise<boolean> {
  if (!isDefaultDist(excluded)) return isExcludedPath(path, excluded, ignore, isDirectory);
  if (isExcludedPath(path, withoutDefaultDist(excluded), ignore, isDirectory)) return true;
  const segments = path.split('/');
  const at = segments.indexOf(DIST);
  if (at === -1) return false;
  if (segments.indexOf(DIST, at + 1) !== -1) return true;
  const owner = segments.slice(0, at).join('/');
  if (!canOwnDist(owner)) return true;
  // A change seen alone: the rules of the directories above it may not be loaded yet, and they may ignore this dist. Judge
  // by them before any manifest is read. Rules are read only from directories reached through no link (a `dist/chunks`
  // junction must not pull in an outside `.gitignore`), a deleted path's missing tail included.
  const linkFree = await unlinkedAncestor(root, segments.slice(0, -1).join('/'));
  if (linkFree === null) return true;
  if (ignore) {
    await ignore.ensureLoaded(linkFree === '' ? '' : `${linkFree}/`);
    if (isExcludedPath(path, withoutDefaultDist(excluded), ignore, isDirectory)) return true;
  }
  return !(await readsPackageDist(root, owner));
}
