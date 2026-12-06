/**
 * The launch's own log lines and timings. While the project is read nothing else writes to the Logs panel, so the
 * loading controller feeds this: one `[launcher]` line per event (the plan, each 10% of the read, the end of the
 * read, each step change, a scan, the end of the launch), each stamped with the elapsed `m:ss`. It also keeps what
 * "Copy diagnostics" prints under "Launch timings": the plan's totals and each step's start and duration.
 * No DOM and no clock of its own: `now` and `write` are given, so every line is tested with a fake clock.
 */
import { formatLabel, type LauncherLabels } from '../labels.js';
import type { FilesPlan, FilesProgress, LaunchStep, LaunchStepId } from './launchProgress.js';
import { clockOf, filesPercent, formatCount, megabytesOf, stepName, type LoadingOutcome } from './loadingMath.js';

/** The log's service id: the Logs panel and the diagnostics print it as `[launcher]`. */
export const LAUNCH_LOG_ID = 'launcher';

/** The least time between two "scanning" lines. */
export const SCAN_LOG_INTERVAL_MS = 5_000;

/** What a scan of the project reports (the shape of `FilesScan` in `launchProgress.ts`). */
export interface ScanReport {
  files: number;
  bytes: number;
  folder: string;
}

export interface LaunchTimings {
  plan?: { files: number; bytes: number; folders: number };
  /** Each step that began: when (ms since the launch started) and how long it took (absent while it runs). */
  steps: { id: LaunchStepId; startMs: number; durationMs?: number }[];
  /** The launch's length once it ended. */
  totalMs?: number;
}

export type LaunchEnd = 'page' | LoadingOutcome;

export interface LaunchLogOptions {
  labels: LauncherLabels;
  now: () => number;
  write: (text: string) => void;
}

/** How a launch ended, in words (the log's last line and the loading panel's heading). */
export function outcomeText(labels: LauncherLabels, outcome: LaunchEnd): string {
  return outcome === 'page' ? labels.launchLogPageServed : outcome === 'failed' ? labels.loadingFailed : outcome === 'lost' ? labels.connectionLost : labels.loadingEndedNoPage;
}

export function createLaunchLog({ labels, now, write }: LaunchLogOptions) {
  const startedAt = now();
  const timings: LaunchTimings = { steps: [] };
  let milestone = 0;
  let lastScanAt: number | undefined;
  let ended = false;

  const elapsed = () => now() - startedAt;
  const line = (text: string) => write(`${clockOf(elapsed())} ${text}`);
  const folderOf = (folder: string) => (folder === '' ? labels.folderRoot : `${folder}/`);

  return {
    plan(plan: FilesPlan): void {
      timings.plan = { files: plan.totalFiles, bytes: plan.totalBytes, folders: plan.folders.length };
      line(formatLabel(labels.launchLogPlan, { files: formatCount(plan.totalFiles), mb: megabytesOf(plan.totalBytes), folders: formatCount(plan.folders.length) }));
    },
    /** One line each time another 10% of the read is passed (a jump over several gives one line, at the latest). */
    progress(plan: FilesPlan | undefined, progress: FilesProgress): void {
      const pct = Math.floor(filesPercent(plan, progress) / 10) * 10;
      if (!plan || pct <= milestone) return;
      milestone = pct;
      line(
        formatLabel(labels.launchLogRead, {
          pct,
          done: formatCount(progress.files),
          total: formatCount(plan.totalFiles),
          mb: megabytesOf(progress.bytes),
          folder: folderOf(progress.folder),
        }),
      );
    },
    filesRead(): void {
      line(formatLabel(labels.launchLogFilesRead, { time: clockOf(elapsed()) }));
    },
    /** The steps as the panel draws them: a line when one starts and when one is done. */
    steps(steps: readonly LaunchStep[]): void {
      for (const step of steps) {
        if (step.state === 'pending') continue;
        let entry = timings.steps.find((known) => known.id === step.id);
        if (!entry) {
          entry = { id: step.id, startMs: elapsed() };
          timings.steps.push(entry);
          line(formatLabel(labels.launchLogStepStarted, { name: stepName(labels, step.id) }));
        }
        if (step.state === 'done' && entry.durationMs === undefined) {
          entry.durationMs = elapsed() - entry.startMs;
          line(formatLabel(labels.launchLogStepDone, { name: stepName(labels, step.id), time: clockOf(entry.durationMs) }));
        }
      }
    },
    /** A scan of the project, for the scan that runs before the plan: a line at most every 5 s. */
    scan(report: ScanReport): void {
      const at = now();
      if (lastScanAt !== undefined && at - lastScanAt < SCAN_LOG_INTERVAL_MS) return;
      lastScanAt = at;
      line(formatLabel(labels.launchLogScan, { files: formatCount(report.files), folder: folderOf(report.folder) }));
    },
    /** The launch ended: a page is served, or it failed, or the services are up and none serves a page. Once. */
    end(outcome: LaunchEnd): void {
      if (ended) return;
      ended = true;
      timings.totalMs = elapsed();
      line(formatLabel(labels.launchLogEnded, { outcome: outcomeText(labels, outcome) }));
    },
    /** A plain note, stamped. */
    info(text: string): void {
      line(text);
    },
    timings(): LaunchTimings {
      return { ...timings, steps: timings.steps.map((step) => ({ ...step })) };
    },
  };
}

export type LaunchLog = ReturnType<typeof createLaunchLog>;
