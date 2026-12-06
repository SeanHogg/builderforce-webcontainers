/**
 * The loading panel's arithmetic — pure, so every number it shows is tested without a DOM:
 * the files percentage, the "about N min left" estimate, the elapsed clock, the headline
 * step and the header status line.
 */
import { formatLabel, type LauncherLabels } from '../labels.js';
import type { FilesPlan, FilesProgress, LaunchStep, LaunchStepId } from './launchProgress.js';

/** No estimate before this share of the bytes is read: the rate is too noisy to promise anything. */
export const MIN_PROGRESS_FOR_ESTIMATE = 5;

/** The share of the snapshot read so far, 0-100 (by bytes; by files when the plan has no bytes). */
export function filesPercent(plan: FilesPlan | undefined, progress: FilesProgress | undefined): number {
  if (!plan || !progress) return 0;
  const ratio = plan.totalBytes > 0 ? progress.bytes / plan.totalBytes : plan.totalFiles > 0 ? progress.files / plan.totalFiles : 0;
  return Math.max(0, Math.min(100, Math.floor(ratio * 100)));
}

/**
 * Whole minutes left (at least 1), from the bytes read in `elapsedMs`; undefined until at
 * least {@link MIN_PROGRESS_FOR_ESTIMATE} percent of `totalBytes` is read, or when nothing is left to read.
 */
export function minutesLeft(input: { elapsedMs: number; doneBytes: number; totalBytes: number }): number | undefined {
  const { elapsedMs, doneBytes, totalBytes } = input;
  if (totalBytes <= 0 || doneBytes <= 0 || elapsedMs <= 0) return undefined;
  if ((doneBytes / totalBytes) * 100 < MIN_PROGRESS_FOR_ESTIMATE) return undefined;
  const remaining = totalBytes - doneBytes;
  if (remaining <= 0) return undefined;
  const msLeft = remaining / (doneBytes / elapsedMs);
  return Math.max(1, Math.ceil(msLeft / 60_000));
}

/** `m:ss` for a duration. */
export function clockOf(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Megabytes with no decimals (one for under 10), for the facts line. */
export function megabytesOf(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb < 10 ? mb.toFixed(1) : String(Math.round(mb));
}

/** The step the headline names: the active one, else the first not done, else the last. */
export function headlineStepOf(steps: readonly LaunchStep[]): LaunchStep | undefined {
  return steps.find((step) => step.state === 'active' || step.state === 'failed') ?? steps.find((step) => step.state === 'pending') ?? steps[steps.length - 1];
}

export function stepName(labels: LauncherLabels, id: LaunchStepId): string {
  return { files: labels.stepFiles, tasks: labels.stepTasks, build: labels.stepBuild, start: labels.stepStart }[id];
}

export function stepHeadline(labels: LauncherLabels, id: LaunchStepId): string {
  return { files: labels.stepFilesActive, tasks: labels.stepTasksActive, build: labels.stepBuildActive, start: labels.stepStartActive }[id];
}

/** The header's `Step k of n · name · pct%` (no percentage outside the files step). */
export function loadingStatusOf(labels: LauncherLabels, steps: readonly LaunchStep[], pct: number | undefined): string | undefined {
  const current = headlineStepOf(steps);
  if (!current) return undefined;
  const values = { step: steps.indexOf(current) + 1, total: steps.length, name: stepHeadline(labels, current.id) };
  return pct !== undefined && current.id === 'files' ? formatLabel(labels.loadingStatusPct, { ...values, pct }) : formatLabel(labels.loadingStatus, values);
}
