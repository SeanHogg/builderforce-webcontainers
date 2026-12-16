/**
 * The loading panel's files detail, shown while the project is read: the facts line, the files-by-folder table,
 * the file being read and what is not read. Presentational; `update` changes text, widths and classes in place,
 * and the folder table is rebuilt only when the plan changes, never per progress tick.
 */
import { formatBytes } from '@seanhogg/builderforce-webcontainers-core';
import { formatLabel, type LauncherLabels } from '../../labels.js';
import type { FilesPlan, FilesProgress, PlannedFolder } from '../launchProgress.js';
import { folderCountsOf, formatCount } from '../loadingMath.js';
import { el, replaceChildren, type Child } from './dom.js';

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

export interface FilesSectionProps {
  plan?: FilesPlan;
  progress?: FilesProgress;
  /** The whole snapshot was read: every folder shows complete, whatever the last progress said. */
  filesDone?: boolean;
}

export function createFilesSection(labels: LauncherLabels) {
  const factFiles = factOf(labels.factFiles);
  const factSize = factOf(labels.factSize);
  const factFrom = factOf(labels.factFrom);
  const facts = el('div', { className: 'bf-facts', attrs: { hidden: '' } }, [factFiles.node, factSize.node, factFrom.node]);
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
  const root = el('div', { className: 'bf-files' }, [facts, folders, now, notRead]);

  let drawnPlan: FilesPlan | undefined;
  let rows = new Map<string, FolderRow>();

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
    update(props: FilesSectionProps): void {
      const { plan, progress } = props;
      drawPlan(plan);
      countFolders(plan, progress, props.filesDone === true);
      facts.hidden = !plan;
      if (plan) {
        setText(factFiles.bolds.done, number(progress?.files ?? 0));
        setText(factFiles.bolds.total, number(plan.totalFiles));
        setText(factSize.bolds.done, formatBytes(progress?.bytes ?? 0));
        setText(factSize.bolds.total, formatBytes(plan.totalBytes));
        setText(factFrom.bolds.root, plan.root);
      }
      now.hidden = !progress;
      if (progress && nowPath.textContent !== progress.path) nowPath.textContent = progress.path;
    },
  };
}
