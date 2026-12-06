/**
 * The loading panel: what the Preview area shows while no service serves a page. The step
 * strip, the headline step with its time-left estimate, a progress bar, the facts line, the
 * files-by-folder table, the file being read, what is not read, and the first-launch note.
 *
 * Presentational: it renders from {@link LoadingPanelProps} and nothing else. `update(props)`
 * changes text, widths and classes in place; the folder table and the step strip are rebuilt
 * only when the plan or the step list changes, never per progress tick.
 */
import { formatLabel, type LauncherLabels } from '../../labels.js';
import type { FilesPlan, FilesProgress, LaunchStep, PlannedFolder } from '../launchProgress.js';
import { outcomeText } from '../launchLog.js';
import { clockOf, filesPercent, folderCountsOf, formatCount, headlineStepOf, megabytesOf, minutesLeft, stepHeadline, stepName, type LoadingOutcome } from '../loadingMath.js';
import { el, replaceChildren, type Child } from './dom.js';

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
}

/** How many skipped names the "Not read" line spells out before "and N more". */
export const NOT_READ_NAMES_SHOWN = 4;

/** A fact line built once from a label: each `{name}` is a bold element (in `bolds`), the rest plain text. */
function factOf(template: string): { node: HTMLElement; bolds: Record<string, HTMLElement> } {
  const bolds: Record<string, HTMLElement> = {};
  const children: Child[] = template.split(/(\{\w+\})/).map((part) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    if (name === undefined) return part || null;
    return (bolds[name] = el('b'));
  });
  return { node: el('span', {}, children), bolds };
}

const number = formatCount;
const setText = (node: HTMLElement | undefined, text: string) => {
  if (node && node.textContent !== text) node.textContent = text;
};

interface FolderRow {
  count: HTMLElement;
  bar: HTMLElement;
  row: HTMLElement;
  total: number;
}

export function createLoadingPanel(labels: LauncherLabels) {
  const heading = el('h2', { attrs: { id: 'bf-loading-title' } });
  const clock = el('span', { className: 'bf-muted bf-mono' });
  const strip = el('ol', { className: 'bf-steps', attrs: { 'aria-label': labels.launchSteps } });
  const headline = el('strong', { attrs: { 'aria-live': 'polite' } });
  const left = el('span', { className: 'bf-muted' });
  const fill = el('span');
  const bar = el('div', { className: 'bf-bar', attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0', 'aria-label': labels.filesRead } }, [fill]);
  const factFiles = factOf(labels.factFiles);
  const factMb = factOf(labels.factMegabytes);
  const factFrom = factOf(labels.factFrom);
  const facts = el('div', { className: 'bf-facts', attrs: { hidden: '' } }, [factFiles.node, factMb.node, factFrom.node]);
  const folderBody = el('tbody');
  const folders = el('table', { className: 'bf-folders', attrs: { 'aria-label': labels.foldersTable, hidden: '' } }, [
    el('thead', {}, [
      el('tr', {}, [
        el('th', { text: labels.folderColumn }),
        el('th', { className: 'bf-folder-used', text: labels.usedByColumn }),
        el('th', { className: 'bf-folder-n', text: labels.filesColumn }),
        el('th', {}, [el('span', { className: 'bf-offscreen', text: labels.progressColumn })]),
      ]),
    ]),
    folderBody,
  ]);
  const nowPath = el('span', { className: 'bf-mono bf-now-path' });
  const now = el('div', { className: 'bf-now', attrs: { hidden: '' } }, [el('span', { className: 'bf-muted', text: labels.nowReading }), nowPath]);
  const notReadSummary = el('summary');
  const notReadList = el('span', { className: 'bf-mono' });
  const notRead = el('details', { className: 'bf-skip', attrs: { hidden: '' } }, [notReadSummary, el('p', { className: 'bf-note', text: labels.notReadWhy }), notReadList]);
  const note = el('p', { className: 'bf-note bf-first-launch' }, [el('span', { attrs: { 'aria-hidden': 'true' }, text: 'ⓘ' }), el('span', { text: labels.firstLaunchNote })]);
  const notice = el('p', { className: 'bf-note bf-reloaded' });
  const root = el('section', { className: 'bf-loading', attrs: { 'aria-labelledby': 'bf-loading-title' } }, [
    el('div', { className: 'bf-panel-head' }, [heading, clock]),
    notice,
    strip,
    el('div', { className: 'bf-big' }, [headline, left]),
    bar,
    facts,
    folders,
    now,
    notRead,
    note,
  ]);

  let stepKey = '';
  let drawnPlan: FilesPlan | undefined;
  let rows = new Map<string, FolderRow>();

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

  function folderRow(folder: PlannedFolder): FolderRow {
    const count = el('td', { className: 'bf-folder-n', text: formatLabel(labels.folderCount, { done: '0', total: number(folder.files) }) });
    const fillBar = el('span');
    const row = el('tr', {}, [
      el('td', { className: 'bf-mono bf-folder-path', text: folder.path === '' ? labels.folderRoot : `${folder.path}/` }),
      el('td', { className: 'bf-folder-used', text: folder.usedBy.join(', ') }),
      count,
      el('td', { className: 'bf-folder-bar' }, [el('div', { className: 'bf-bar bf-bar-thin' }, [fillBar])]),
    ]);
    return { count, bar: fillBar, row, total: folder.files };
  }

  function drawPlan(plan: FilesPlan | undefined): void {
    if (plan === drawnPlan) return;
    drawnPlan = plan;
    rows = new Map((plan?.folders ?? []).map((folder) => [folder.path, folderRow(folder)]));
    replaceChildren(folderBody, [...rows.values()].map((entry) => entry.row));
    folders.hidden = rows.size === 0;
    const skipped = plan?.skipped ?? [];
    notRead.hidden = skipped.length === 0;
    if (skipped.length > 0) {
      const names = skipped.slice(0, NOT_READ_NAMES_SHOWN).join(', ');
      const more = skipped.length - NOT_READ_NAMES_SHOWN;
      notReadSummary.textContent = more > 0 ? formatLabel(labels.notReadMore, { names, count: more }) : formatLabel(labels.notRead, { names });
      notReadList.textContent = skipped.join(' · ');
    }
  }

  /** Per-folder counts follow the stream's order (`folderCountsOf`): earlier folders complete, the named one partial, later ones none. */
  function countFolders(plan: FilesPlan | undefined, progress: FilesProgress | undefined, filesDone: boolean): void {
    const counts = folderCountsOf(plan?.folders ?? [], progress, filesDone);
    let index = 0;
    for (const entry of rows.values()) {
      const done = counts[index++] ?? 0;
      entry.count.textContent = formatLabel(labels.folderCount, { done: number(done), total: number(entry.total) });
      entry.bar.style.width = `${entry.total > 0 ? Math.round((done / entry.total) * 100) : 100}%`;
      entry.row.className = entry.total > 0 && done >= entry.total ? 'bf-folder-done' : '';
    }
  }

  return {
    root,
    update(props: LoadingPanelProps): void {
      const { plan, progress, steps } = props;
      heading.textContent = props.outcome ? outcomeText(labels, props.outcome) : formatLabel(labels.loadingTitle, { name: props.title });
      setText(notice, props.notice ?? '');
      note.hidden = props.outcome !== undefined;
      clock.textContent = formatLabel(labels.elapsed, { time: clockOf(props.elapsedMs) });
      drawSteps(steps);
      drawPlan(plan);
      countFolders(plan, progress, props.filesDone === true);

      const current = headlineStepOf(steps);
      headline.textContent = current ? stepHeadline(labels, current.id) : '';
      const pct = filesPercent(plan, progress);
      const minutes = plan && progress ? minutesLeft({ elapsedMs: props.elapsedMs, doneBytes: progress.bytes, totalBytes: plan.totalBytes }) : undefined;
      left.textContent = current?.id === 'files' && minutes !== undefined ? formatLabel(labels.timeLeft, { minutes }) : '';
      bar.setAttribute('aria-valuenow', String(pct));
      fill.style.width = `${pct}%`;

      facts.hidden = !plan;
      if (plan) {
        setText(factFiles.bolds.done, number(progress?.files ?? 0));
        setText(factFiles.bolds.total, number(plan.totalFiles));
        setText(factMb.bolds.done, megabytesOf(progress?.bytes ?? 0));
        setText(factMb.bolds.total, megabytesOf(plan.totalBytes));
        setText(factFrom.bolds.root, plan.root);
      }
      now.hidden = !progress;
      if (progress && nowPath.textContent !== progress.path) nowPath.textContent = progress.path;
    },
  };
}

export type LoadingPanel = ReturnType<typeof createLoadingPanel>;
