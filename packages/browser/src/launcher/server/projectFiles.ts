/**
 * The project tree the launcher hands its page (`/__bf/files`) and each changed
 * file (`/__bf/changes`): read-only, bounded, and contained.
 *
 * - Order: the service folders named in `first` load before the rest of the project, so a cap
 *   never cuts a service's own config or sources; each walk is breadth-first, the same order
 *   app detection reads in.
 * - Excluded directories ({@link EXCLUDED_DIRECTORIES}) are never read, wherever they sit, except a package's own
 *   `dist` when its `package.json` declares an entry there (`packageDist.ts`); nor is any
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
 *
 * The walk and the choice of files live in `projectSelection.ts` (and are what `selectionCache.ts` keeps between requests);
 * the path rules in `projectPaths.ts`. This module reads the selection and answers the stream.
 */
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { containedFile, isInside, readContained } from '../../shared/containedFile.js';
import { mapLimit } from '../../shared/mapLimit.js';
import { createSnapshotBuilder, type FilesLine } from '../filesStream.js';
import { PROJECT_LIMITS, type ProjectChange, type ProjectSnapshot } from '../protocol.js';
import { bareContext, planOf, type PlanContext } from './filesPlan.js';
import { createProjectIgnore, type ProjectIgnore } from './projectIgnore.js';
import { isExcludedProjectPath } from './packageDist.js';
import { encodeFile, EXCLUDED, READ_CONCURRENCY } from './projectPaths.js';
import { selectProjectTree, type ProjectLimits, type TreeSelection } from './projectSelection.js';
import type { ReadScope } from './readScope.js';
import { planLogLine } from './scanReporter.js';
import type { SelectionCache } from './selectionCache.js';

export { ASSET_EXTENSIONS, encodeFile, isAssetPath, isExcludedPath, isManifestStateEntry, isUnlinkedDirectory, parseFirstRoots, READ_CONCURRENCY, resolveExcludedDirectories, toProjectPath } from './projectPaths.js';
export type { ProjectLimits } from './projectSelection.js';

/** The most files read (and held) at once before their lines are written: concurrency stays {@link READ_CONCURRENCY}. */
const READ_BATCH = READ_CONCURRENCY * 2;

/** What a stream may be given beside the tree's rules. */
export interface StreamOptions {
  /** The clock in milliseconds (tests); `scan` lines are throttled by it. */
  now?: () => number;
  /** Hears one line about the plan's size and how long the walk and selection took. */
  onLog?: (line: string) => void;
  /** The last selection, kept between requests (one cache per project, limits and ignore rules); absent, every stream walks. */
  cache?: SelectionCache<TreeSelection, FilesLine>;
}

/**
 * The tree under `root` as the files stream's lines (filesStream.ts), nothing buffered beyond one batch of reads:
 * `scan` lines while the tree is walked (at most every 250 ms; a closing one equal to the plan's totals once any was sent),
 * `plan` (counted from the walk, before any content is read), then each `file` as soon as it is read, then `end`
 * (what was left out). `readProjectTree` is this stream gathered into the snapshot.
 *
 * The `first` folders, then everything else, or with a `scope` (readScope.ts) only the `first` folders and the
 * workspace root's shared files, nothing a process could not open. `root` must be
 * its real path (`realpath`), so containment compares like with like. Entries the project's
 * `.gitignore` rules ignore (`ignore`: shared with the watcher; a fresh one per call by default)
 * are never listed, read or counted. `plan` says who the plan's folders are read for (default: nobody).
 * With `options.cache` a selection made for the same `first` and scope is reused (the files are still all read afresh).
 */
export async function* streamProjectTree(
  root: string,
  limits: ProjectLimits = PROJECT_LIMITS,
  excluded: ReadonlySet<string> = EXCLUDED,
  first: readonly string[] = [],
  ignore: ProjectIgnore = createProjectIgnore(root),
  scope?: ReadScope,
  plan: PlanContext = bareContext(root),
  options: StreamOptions = {},
): AsyncGenerator<FilesLine, void, void> {
  const select = (report: (line: FilesLine) => void): Promise<TreeSelection> => selectProjectTree({ root, limits, excluded, first, ignore, scope, now: options.now }, report);
  // The scan lines of the run arrive while it works (a shared run reports to everyone waiting on it); they are written here, in order.
  const run = options.cache?.run(JSON.stringify([first, scope !== undefined]), select);
  const queue: FilesLine[] = [];
  let wake: (() => void) | undefined;
  const push = (line: FilesLine): void => {
    queue.push(line);
    wake?.();
  };
  const unsubscribe = run ? run.subscribe(push) : undefined;
  let settled = false;
  const finished = (run?.promise ?? select(push)).finally(() => void (settled = true));
  finished.catch(() => undefined); // the failure is thrown below, where the stream's consumer sees it
  let result: TreeSelection;
  try {
    while (!settled) {
      yield* queue.splice(0);
      if (settled || queue.length > 0) continue;
      await Promise.race([finished, new Promise<void>((resolve) => void (wake = resolve))]);
    }
    result = await finished;
    yield* queue.splice(0);
  } finally {
    unsubscribe?.();
    wake = undefined;
  }
  const { selection, tookMs } = result;
  const skipped = [...result.skipped];
  const planned = planOf(selection.map(({ path, file }) => ({ path, size: file.size })), plan);
  options.onLog?.(planLogLine(planned, tookMs, run?.cached ?? false));
  yield { kind: 'plan', ...planned };

  /**
   * Phase 4: read the selected files, in order, a batch at a time (concurrently within it), through {@link readContained}
   * (its re-check after reading stays). A file that changed while being read (null) is `skipped`. In that rare race the
   * stream can end slightly under a cap, never over: the byte total is re-checked against the bytes actually read.
   */
  let total = 0;
  for (let at = 0; at < selection.length; at += READ_BATCH) {
    const batch = selection.slice(at, at + READ_BATCH);
    // Each file is encoded as it is read, so its raw bytes are freed at once, not held for the batch.
    const reads = await mapLimit(batch, READ_CONCURRENCY, async ({ absolute, file, maxBytes }) => {
      const bytes = await readContained(root, absolute, file, maxBytes);
      return bytes ? { encoded: encodeFile(bytes), byteLength: bytes.byteLength } : null;
    });
    for (const [i, read] of reads.entries()) {
      const path = batch[i]!.path;
      if (!read || total + read.byteLength > limits.maxTotalBytes) {
        skipped.push(path); // it changed while being read (a link swapped in, a file replaced, grown past a cap)
        continue;
      }
      total += read.byteLength;
      yield { kind: 'file', path, ...read.encoded };
    }
  }
  yield { kind: 'end', skipped, capped: result.capped };
}

/** The tree under `root` as one snapshot: {@link streamProjectTree} gathered (same arguments, same caps and containment). */
export async function readProjectTree(
  root: string,
  limits: ProjectLimits = PROJECT_LIMITS,
  excluded: ReadonlySet<string> = EXCLUDED,
  first: readonly string[] = [],
  ignore: ProjectIgnore = createProjectIgnore(root),
  scope?: ReadScope,
): Promise<ProjectSnapshot> {
  const builder = createSnapshotBuilder();
  for await (const line of streamProjectTree(root, limits, excluded, first, ignore, scope)) builder.add(line);
  return builder.snapshot();
}

/**
 * One changed path as a {@link ProjectChange}; null when there is nothing to send (an
 * excluded path, a directory). A path that no longer exists is `deleted`.
 */
export async function readProjectChange(root: string, path: string, limits: ProjectLimits = PROJECT_LIMITS, excluded: ReadonlySet<string> = EXCLUDED, ignore?: ProjectIgnore): Promise<ProjectChange | null> {
  if (!path || (await isExcludedProjectPath(root, path, excluded, ignore))) return null;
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
