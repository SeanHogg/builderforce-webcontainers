/**
 * The loading panel: what the Preview area shows while no service serves a page. The step strip, the headline
 * step with its time-left estimate, a progress bar, the first-launch note, and, in the centre, the section of
 * the step it is on: the files being read (`filesSection.ts`), or after that the step's services
 * (`serviceStepSection.ts`) under one summary line of the read.
 *
 * Presentational: it renders from {@link LoadingPanelProps} and nothing else. `update(props)` changes text,
 * widths and classes in place; the step strip is rebuilt only when the step list changes.
 */
import { formatBytes } from '@seanhogg/builderforce-webcontainers-core';
import { formatLabel, type LauncherLabels } from '../../labels.js';
import type { FilesPlan, FilesProgress, LaunchStep } from '../launchProgress.js';
import { outcomeText } from '../launchLog.js';
import { clockOf, filesPercent, formatCount, headlineStepOf, minutesLeft, stepHeadline, stepName, type LoadingOutcome } from '../loadingMath.js';
import { stepPercent, type ServiceStepRow } from '../serviceStepRows.js';
import { createFilesSection } from './filesSection.js';
import { createServiceStepSection } from './serviceStepSection.js';
import { el, replaceChildren } from './dom.js';

export interface LoadingPanelProps {
  /** The project's name. */
  title: string;
  elapsedMs: number;
  steps: readonly LaunchStep[];
  /** Known once the server's header line arrived. */
  plan?: FilesPlan;
  /** The latest file that arrived. */
  progress?: FilesProgress;
  /** The whole snapshot was read: every folder shows complete, whatever the last progress said. */
  filesDone?: boolean;
  /** The launch ended with no page served: the heading says so, and the first-launch note goes. */
  outcome?: LoadingOutcome;
  /** An info line under the heading (the launch restarted by a page reload). */
  notice?: string;
  /** The services of the headline step, once it is not the files step. */
  serviceRows?: readonly ServiceStepRow[];
}

const setText = (node: HTMLElement | undefined, text: string) => {
  if (node && node.textContent !== text) node.textContent = text;
};

export function createLoadingPanel(labels: LauncherLabels) {
  const heading = el('h2', { attrs: { id: 'bf-loading-title' } });
  const clock = el('span', { className: 'bf-muted bf-mono' });
  const strip = el('ol', { className: 'bf-steps', attrs: { 'aria-label': labels.launchSteps } });
  const headline = el('strong', { attrs: { 'aria-live': 'polite' } });
  const left = el('span', { className: 'bf-muted' });
  const fill = el('span');
  const bar = el('div', { className: 'bf-bar', attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0', 'aria-label': labels.filesRead } }, [fill]);
  const files = createFilesSection(labels);
  const services = createServiceStepSection(labels);
  const summary = el('div', { className: 'bf-files-summary', attrs: { hidden: '' } });
  const note = el('p', { className: 'bf-note bf-first-launch' }, [el('span', { attrs: { 'aria-hidden': 'true' }, text: 'ⓘ' }), el('span', { text: labels.firstLaunchNote })]);
  const notice = el('p', { className: 'bf-note bf-reloaded' });
  const root = el('section', { className: 'bf-loading', attrs: { 'aria-labelledby': 'bf-loading-title' } }, [
    el('div', { className: 'bf-panel-head' }, [heading, clock]),
    notice,
    strip,
    el('div', { className: 'bf-big' }, [headline, left]),
    bar,
    summary,
    files.root,
    services.root,
    note,
  ]);

  let stepKey = '';

  function drawSteps(steps: readonly LaunchStep[]): void {
    const key = steps.map((step) => step.id).join();
    if (key !== stepKey) {
      stepKey = key;
      replaceChildren(strip, steps.map((step) => el('li', { attrs: { 'data-step': step.id } }, [el('span', { text: stepName(labels, step.id) }), el('small')])));
    }
    steps.forEach((step, index) => {
      const item = strip.children[index] as HTMLElement;
      item.className = `bf-step-${step.state}`;
      if (step.state === 'active') item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
      const detail = item.querySelector('small')!;
      if (detail.textContent !== (step.detail ?? '')) detail.textContent = step.detail ?? '';
    });
  }

  /** The one line left of the read once the files step is over. */
  function drawSummary(plan: FilesPlan | undefined, progress: FilesProgress | undefined, filesDone: boolean): void {
    summary.hidden = !plan;
    if (!plan) return;
    const read = filesDone ? { files: Math.max(progress?.files ?? 0, plan.totalFiles), bytes: Math.max(progress?.bytes ?? 0, plan.totalBytes) } : { files: progress?.files ?? 0, bytes: progress?.bytes ?? 0 };
    setText(summary, formatLabel(labels.filesReadSummary, { files: formatCount(read.files), size: formatBytes(read.bytes) }));
  }

  return {
    root,
    update(props: LoadingPanelProps): void {
      const { plan, progress, steps } = props;
      const rows = props.serviceRows ?? [];
      heading.textContent = props.outcome ? outcomeText(labels, props.outcome) : formatLabel(labels.loadingTitle, { name: props.title });
      setText(notice, props.notice ?? '');
      note.hidden = props.outcome !== undefined;
      clock.textContent = formatLabel(labels.elapsed, { time: clockOf(props.elapsedMs) });
      drawSteps(steps);

      const current = headlineStepOf(steps);
      const onFiles = current === undefined || current.id === 'files';
      files.root.hidden = !onFiles;
      if (onFiles) files.update({ ...(plan ? { plan } : {}), ...(progress ? { progress } : {}), filesDone: props.filesDone === true });
      services.update(onFiles ? [] : rows);
      if (onFiles) summary.hidden = true;
      else drawSummary(plan, progress, props.filesDone === true);

      headline.textContent = current ? stepHeadline(labels, current.id) : '';
      const pct = onFiles || !current ? filesPercent(plan, progress) : stepPercent(current.id, rows);
      const minutes = plan && progress ? minutesLeft({ elapsedMs: props.elapsedMs, doneBytes: progress.bytes, totalBytes: plan.totalBytes }) : undefined;
      left.textContent = onFiles && minutes !== undefined ? formatLabel(labels.timeLeft, { minutes }) : '';
      bar.setAttribute('aria-label', onFiles || !current ? labels.filesRead : stepName(labels, current.id));
      bar.setAttribute('aria-valuenow', String(pct));
      fill.style.width = `${pct}%`;
    },
  };
}

export type LoadingPanel = ReturnType<typeof createLoadingPanel>;
