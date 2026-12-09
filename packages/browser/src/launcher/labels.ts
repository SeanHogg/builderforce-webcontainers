/**
 * Every string the launcher page shows, in ONE object: English by default, each
 * one replaceable through `createLocalLauncher({ labels })` (served in
 * `launch.json`). `{name}` placeholders are filled by {@link formatLabel}.
 * The strings live in `labels/` by area (shell, loading panel); this module composes them.
 */
import { fillTemplate } from '@seanhogg/builderforce-webcontainers-core/app/view';
import { PROGRESS_LABELS, type ProgressLabels } from './labels/progressLabels.js';
import { SHELL_LABELS, type ShellLabels } from './labels/shellLabels.js';

export interface LauncherLabels extends ShellLabels, ProgressLabels {}

export const DEFAULT_LAUNCHER_LABELS: Readonly<LauncherLabels> = Object.freeze({ ...SHELL_LABELS, ...PROGRESS_LABELS });

/** The defaults with `overrides` on top; anything that is not a string is ignored. */
export function resolveLabels(overrides: Partial<Record<keyof LauncherLabels, unknown>> | undefined): LauncherLabels {
  const labels: LauncherLabels = { ...DEFAULT_LAUNCHER_LABELS };
  if (!overrides || typeof overrides !== 'object') return labels;
  for (const key of Object.keys(DEFAULT_LAUNCHER_LABELS) as (keyof LauncherLabels)[]) {
    const value = overrides[key];
    if (typeof value === 'string') labels[key] = value;
  }
  return labels;
}

/** `template` with each `{name}` replaced by `values[name]` (unknown names stay as written). */
export function formatLabel(template: string, values: Record<string, string | number> = {}): string {
  return fillTemplate(template, values);
}
