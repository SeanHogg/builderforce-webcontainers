// @vitest-environment jsdom
/**
 * The loading panel's per-folder counts (inferred from the stream's order), its final states and its accessibility
 * hooks, and the shared number format.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import type { FilesPlan, FilesProgress, LaunchStep, PlannedFolder } from '../../src/launcher/page/launchProgress.js';
import { folderCountsOf, formatCount } from '../../src/launcher/page/loadingMath.js';
import { createLoadingPanel } from '../../src/launcher/page/view/loadingPanel.js';

const folder = (path: string, files: number): PlannedFolder => ({ path, files, bytes: files * 10, usedBy: [] });
const progress = (files: number, folderPath: string): FilesProgress => ({ files, bytes: files * 10, folder: folderPath, path: `${folderPath}/x` });
const plan: FilesPlan = { root: '/app', totalFiles: 100, totalBytes: 1000, folders: [folder('a', 40), folder('tiny', 1), folder('b', 59)], skipped: [] };
const steps: LaunchStep[] = [{ id: 'files', state: 'active' }, { id: 'build', state: 'pending' }];

afterEach(() => document.body.replaceChildren());

function mount() {
  const panel = createLoadingPanel(labels);
  document.body.append(panel.root);
  return panel;
}
const counts = (root: HTMLElement) => Array.from(root.querySelectorAll('.bf-folders tbody tr')).map((row) => row.querySelector('.bf-folder-n')!.textContent);

describe('folderCountsOf', () => {
  it('regression: a jump across a folder boundary completes the earlier folder and counts the rest in the named one', () => {
    expect(folderCountsOf(plan.folders, progress(45, 'b'), false)).toEqual([40, 1, 4]);
  });
  it('regression: a jump across two boundaries completes both earlier folders', () => {
    const folders = [folder('a', 10), folder('b', 10), folder('c', 10)];
    expect(folderCountsOf(folders, progress(25, 'c'), false)).toEqual([10, 10, 5]);
  });
  it('regression: a tiny folder skipped between two reports still counts as complete', () => {
    expect(folderCountsOf(plan.folders, progress(10, 'a'), false)).toEqual([10, 0, 0]);
    expect(folderCountsOf(plan.folders, progress(60, 'b'), false)).toEqual([40, 1, 19]);
  });
  it('the current folder is clamped to its total, later folders stay at 0', () => {
    expect(folderCountsOf(plan.folders, progress(500, 'a'), false)).toEqual([40, 0, 0]);
  });
  it('regression: filesDone shows every folder complete, even with a short count', () => {
    expect(folderCountsOf(plan.folders, progress(3, 'a'), true)).toEqual([40, 1, 59]);
    expect(folderCountsOf(plan.folders, undefined, true)).toEqual([40, 1, 59]);
  });
  it('before any progress, nothing is read; a folder the plan does not name fills in order', () => {
    expect(folderCountsOf(plan.folders, undefined, false)).toEqual([0, 0, 0]);
    expect(folderCountsOf(plan.folders, progress(41, 'unknown'), false)).toEqual([40, 1, 0]);
  });
});

describe('loadingPanel counts, final states and accessibility', () => {
  it('regression: the panel shows boundary-crossing counts per folder', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 0, steps, plan, progress: progress(45, 'b') });
    expect(counts(root)).toEqual(['40 / 40', '1 / 1', '4 / 59']);
  });

  it('regression: filesDone completes every folder', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 0, steps, plan, progress: progress(3, 'a'), filesDone: true });
    expect(counts(root)).toEqual(['40 / 40', '1 / 1', '59 / 59']);
  });

  it('regression: an outcome replaces the heading and hides the first-launch note', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 0, steps, plan });
    expect(root.querySelector<HTMLElement>('.bf-first-launch')!.hidden).toBe(false);
    update({ title: 'p', elapsedMs: 0, steps, plan, outcome: 'no-page' });
    expect(root.querySelector('h2')!.textContent).toBe(labels.loadingEndedNoPage);
    expect(root.querySelector<HTMLElement>('.bf-first-launch')!.hidden).toBe(true);
    update({ title: 'p', elapsedMs: 0, steps, plan, outcome: 'failed' });
    expect(root.querySelector('h2')!.textContent).toBe(labels.loadingFailed);
    update({ title: 'p', elapsedMs: 0, steps, plan, outcome: 'lost' });
    expect(root.querySelector('h2')!.textContent).toBe(labels.connectionLost);
  });

  it('regression: a reload notice shows under the heading', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 0, steps, notice: labels.pageReloaded });
    expect(root.querySelector('.bf-reloaded')!.textContent).toBe(labels.pageReloaded);
  });

  it('regression: the section is named by its heading, the bar column has a hidden label, the headline is polite', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 0, steps, plan });
    const heading = root.querySelector('h2')!;
    expect(root.getAttribute('aria-label')).toBeNull();
    expect(root.getAttribute('aria-labelledby')).toBe(heading.id);
    const headers = Array.from(root.querySelectorAll('thead th'));
    expect(headers[3]!.textContent).toBe(labels.progressColumn);
    expect(root.querySelector('.bf-big strong')!.getAttribute('aria-live')).toBe('polite');
  });

  it('regression: counts use one locale-aware format, not a hard-coded en-US', () => {
    expect(formatCount(16171)).toBe(new Intl.NumberFormat(undefined).format(16171));
  });
});
