// @vitest-environment jsdom
/**
 * The loading panel (rendered from props, updated in place), and the arithmetic it shows:
 * the files percentage, the time-left estimate, the clock and the header status line.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS as labels, formatLabel } from '../../src/launcher/labels.js';
import type { FilesPlan, FilesProgress, LaunchStep } from '../../src/launcher/page/launchProgress.js';
import { clockOf, filesPercent, headlineStepOf, loadingStatusOf, minutesLeft } from '../../src/launcher/page/loadingMath.js';
import * as loadingMath from '../../src/launcher/page/loadingMath.js';
import { NOT_READ_NAMES_SHOWN } from '../../src/launcher/page/view/filesSection.js';
import { createLoadingPanel } from '../../src/launcher/page/view/loadingPanel.js';

const MB = 1024 * 1024;
const plan: FilesPlan = {
  root: 'C:\\code\\app',
  totalFiles: 100,
  totalBytes: 60 * MB,
  folders: [
    { path: 'api', files: 40, bytes: 20 * MB, usedBy: ['api', 'migrate'] },
    { path: 'web', files: 60, bytes: 40 * MB, usedBy: ['web'] },
  ],
  skipped: ['node_modules', '.git', 'dist', '.next', '.wrangler', 'coverage'],
};
const steps = (state: LaunchStep['state'] = 'active'): LaunchStep[] => [
  { id: 'files', state, detail: '40 / 100' },
  { id: 'tasks', state: 'pending', detail: 'install-api' },
  { id: 'build', state: 'pending' },
  { id: 'start', state: 'pending', detail: '3' },
];
const progress = (files: number, bytes: number, folder: string, path: string): FilesProgress => ({ files, bytes, folder, path });

afterEach(() => document.body.replaceChildren());

function mount() {
  const panel = createLoadingPanel(labels);
  document.body.append(panel.root);
  return panel;
}
const bar = (root: HTMLElement) => root.querySelector<HTMLElement>('[role=progressbar]')!;

describe('minutesLeft', () => {
  it('is hidden below 5% progress', () => {
    expect(minutesLeft({ elapsedMs: 10_000, doneBytes: 4 * MB, totalBytes: 100 * MB })).toBeUndefined();
    expect(minutesLeft({ elapsedMs: 10_000, doneBytes: 0, totalBytes: 100 * MB })).toBeUndefined();
  });
  it('estimates from the bytes rate, rounded up to whole minutes (at least 1)', () => {
    // 50% in 2 minutes: 2 more minutes.
    expect(minutesLeft({ elapsedMs: 120_000, doneBytes: 50 * MB, totalBytes: 100 * MB })).toBe(2);
    // 5% in 3 s: 57 s left, shown as 1.
    expect(minutesLeft({ elapsedMs: 3_000, doneBytes: 5 * MB, totalBytes: 100 * MB })).toBe(1);
    expect(minutesLeft({ elapsedMs: 60_000, doneBytes: 10 * MB, totalBytes: 100 * MB })).toBe(9);
  });
  it('has nothing to say once everything is read, or with no total', () => {
    expect(minutesLeft({ elapsedMs: 1000, doneBytes: 100 * MB, totalBytes: 100 * MB })).toBeUndefined();
    expect(minutesLeft({ elapsedMs: 1000, doneBytes: 5, totalBytes: 0 })).toBeUndefined();
  });
});

describe('loadingMath', () => {
  it('filesPercent follows bytes, then files, and clamps', () => {
    expect(filesPercent(plan, progress(40, 27 * MB, 'api', 'a'))).toBe(45);
    expect(filesPercent({ ...plan, totalBytes: 0 }, progress(50, 0, 'api', 'a'))).toBe(50);
    expect(filesPercent(plan, progress(1, 999 * MB, 'api', 'a'))).toBe(100);
    expect(filesPercent(undefined, undefined)).toBe(0);
  });
  it('clock', () => {
    expect(clockOf(48_000)).toBe('0:48');
    expect(clockOf(432_000)).toBe('7:12');
  });
  // regression: one byte format (2026-12-16). The page's private megabytesOf is gone; every size goes through core's formatBytes.
  it('regression: loadingMath keeps no size formatter of its own', () => {
    expect('megabytesOf' in loadingMath).toBe(false);
  });
  it('the headline is the active step, else the first pending, else the last', () => {
    expect(headlineStepOf(steps())?.id).toBe('files');
    expect(headlineStepOf(steps('done'))?.id).toBe('tasks');
    expect(headlineStepOf(steps('done').map((s) => ({ ...s, state: 'done' as const })))?.id).toBe('start');
  });
  it('the header status says step k of n, with a percentage only on the files step', () => {
    expect(loadingStatusOf(labels, steps(), 44)).toBe(formatLabel(labels.loadingStatusPct, { step: 1, total: 4, name: labels.stepFilesActive, pct: 44 }));
    expect(loadingStatusOf(labels, steps(), 44)).toBe('Step 1 of 4 · Reading project files · 44%');
    expect(loadingStatusOf(labels, steps('done'), 100)).toBe('Step 2 of 4 · Installing and preparing');
    expect(loadingStatusOf(labels, [], 0)).toBeUndefined();
  });
});

describe('loadingPanel', () => {
  it('renders the steps, headline, bar, facts, folders and the first-launch note from props', () => {
    const { root, update } = mount();
    update({ title: 'builderforce', elapsedMs: 48_000, steps: steps(), plan, progress: progress(40, 27 * MB, 'api', 'api/src/index.ts') });
    expect(root.querySelector('h2')!.textContent).toBe('Starting builderforce');
    expect(root.textContent).toContain('0:48 elapsed');
    const items = Array.from(root.querySelectorAll('.bf-steps li'));
    expect(items.map((li) => li.firstChild!.textContent)).toEqual([labels.stepFiles, labels.stepTasks, labels.stepBuild, labels.stepStart]);
    expect(items[0]!.className).toBe('bf-step-active');
    expect(items[0]!.getAttribute('aria-current')).toBe('step');
    expect(items[0]!.querySelector('small')!.textContent).toBe('40 / 100');
    expect(root.querySelector('.bf-big strong')!.textContent).toBe(labels.stepFilesActive);
    // regression: one byte format (2026-12-16). The facts line's sizes are formatBytes output, unit included (`factSize`).
    expect(root.querySelector('.bf-facts')!.textContent).toBe('40 of 100 files27.0 MB of 60.0 MBfrom C:\\code\\app');
    expect(root.querySelectorAll('.bf-facts b')).toHaveLength(5);
    const rows = Array.from(root.querySelectorAll('.bf-folders tbody tr'));
    expect(rows.map((row) => row.querySelector('td')!.textContent)).toEqual(['api/', 'web/']);
    expect(rows[0]!.textContent).toContain('api, migrate');
    expect(rows[0]!.textContent).toContain('40 / 40');
    expect(rows[1]!.textContent).toContain('0 / 60');
    expect(root.querySelector('.bf-now')!.textContent).toContain('api/src/index.ts');
    expect(root.querySelector('.bf-first-launch')!.textContent).toContain(labels.firstLaunchNote);
  });

  it('the progressbar carries the percentage, and the time left hides until 5%', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 60_000, steps: steps(), plan, progress: progress(2, 1 * MB, 'api', 'a') });
    expect(bar(root).getAttribute('aria-valuenow')).toBe('1');
    expect(bar(root).getAttribute('aria-valuemin')).toBe('0');
    expect(bar(root).getAttribute('aria-valuemax')).toBe('100');
    expect(bar(root).getAttribute('aria-label')).toBe(labels.filesRead);
    expect(root.querySelector('.bf-big .bf-muted')!.textContent).toBe('');
    update({ title: 'p', elapsedMs: 60_000, steps: steps(), plan, progress: progress(40, 30 * MB, 'api', 'a') });
    expect(bar(root).getAttribute('aria-valuenow')).toBe('50');
    expect((bar(root).firstElementChild as HTMLElement).style.width).toBe('50%');
    expect(root.querySelector('.bf-big .bf-muted')!.textContent).toBe(formatLabel(labels.timeLeft, { minutes: 1 }));
  });

  it('updates in place: the same nodes survive a progress tick, and done folders turn green', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 1000, steps: steps(), plan, progress: progress(10, 5 * MB, 'api', 'api/a.ts') });
    const table = root.querySelector('.bf-folders tbody')!;
    const firstRow = table.firstElementChild;
    const strip = root.querySelector('.bf-steps li');
    const facts = root.querySelector('.bf-facts b');
    const barNode = bar(root);
    update({ title: 'p', elapsedMs: 2000, steps: steps(), plan, progress: progress(40, 20 * MB, 'api', 'api/b.ts') });
    expect(table.firstElementChild).toBe(firstRow);
    expect(root.querySelector('.bf-steps li')).toBe(strip);
    expect(root.querySelector('.bf-facts b')).toBe(facts);
    expect(bar(root)).toBe(barNode);
    expect(firstRow!.className).toBe('bf-folder-done');
    expect(table.lastElementChild!.className).toBe('');
    expect(root.querySelector('.bf-now-path')!.textContent).toBe('api/b.ts');
    expect(facts!.textContent).toBe('40');
  });

  it('lists the first 4 names not read, then "and N more", all names inside', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 0, steps: steps(), plan });
    const details = root.querySelector<HTMLDetailsElement>('details')!;
    expect(details.hidden).toBe(false);
    expect(NOT_READ_NAMES_SHOWN).toBe(4);
    expect(details.querySelector('summary')!.textContent).toBe('Not read: node_modules, .git, dist, .next and 2 more');
    expect(details.textContent).toContain('.wrangler');
    expect(details.textContent).toContain('coverage');
  });

  it('with 4 or fewer names there is no "and N more", and with none the line is hidden', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 0, steps: steps(), plan: { ...plan, skipped: ['node_modules', '.git'] } });
    expect(root.querySelector('summary')!.textContent).toBe('Not read: node_modules, .git');
    update({ title: 'p', elapsedMs: 0, steps: steps(), plan: { ...plan, skipped: [] } });
    expect(root.querySelector<HTMLElement>('details')!.hidden).toBe(true);
  });

  it('before the plan arrives it shows the steps only: no facts, folders or "Now"', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 0, steps: steps() });
    expect(root.querySelector<HTMLElement>('.bf-facts')!.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>('.bf-folders')!.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>('.bf-now')!.hidden).toBe(true);
    expect(bar(root).getAttribute('aria-valuenow')).toBe('0');
  });
});
