/**
 * The path rules of the project read, shared by the tree walk (`projectSelection.ts`), the read (`projectFiles.ts`),
 * the change reader, the watcher and the static site: which directories are never read, which paths are tool state or
 * ignored, which files are assets, how an OS path becomes a project path, and how bytes are encoded. Re-exported by
 * `projectFiles.ts`, which importers keep using.
 */
import { normalizeRoot } from '../../shared/localLinks.js';
import { lstat, realpath } from 'node:fs/promises';
import { sep } from 'node:path';
import { WORKSPACE_DIR } from '../../manifest/locate.js';
import { isInside } from '../../shared/containedFile.js';
import { EXCLUDED_DIRECTORIES } from '../protocol.js';
import type { ProjectIgnore } from './projectIgnore.js';

/** The most directory reads, file probes and file reads in flight at once (file open/close dominates the cost on Windows). */
export const READ_CONCURRENCY = 32;

export const EXCLUDED: ReadonlySet<string> = new Set(EXCLUDED_DIRECTORIES);

/**
 * The excluded sets that hold `dist` only as the default (`EXCLUDED` and the sets `resolveExcludedDirectories` builds
 * without naming it), tracked by identity: any other set holding `dist` names it, so no package's `dist` is read (packageDist.ts).
 */
const defaultSets = new WeakSet<ReadonlySet<string>>([EXCLUDED]);

/** Whether `excluded` is one of the default-`dist` sets: never a caller's own set, copies included. */
export const isDefaultExcludedSet = (excluded: ReadonlySet<string>): boolean => defaultSets.has(excluded);

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** The most `first` folders one files request may name, and the longest each may be. */
const MAX_FIRST_ROOTS = 32;
const MAX_FIRST_ROOT_LENGTH = 256;

/**
 * The `first` folders of a files request, normalized; null when there are too many, or
 * one is too long or is not a plain project path (`\`, NUL, `.`/`..`, a drive letter).
 */
export function parseFirstRoots(values: readonly string[]): string[] | null {
  if (values.length > MAX_FIRST_ROOTS) return null;
  const invalid = (value: string) =>
    value.length > MAX_FIRST_ROOT_LENGTH || /[\\\0]/.test(value) || /^\/*[A-Za-z]:/.test(value) || value.split('/').some((segment) => segment === '.' || segment === '..');
  return values.some(invalid) ? null : values.map(normalizeRoot).filter(Boolean);
}

/** Distinguish missing paths from links. Only an unlinked directory can be walked. */
export async function projectEntry(root: string, absolute: string): Promise<'directory' | 'file' | 'missing' | 'other'> {
  if (!isInside(root, absolute)) return 'other';
  try {
    const info = await lstat(absolute);
    if (info.isFile()) return 'file';
    return info.isDirectory() && await realpath(absolute) === absolute ? 'directory' : 'other';
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
    throw error;
  }
}

export async function isUnlinkedDirectory(root: string, absolute: string): Promise<boolean> {
  return await projectEntry(root, absolute) === 'directory';
}

/**
 * The directory names never read or watched: {@link EXCLUDED_DIRECTORIES} plus the integrator's `extra`.
 * Each extra is one path segment (no `/`, `\` or `..`); anything else throws. An `extra` naming `dist` returns an
 * untracked set (its `dist` is the integrator's own exclusion); otherwise the set is tracked as a default one.
 */
export function resolveExcludedDirectories(extra: readonly string[] = []): ReadonlySet<string> {
  for (const name of extra) {
    if (name === '' || name === '.' || name === '..' || /[\\/]/.test(name)) throw new Error(`ignoredDirs: "${name}" is not a single directory name.`);
  }
  if (extra.length === 0) return EXCLUDED;
  const resolved = new Set([...EXCLUDED_DIRECTORIES, ...extra]);
  if (!extra.includes('dist')) defaultSets.add(resolved);
  return resolved;
}

/**
 * Whether a project-relative path (`/`-separated) is inside a subdirectory of the project-root
 * manifest folder (`.builderforce/cache/…`, `.builderforce/worktrees/…`): tool state, not source.
 * Files directly in that folder (`builderforce.json`) are not. `isDirectory` says the path itself is
 * a directory, so `.builderforce/cache` counts. Only the project root's folder: a nested `x/.builderforce/` does not.
 */
export function isManifestStateEntry(path: string, isDirectory: boolean): boolean {
  const segments = path.split('/');
  return segments[0] === WORKSPACE_DIR && (segments.length > 2 || (segments.length === 2 && isDirectory));
}

/**
 * Whether a project-relative path (`/`-separated) lies in an excluded directory, in the manifest
 * folder's state, or (given `ignore`) is ignored by the project's `.gitignore` rules. The ONE
 * predicate the change reader and the watcher share with the tree walk.
 */
export function isExcludedPath(path: string, excluded: ReadonlySet<string> = EXCLUDED, ignore?: ProjectIgnore, isDirectory = false): boolean {
  const segments = path.split('/');
  return (
    isManifestStateEntry(path, isDirectory) ||
    segments.slice(0, -1).some((segment) => excluded.has(segment)) ||
    excluded.has(segments[segments.length - 1] ?? '') ||
    (ignore?.ignoresWithin(path, isDirectory) ?? false)
  );
}

/**
 * Extensions (lower case, with the dot) of files that are assets, not sources: read after every
 * source, so a cap cuts them first.
 */
export const ASSET_EXTENSIONS: ReadonlySet<string> = Object.freeze(
  new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.ico', '.tif', '.tiff', '.heic',
    '.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a', '.mp4', '.mov', '.webm', '.mkv', '.avi',
    '.woff', '.woff2', '.ttf', '.otf', '.eot',
    '.wasm',
    '.zip', '.gz', '.tgz', '.tar', '.7z', '.rar', '.bz2', '.xz',
    '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  ]),
);

/** Whether a file name's extension marks an asset (case-insensitive; no extension is not an asset). */
export function isAssetPath(name: string): boolean {
  const dot = name.lastIndexOf('.');
  return dot > 0 && ASSET_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

/** A project-relative path from an OS one (`a\b` → `a/b`). */
export function toProjectPath(osRelative: string): string {
  return osRelative.split(sep).join('/').replace(/^\/+/, '');
}

/** UTF-8 text when the bytes are valid UTF-8 without NUL; else base64. */
export function encodeFile(bytes: Uint8Array): { content: string } | { base64: string } {
  if (!bytes.includes(0)) {
    try {
      return { content: utf8.decode(bytes) };
    } catch {
      // Not UTF-8: sent as bytes below.
    }
  }
  return { base64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') };
}
