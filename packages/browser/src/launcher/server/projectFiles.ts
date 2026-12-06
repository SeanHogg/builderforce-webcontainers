/**
 * The project tree the launcher hands its page (`/__bf/files`) and each changed
 * file (`/__bf/changes`): read-only, bounded, and contained.
 *
 * - Order: the service folders named in `first` load before the rest of the project, so a cap
 *   never cuts a service's own config or sources; each walk is breadth-first, the same order
 *   app detection reads in.
 * - Excluded directories ({@link EXCLUDED_DIRECTORIES}) are never read, wherever they sit; nor is any
 *   subdirectory of the project-root manifest folder ({@link isManifestStateEntry}).
 * - Ignored entries ({@link ProjectIgnore}): what the project's `.gitignore` files (and `.git/info/exclude`)
 *   ignore is never read, listed or counted, except env files (`.env`, `.env.*`, `.dev.vars`).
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
import { normalizeRoot } from '../../shared/localLinks.js';
import type { Dirent } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { WORKSPACE_DIR } from '../../manifest/locate.js';
import { containedFile, isInside, readContained } from '../../shared/containedFile.js';
import { mapLimit } from '../../shared/mapLimit.js';
import { EXCLUDED_DIRECTORIES, PROJECT_LIMITS, type ProjectChange, type ProjectSnapshot } from '../protocol.js';
import { createProjectIgnore, type ProjectIgnore } from './projectIgnore.js';
import type { ReadScope } from './readScope.js';
import { reserveCandidates } from './reserveCandidates.js';

export type ProjectLimits = { maxFiles: number; maxFileBytes: number; maxTotalBytes: number };

/** The most directory reads, file probes and file reads in flight at once (file open/close dominates the cost on Windows). */
export const READ_CONCURRENCY = 32;

/** The most candidates probed and read as one chunk, so in-flight state stays bounded. */
const MAX_CHUNK = 512;

/** A file the walk found: its project path and absolute path. */
type Candidate = { path: string; absolute: string };

const EXCLUDED: ReadonlySet<string> = new Set(EXCLUDED_DIRECTORIES);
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

/** Whether `absolute` is a directory inside `root` reached through no symlink (a link is never followed). A missing path is not one. */
export async function isUnlinkedDirectory(root: string, absolute: string): Promise<boolean> {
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

/**
 * Read the tree under `projectDir`: the `first` folders, then everything else, or with a `scope` (readScope.ts) only the
 * `first` folders and the workspace root's shared files, nothing a process could not open. `root` must be
 * its real path (`realpath`), so containment compares like with like. Entries the project's
 * `.gitignore` rules ignore (`ignore`: shared with the watcher; a fresh one per call by default)
 * are never listed, read or counted.
 */
export async function readProjectTree(
  root: string,
  limits: ProjectLimits = PROJECT_LIMITS,
  excluded: ReadonlySet<string> = EXCLUDED,
  first: readonly string[] = [],
  ignore: ProjectIgnore = createProjectIgnore(root),
  scope?: ReadScope,
): Promise<ProjectSnapshot> {
  const snapshot: ProjectSnapshot = { files: {}, binary: {}, skipped: [], capped: 0 };
  const visited = new Set<string>();
  /** Directories whose ignore rules this read has loaded (a walk loads each directory it lists; the chain above a walk's start is loaded on demand). */
  const loaded = new Set<string>();
  let count = 0;
  let total = 0;

  /** Load the ignore rules of `directory` and every directory above it. */
  async function loadRulesAbove(directory: string): Promise<void> {
    const segments = directory === '' ? [] : directory.split('/');
    for (let i = 0; i <= segments.length; i++) {
      const dir = segments.slice(0, i).join('/');
      if (loaded.has(dir)) continue;
      loaded.add(dir);
      await ignore.refresh(dir);
    }
  }

  /** Phase 1, one directory: its entries as source candidates (in `sources`), asset candidates (in `assets`) and subdirectories (in `subdirectories`). */
  function classifyEntries(directory: string, entries: Dirent[], sources: Candidate[], assets: Candidate[], subdirectories: string[]): void {
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      const path = toProjectPath(relative(root, absolute));
      if (entry.isDirectory()) {
        if (!excluded.has(entry.name) && !isManifestStateEntry(path, true) && !ignore.ignores(path, true)) subdirectories.push(path);
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue; // sockets, devices, FIFOs
      if (entry.isSymbolicLink() && excluded.has(entry.name)) continue;
      if (ignore.ignores(path, false)) continue;
      (isAssetPath(entry.name) ? assets : sources).push({ path, absolute });
    }
  }

  /**
   * Phase 1, one walk: the candidates of the tree under `start`, in order: every source (breadth-first,
   * sorted), then every asset of this walk. Directories of one level are read concurrently; the
   * order is the serial queue's order.
   */
  async function walk(start: string): Promise<Candidate[]> {
    const sources: Candidate[] = [];
    const assets: Candidate[] = [];
    await loadRulesAbove(start);
    let level = [start];
    while (level.length > 0) {
      const directories = level.filter((directory) => {
        if (visited.has(directory)) return false; // read, with all below it, by an earlier walk
        visited.add(directory);
        return true;
      });
      const listings = await mapLimit(directories, READ_CONCURRENCY, async (directory) => {
        const absolute = join(root, directory);
        const entries = await readdir(absolute, { withFileTypes: true });
        // This directory's rules come from the listing just read (no extra traversal); its entries are classified after.
        loaded.add(directory);
        await ignore.refresh(directory, entries.some((entry) => entry.name === '.gitignore' && !entry.isDirectory()));
        return { absolute, entries };
      });
      const next: string[] = [];
      for (const { absolute, entries } of listings) classifyEntries(absolute, entries, sources, assets, next);
      level = next;
    }
    return [...sources, ...assets];
  }

  /**
   * Phases 2-4 over one walk's candidates, in order. Works in chunks no larger than the free file
   * slots, so a file past the cap is counted from its entry alone (no filesystem call) and the
   * probes never run far past what the caps can admit:
   *  - probe: `containedFile` over the chunk, concurrently;
   *  - decide: in candidate order, skipped / capped / selected, reserving each selected file's count and bytes;
   *  - read: the selected files, concurrently, through {@link readContained} (its re-check after reading stays).
   * A file that changed while being read (null) is `skipped` and its reservation released. In that
   * rare race a file the reservation capped stays capped, so the snapshot can end slightly under a
   * cap, never over: the byte total is re-checked against the bytes actually read.
   */
  async function processCandidates(candidates: Candidate[]): Promise<void> {
    let index = 0;
    while (index < candidates.length) {
      if (count >= limits.maxFiles) {
        snapshot.capped += candidates.length - index;
        return;
      }
      const chunk = candidates.slice(index, index + Math.min(limits.maxFiles - count, MAX_CHUNK));
      index += chunk.length;
      const probes = await mapLimit(chunk, READ_CONCURRENCY, ({ absolute }) => containedFile(root, absolute));
      const { outcomes, selected } = reserveCandidates(probes, limits, { count, total });

      // Each file is encoded as it is read, so its raw bytes are freed at once, not held for the chunk.
      const reads = await mapLimit(selected, READ_CONCURRENCY, async ({ index: at, file, maxBytes }) => {
        const bytes = await readContained(root, chunk[at]!.absolute, file, maxBytes);
        return bytes ? { encoded: encodeFile(bytes), byteLength: bytes.byteLength } : null;
      });

      // Results in candidate order, so the snapshot's key order is deterministic.
      outcomes.forEach((outcome, i) => {
        const path = chunk[i]!.path;
        if (outcome === 'none') return;
        if (outcome === 'capped') {
          snapshot.capped++;
          return;
        }
        const read = outcome === 'skipped' ? null : reads[outcome];
        if (!read || total + read.byteLength > limits.maxTotalBytes) {
          snapshot.skipped.push(path); // outside/directory/oversize, or it changed while being read (a link swapped in, a file replaced, grown past a cap)
          return;
        }
        count++;
        total += read.byteLength;
        if ('content' in read.encoded) snapshot.files[path] = read.encoded.content;
        else snapshot.binary[path] = read.encoded.base64;
      });
    }
  }

  // Each `first` root reads its sources, then its assets, before the next root and the rest of
  // the project: a cap cuts assets before sources within a root, and later roots before earlier ones.
  for (const folder of first.map(normalizeRoot)) {
    if (!folder || isExcludedPath(folder, excluded) || isManifestStateEntry(folder, true)) continue;
    await loadRulesAbove(folder);
    if (!ignore.ignoresWithin(folder, true) && (await isUnlinkedDirectory(root, join(root, folder)))) {
      await processCandidates(await walk(folder));
    } else if (scope && !ignore.ignores(folder, false) && (await lstat(join(root, folder)).then((stat) => stat.isFile(), () => false))) {
      // A declared read may name one file: with a scope nothing else would read it.
      await processCandidates([{ path: folder, absolute: join(root, folder) }]);
    }
  }
  if (!scope) await processCandidates(await walk(''));
  else {
    // Only what some view can open (readScope.ts): the `first` folders above, and the workspace root's shared files.
    await loadRulesAbove('');
    const sources: Candidate[] = [];
    const assets: Candidate[] = [];
    const entries = (await readdir(root, { withFileTypes: true })).filter((entry) => !entry.isDirectory() && scope.includes(entry.name));
    classifyEntries(root, entries, sources, assets, []);
    await processCandidates([...sources, ...assets]);
  }
  return snapshot;
}

/**
 * One changed path as a {@link ProjectChange}; null when there is nothing to send (an
 * excluded path, a directory). A path that no longer exists is `deleted`.
 */
export async function readProjectChange(root: string, path: string, limits: ProjectLimits = PROJECT_LIMITS, excluded: ReadonlySet<string> = EXCLUDED, ignore?: ProjectIgnore): Promise<ProjectChange | null> {
  if (!path || isExcludedPath(path, excluded, ignore)) return null;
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
