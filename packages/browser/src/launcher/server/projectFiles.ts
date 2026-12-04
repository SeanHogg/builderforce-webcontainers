/**
 * The project tree the launcher hands its page (`/__bf/files`) and each changed
 * file (`/__bf/changes`): read-only, bounded, and contained.
 *
 * - Order: the service folders named in `first` load before the rest of the project, so a cap
 *   never cuts a service's own config or sources; each walk is breadth-first, the same order
 *   app detection reads in.
 * - Excluded directories ({@link EXCLUDED_DIRECTORIES}) are never read, wherever they sit; nor is any
 *   subdirectory of the project-root manifest folder ({@link isManifestStateEntry}).
 * - Sources before assets: files with an asset extension ({@link ASSET_EXTENSIONS}) are read after
 *   every other file of the walk, so a cap cuts assets, never sources.
 * - Caps ({@link PROJECT_LIMITS}): files over the per-file size are listed in `skipped`;
 *   files past the file count or past the total are counted in `capped`. Neither is dropped silently.
 *   Past the file count a file is counted from its directory entry alone (no filesystem call).
 * - Containment: every path is resolved (symlinks included) against the project's real
 *   path; one that lands outside it is refused (listed in `skipped`). A link to a
 *   directory is never followed (it could loop), and is listed too. The check is
 *   repeated after reading ({@link readContained}), so a link swapped in between
 *   the check and the read is never sent.
 */
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { WORKSPACE_DIR } from '../../manifest/locate.js';
import { containedFile, isInside, readContained } from '../../shared/containedFile.js';
import { EXCLUDED_DIRECTORIES, PROJECT_LIMITS, type ProjectChange, type ProjectSnapshot } from '../protocol.js';

export type ProjectLimits = { maxFiles: number; maxFileBytes: number; maxTotalBytes: number };

const EXCLUDED: ReadonlySet<string> = new Set(EXCLUDED_DIRECTORIES);
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** The most `first` folders one files request may name, and the longest each may be. */
const MAX_FIRST_ROOTS = 32;
const MAX_FIRST_ROOT_LENGTH = 256;

/** A folder as a project-relative path: no leading, trailing or doubled `/`; the project root is `''`. */
function normalizeRoot(path: string): string {
  return path.split('/').filter(Boolean).join('/');
}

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

/** Whether `absolute` is a directory inside `root` reached through no symlink (a link is never followed). A missing path is not one. */
async function isUnlinkedDirectory(root: string, absolute: string): Promise<boolean> {
  if (!isInside(root, absolute)) return false;
  try {
    return (await realpath(absolute)) === absolute && (await lstat(absolute)).isDirectory();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/**
 * The directory names never read or watched: {@link EXCLUDED_DIRECTORIES} plus the integrator's `extra`.
 * Each extra is one path segment (no `/`, `\` or `..`); anything else throws.
 */
export function resolveExcludedDirectories(extra: readonly string[] = []): ReadonlySet<string> {
  for (const name of extra) {
    if (name === '' || name === '.' || name === '..' || /[\\/]/.test(name)) throw new Error(`ignoredDirs: "${name}" is not a single directory name.`);
  }
  return extra.length === 0 ? EXCLUDED : new Set([...EXCLUDED_DIRECTORIES, ...extra]);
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

/** Whether a project-relative path (`/`-separated) lies in an excluded directory or in the manifest folder's state. */
export function isExcludedPath(path: string, excluded: ReadonlySet<string> = EXCLUDED): boolean {
  const segments = path.split('/');
  return isManifestStateEntry(path, false) || segments.slice(0, -1).some((segment) => excluded.has(segment)) || excluded.has(segments[segments.length - 1] ?? '');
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

/**
 * Read the tree under `projectDir`: the `first` folders, then everything else. `root` must be
 * its real path (`realpath`), so containment compares like with like.
 */
export async function readProjectTree(root: string, limits: ProjectLimits = PROJECT_LIMITS, excluded: ReadonlySet<string> = EXCLUDED, first: readonly string[] = []): Promise<ProjectSnapshot> {
  const snapshot: ProjectSnapshot = { files: {}, binary: {}, skipped: [], capped: 0 };
  const visited = new Set<string>();
  const deferred: { path: string; absolute: string }[] = [];
  let count = 0;
  let total = 0;

  /** Check one file against containment and the caps, and add it to the snapshot. */
  async function readFileEntry(path: string, absolute: string): Promise<void> {
    const file = await containedFile(root, absolute);
    if (file === null) return; // a dangling link: nothing to send
    if (file === 'outside' || file === 'directory') {
      snapshot.skipped.push(path);
      return;
    }
    if (file.size > limits.maxFileBytes) {
      snapshot.skipped.push(path);
      return;
    }
    if (count >= limits.maxFiles || total + file.size > limits.maxTotalBytes) {
      snapshot.capped++;
      return;
    }
    const bytes = await readContained(root, absolute, file, Math.min(limits.maxFileBytes, limits.maxTotalBytes - total));
    if (!bytes) {
      snapshot.skipped.push(path); // it changed while being read (a link swapped in, a file replaced, grown past a cap)
      return;
    }
    const encoded = encodeFile(bytes);
    count++;
    total += bytes.byteLength;
    if ('content' in encoded) snapshot.files[path] = encoded.content;
    else snapshot.binary[path] = encoded.base64;
  }

  /** Read one directory's source files, defer its assets to `deferred`, and push its subdirectories onto `queue`. */
  async function readDirectory(relativeDir: string, queue: string[]): Promise<void> {
    const directory = join(root, relativeDir);
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      const path = toProjectPath(relative(root, absolute));
      if (entry.isDirectory()) {
        if (!excluded.has(entry.name) && !isManifestStateEntry(path, true)) queue.push(path);
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue; // sockets, devices, FIFOs
      if (entry.isSymbolicLink() && excluded.has(entry.name)) continue;
      if (count >= limits.maxFiles) {
        snapshot.capped++; // past the file cap nothing more is read: counted from the entry alone, no filesystem call
        continue;
      }
      if (isAssetPath(entry.name)) deferred.push({ path, absolute });
      else await readFileEntry(path, absolute);
    }
  }

  async function walk(start: string): Promise<void> {
    const queue = [start];
    for (const directory of queue) {
      if (visited.has(directory)) continue; // read, with all below it, by an earlier walk
      visited.add(directory);
      await readDirectory(directory, queue);
    }
  }

  /** Read the assets deferred by the walk just done, in walk order, under the same caps. */
  async function flushAssets(): Promise<void> {
    for (const { path, absolute } of deferred.splice(0)) {
      if (count >= limits.maxFiles) snapshot.capped++;
      else await readFileEntry(path, absolute);
    }
  }

  // Each `first` root reads its sources, then its assets, before the next root and the rest of
  // the project: a cap cuts assets before sources within a root, and later roots before earlier ones.
  for (const folder of first.map(normalizeRoot)) {
    if (folder && !isExcludedPath(folder, excluded) && !isManifestStateEntry(folder, true) && (await isUnlinkedDirectory(root, join(root, folder)))) {
      await walk(folder);
      await flushAssets();
    }
  }
  await walk('');
  await flushAssets();
  return snapshot;
}

/**
 * One changed path as a {@link ProjectChange}; null when there is nothing to send (an
 * excluded path, a directory). A path that no longer exists is `deleted`.
 */
export async function readProjectChange(root: string, path: string, limits: ProjectLimits = PROJECT_LIMITS, excluded: ReadonlySet<string> = EXCLUDED): Promise<ProjectChange | null> {
  if (!path || isExcludedPath(path, excluded)) return null;
  const absolute = join(root, ...path.split('/'));
  if (!isInside(root, absolute)) return null;
  const exists = await lstat(absolute).then(() => true, () => false);
  if (!exists) return { path, deleted: true };
  const file = await containedFile(root, absolute);
  if (file === 'directory') return null;
  if (file === null) return { path, deleted: true };
  if (file === 'outside' || file.size > limits.maxFileBytes) return { path, skipped: true };
  const bytes = await readContained(root, absolute, file, limits.maxFileBytes);
  return bytes ? { path, ...encodeFile(bytes) } : { path, skipped: true };
}
