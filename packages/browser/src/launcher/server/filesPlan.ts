/**
 * The first line of the files stream (`filesStream.ts`): what the read is going to send, counted from the files the
 * walk selected (each probed with its size, none read yet), so the totals are exact before any content moves.
 * Folders are the project's top-level folders in reading order; `usedBy` names the services that read each.
 */
import { folderOfPath } from '../filesStream.js';
import type { FilesPlan, PlannedFolder } from '../page/launchProgress.js';

/** The most directory names the plan lists as not read. */
export const MAX_SKIPPED_DIRECTORIES = 50;

/** What the launcher knows about the project beyond the tree: its directory as the user knows it, who reads each folder, and what is never read. */
export interface PlanContext {
  /** The project directory as the user knows it. */
  root: string;
  /** The ids of the services that read the top-level `folder` (`''`: the project root's own files), in manifest order. */
  usedBy(folder: string): readonly string[];
  /** Directory names never read. */
  skipped: readonly string[];
}

/** A context that knows nothing of services: no folder is read by anyone. */
export function bareContext(root: string): PlanContext {
  return { root, usedBy: () => [], skipped: [] };
}

/** The directory names a plan lists as not read: the excluded set, sorted, capped. */
export function skippedDirectoriesOf(excluded: ReadonlySet<string>): string[] {
  return [...excluded].sort().slice(0, MAX_SKIPPED_DIRECTORIES);
}

/** The plan for the selected files, in the order they will be read. */
export function planOf(selected: readonly { path: string; size: number }[], context: PlanContext): FilesPlan {
  const folders = new Map<string, PlannedFolder>();
  let totalBytes = 0;
  for (const { path, size } of selected) {
    const folder = folderOfPath(path);
    let entry = folders.get(folder);
    if (!entry) {
      entry = { path: folder, files: 0, bytes: 0, usedBy: [...context.usedBy(folder)] };
      folders.set(folder, entry);
    }
    entry.files++;
    entry.bytes += size;
    totalBytes += size;
  }
  return { root: context.root, totalFiles: selected.length, totalBytes, folders: [...folders.values()], skipped: [...context.skipped].slice(0, MAX_SKIPPED_DIRECTORIES) };
}
