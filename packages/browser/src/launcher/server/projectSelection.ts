/**
 * The selection phase of the project read (`projectFiles.ts` describes the order, the exclusions and the caps): walk the
 * tree, probe the candidates, and decide which are read, skipped or capped. Nothing is read here, so the plan's totals
 * are exact; the result is what `selectionCache.ts` keeps between requests.
 *
 * Filesystem calls per candidate file: the walk lists each directory once (`readdir` with types, plus one `realpath` for the
 * directory) and the probe of a regular file is one `lstat` (its real path is its directory's real path plus its name, as
 * no link can lie in it). Only a link, or a file that changed since the listing, takes the full `containedFile` probe
 * (`realpath` + `stat`). The read re-checks containment either way (`readContained`).
 */
import type { Dirent } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { normalizeRoot } from '../../shared/localLinks.js';
import { containedFile, isInside } from '../../shared/containedFile.js';
import { mapLimit } from '../../shared/mapLimit.js';
import type { FilesScanLine } from '../filesStream.js';
import { canOwnDist, isDefaultDist, readsPackageDist } from './packageDist.js';
import type { ProjectIgnore } from './projectIgnore.js';
import { isAssetPath, isExcludedPath, isManifestStateEntry, projectEntry, READ_CONCURRENCY, toProjectPath } from './projectPaths.js';
import type { ReadScope } from './readScope.js';
import { reserveCandidates, type Probe } from './reserveCandidates.js';
import { createScanReporter } from './scanReporter.js';

export type ProjectLimits = { maxFiles: number; maxFileBytes: number; maxTotalBytes: number };

/** The most candidates probed as one chunk, so in-flight state stays bounded. */
const MAX_CHUNK = 512;

/** A file the walk found: its project path and absolute path; `real` is its real path when the listing proves it (a regular file in a directory whose real path is known). */
type Candidate = { path: string; absolute: string; real?: string };

/** A file the walk selected: probed and within the caps, not yet read. */
export type Selected = { path: string; absolute: string; file: { real: string; size: number }; maxBytes: number };

/** What the selection decided. */
export interface TreeSelection {
  /** The files to read, in read order. */
  selection: Selected[];
  /** Left out on their own account (outside, oversize ...). */
  skipped: string[];
  /** Left out past the file count or the total. */
  capped: number;
  /** How long the walk and the selection took, in milliseconds. */
  tookMs: number;
}

export interface SelectionInput {
  /** The project's real path. */
  root: string;
  limits: ProjectLimits;
  excluded: ReadonlySet<string>;
  first: readonly string[];
  ignore: ProjectIgnore;
  scope?: ReadScope;
  /** The clock (tests); `scan` lines are throttled by it. */
  now?: () => number;
}

/** One file's probe: a single `lstat` for a regular file whose real path the listing gave; the full containment probe otherwise. */
async function probeOf(root: string, candidate: Candidate): Promise<Probe> {
  if (candidate.real !== undefined) {
    const info = await lstat(candidate.real).catch(() => null);
    if (info?.isFile()) return { real: candidate.real, size: info.size };
  }
  return containedFile(root, candidate.absolute);
}

export async function selectProjectTree(input: SelectionInput, report: (line: FilesScanLine) => void): Promise<TreeSelection> {
  const { root, limits, excluded, first, ignore, scope } = input;
  const now = input.now ?? Date.now;
  const startedAt = now();
  const scanner = createScanReporter(now);
  const skipped: string[] = [];
  let capped = 0;
  const visited = new Set<string>();
  /** Directories whose ignore rules this read has loaded (a walk loads each directory it lists; the chain above a walk's start is loaded on demand). */
  const loaded = new Set<string>();
  const selection: Selected[] = [];
  let reservedCount = 0;
  let reservedTotal = 0;
  /** Files found by the walks so far, and the top-level folder being walked (the `scan` lines' numbers). */
  let discovered = 0;
  let currentFolder = '';
  const tick = (): void => {
    const line = scanner.due({ files: discovered, bytes: reservedTotal, folder: currentFolder });
    if (line) report(line);
  };

  /** Load the ignore rules of `directory` and every directory above it. */
  async function loadRulesAbove(directory: string): Promise<void> {
    const segments = directory === '' ? [] : directory.split('/');
    const pending: string[] = [];
    let dir = '';
    if (!loaded.has(dir)) pending.push(dir);
    for (const segment of segments) {
      dir = dir ? dir + '/' + segment : segment;
      if (!loaded.has(dir)) pending.push(dir);
    }
    if (!pending.length) return;
    await mapLimit(pending, READ_CONCURRENCY, (path) => ignore.refresh(path));
    for (const path of pending) loaded.add(path);
  }

  /** Phase 1, one directory: its entries as source candidates (in `sources`), asset candidates (in `assets`) and subdirectories (in `subdirectories`). */
  function classifyEntries(directory: string, realDirectory: string | undefined, entries: Dirent[], sources: Candidate[], assets: Candidate[], subdirectories: string[], distOpen = false): void {
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      const path = toProjectPath(relative(root, absolute));
      if (entry.isDirectory()) {
        if ((!excluded.has(entry.name) || (distOpen && entry.name === 'dist')) && !isManifestStateEntry(path, true) && !ignore.ignores(path, true)) subdirectories.push(path);
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue; // sockets, devices, FIFOs
      if (entry.isSymbolicLink() && excluded.has(entry.name)) continue;
      if (ignore.ignores(path, false)) continue;
      const real = entry.isFile() && realDirectory !== undefined ? join(realDirectory, entry.name) : undefined;
      (isAssetPath(entry.name) ? assets : sources).push(real === undefined ? { path, absolute } : { path, absolute, real });
    }
  }

  /** Whether this listed `directory`'s own `dist` is a package's build output that is read (packageDist.ts): its listing holds both, so no probe is made otherwise. */
  async function opensPackageDist(directory: string, entries: Dirent[]): Promise<boolean> {
    if (!isDefaultDist(excluded) || !canOwnDist(directory)) return false;
    const holds = (name: string, directoryEntry: boolean) => entries.some((entry) => entry.name === name && entry.isDirectory() === directoryEntry);
    return holds('dist', true) && holds('package.json', false) && readsPackageDist(root, directory);
  }

  /**
   * Phase 1, one walk: the candidates of the tree under `start`, in order: every source (breadth-first,
   * sorted), then every asset of this walk. Directories of one level are read concurrently; the
   * order is the serial queue's order.
   */
  async function walk(start: string): Promise<Candidate[]> {
    const sources: Candidate[] = [];
    const assets: Candidate[] = [];
    let counted = 0;
    await loadRulesAbove(start);
    let level = [start];
    while (level.length > 0) {
      const directories = level.filter((directory) => {
        if (visited.has(directory)) return false; // read, with all below it, by an earlier walk
        visited.add(directory);
        return true;
      });
      if (directories.length > 0) currentFolder = directories[0]!.split('/')[0]!;
      const listings = await mapLimit(directories, READ_CONCURRENCY, async (directory) => {
        const absolute = join(root, directory);
        const [entries, real] = await Promise.all([readdir(absolute, { withFileTypes: true }), realpath(absolute).catch(() => undefined)]);
        // This directory's rules come from the listing just read (no extra traversal); its entries are classified after.
        loaded.add(directory);
        await ignore.refresh(directory, entries.some((entry) => entry.name === '.gitignore' && !entry.isDirectory()));
        return { absolute, entries, real: real !== undefined && isInside(root, real) ? real : undefined, distOpen: await opensPackageDist(directory, entries) };
      });
      const next: string[] = [];
      for (const { absolute, real, entries, distOpen } of listings) classifyEntries(absolute, real, entries, sources, assets, next, distOpen);
      level = next;
      discovered += sources.length + assets.length - counted;
      counted = sources.length + assets.length;
      tick();
    }
    return [...sources, ...assets];
  }

  /**
   * Phases 2-3 over one walk's candidates, in order, adding to `selection`. Works in chunks no larger than the free file
   * slots, so a file past the cap is counted from its entry alone (no filesystem call) and the probes never run far past
   * what the caps can admit:
   *  - probe: {@link probeOf} over the chunk, concurrently;
   *  - decide: in candidate order, skipped / capped / selected, reserving each selected file's count and bytes.
   */
  async function selectCandidates(candidates: Candidate[]): Promise<void> {
    let index = 0;
    while (index < candidates.length) {
      if (reservedCount >= limits.maxFiles) {
        capped += candidates.length - index;
        return;
      }
      const chunk = candidates.slice(index, index + Math.min(limits.maxFiles - reservedCount, MAX_CHUNK));
      index += chunk.length;
      const probes = await mapLimit(chunk, READ_CONCURRENCY, (candidate) => probeOf(root, candidate));
      const { outcomes, selected } = reserveCandidates(probes, limits, { count: reservedCount, total: reservedTotal });
      // Results in candidate order, so the read order is deterministic.
      outcomes.forEach((outcome, i) => {
        if (outcome === 'none') return;
        if (outcome === 'capped') capped++;
        else if (outcome === 'skipped') skipped.push(chunk[i]!.path); // outside, a directory or oversize
        else {
          const { file, maxBytes } = selected[outcome]!;
          selection.push({ path: chunk[i]!.path, absolute: chunk[i]!.absolute, file, maxBytes });
          reservedCount++;
          reservedTotal += file.size;
        }
      });
      tick();
    }
  }

  // Each `first` root reads its sources, then its assets, before the next root and the rest of
  // the project: a cap cuts assets before sources within a root, and later roots before earlier ones.
  const folders = first.map(normalizeRoot).filter((folder) =>
    folder && !isExcludedPath(folder, excluded) && !isManifestStateEntry(folder, true));
  const entries = await mapLimit(folders, READ_CONCURRENCY, (folder) => projectEntry(root, join(root, folder)));
  for (const [index, folder] of folders.entries()) {
    await loadRulesAbove(folder);
    if (entries[index] === 'directory' && !ignore.ignoresWithin(folder, true)) {
      await selectCandidates(await walk(folder));
    } else if (entries[index] === 'file' && scope && !ignore.ignores(folder, false)) {
      // A declared read may name one file: with a scope nothing else would read it.
      await selectCandidates([{ path: folder, absolute: join(root, folder) }]);
    }
  }
  if (!scope) await selectCandidates(await walk(''));
  else {
    // Only what some view can open (readScope.ts): the `first` folders above, and the workspace root's shared files.
    await loadRulesAbove('');
    const sources: Candidate[] = [];
    const assets: Candidate[] = [];
    const entries = (await readdir(root, { withFileTypes: true })).filter((entry) => !entry.isDirectory() && scope.includes(entry.name));
    classifyEntries(root, root, entries, sources, assets, []);
    await selectCandidates([...sources, ...assets]);
  }
  // The closing line equals the plan's totals (the plan counts the selection), sent only if the walk was slow enough to have sent any.
  const closing = scanner.last({ files: selection.length, bytes: reservedTotal, folder: currentFolder });
  if (closing) report(closing);
  return { selection, skipped, capped, tookMs: now() - startedAt };
}
