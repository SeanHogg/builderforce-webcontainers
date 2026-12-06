/**
 * What the launcher page knows about a launch before any service runs: the contract between the
 * project-files stream (`launchConfig.ts` `files()`), the launch steps (`launchPlan.ts`) and the
 * loading panel (`view/loadingPanel.ts`). Data only: no DOM, no I/O.
 *
 * Design: `.builderforce/design/launcher-loading-and-preview.html` (approved 2026-12-06).
 */

/** One top-level folder of the snapshot, and the services whose declared reads cover it. */
export interface PlannedFolder {
  /** Project path of the folder, e.g. `api` or `packages` (no trailing slash); `''` is the root's own files. */
  path: string;
  /** Files the snapshot will send from this folder. */
  files: number;
  /** Bytes the snapshot will send from this folder. */
  bytes: number;
  /** Ids of the services whose declared reads include this folder, in manifest order. */
  usedBy: string[];
}

/** Sent first, before any file: what the snapshot is going to send. */
export interface FilesPlan {
  /** The project directory exactly as the user gave it (the launcher's `options.projectDir`), never its resolved real path. */
  root: string;
  totalFiles: number;
  totalBytes: number;
  folders: PlannedFolder[];
  /** Directory names never read (ignore rules and launcher exclusions), for the "Not read" line. Capped at 50. */
  skipped: string[];
}

/**
 * Sent (as `scan` lines, throttled) while the launcher walks and probes the tree, before the plan: what it has found so far.
 * `files` counts files found, `bytes` those already probed; the last scan line before the plan equals the plan's totals.
 */
export interface FilesScan {
  files: number;
  bytes: number;
  /** The top-level folder being walked (`PlannedFolder.path`; `''` for the root's own level). */
  folder: string;
}

/** Progress after each file that arrives. */
export interface FilesProgress {
  files: number;
  bytes: number;
  /** Top-level folder of the last file (`PlannedFolder.path`). */
  folder: string;
  /** Project path of the last file. */
  path: string;
}

/** The launch steps the loading panel shows, in order. */
export type LaunchStepId = 'files' | 'tasks' | 'build' | 'start';

export interface LaunchStep {
  id: LaunchStepId;
  state: 'pending' | 'active' | 'done' | 'failed';
  /** Short detail under the step name: "3,412 of 7,708", the task ids, the service count. */
  detail?: string;
}

/** A service the manifest declares, shown before the runtime reports it. */
export interface PlannedService {
  id: string;
  type: string;
  role?: string;
  port?: number;
  /** The path its http readiness probes (`/health`): what the preview frames for a backend with no page at `/`. */
  healthPath?: string;
  /** One-shot (runs to completion: installs, migrations) rather than long-running. */
  oneShot: boolean;
  /** Ids this service waits for (manifest dependencies). */
  dependsOn: string[];
}
