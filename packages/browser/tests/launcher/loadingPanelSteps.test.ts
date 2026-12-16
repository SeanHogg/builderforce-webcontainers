// @vitest-environment jsdom
/** The loading panel's centre follows the headline step: files while reading, the step's services after. */
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import type { FilesPlan, FilesProgress, LaunchStep } from '../../src/launcher/page/launchProgress.js';
import type { ServiceStepRow } from '../../src/launcher/page/serviceStepRows.js';
import { createLoadingPanel } from '../../src/launcher/page/view/loadingPanel.js';

const MB = 1024 * 1024;
const plan: FilesPlan = { root: '/app', totalFiles: 16_171, totalBytes: 159 * MB, folders: [{ path: 'web', files: 16_171, bytes: 159 * MB, usedBy: ['web'] }], skipped: ['node_modules'] };
const progress: FilesProgress = { files: 16_171, bytes: 159 * MB, folder: 'web', path: 'web/a.ts' };
const stepsAt = (active: 'files' | 'tasks'): LaunchStep[] => [
  { id: 'files', state: active === 'files' ? 'active' : 'done' },
  { id: 'tasks', state: active === 'tasks' ? 'active' : 'pending' },
  { id: 'build', state: 'pending' },
  { id: 'start', state: 'pending' },
];
const rows: ServiceStepRow[] = [
  { id: 'install-web', state: 'stopped', oneShot: true, restarts: 0, exitCode: 0 },
  { id: 'install-api', state: 'starting', oneShot: true, restarts: 0 },
];

afterEach(() => document.body.replaceChildren());

function mount() {
  const panel = createLoadingPanel(labels);
  document.body.append(panel.root);
  return panel;
}

describe('loadingPanel by step', () => {
  it('regression: on the files step the files section is visible and the services table hidden', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 0, steps: stepsAt('files'), plan, progress, serviceRows: rows });
    expect(root.querySelector<HTMLElement>('.bf-files')!.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>('.bf-step-services')!.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>('.bf-files-summary')!.hidden).toBe(true);
  });

  it('regression: on the tasks step the services show under a one-line summary of the read', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 0, steps: stepsAt('tasks'), plan, progress, filesDone: true, serviceRows: rows });
    expect(root.querySelector<HTMLElement>('.bf-files')!.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>('.bf-step-services')!.hidden).toBe(false);
    expect(root.querySelectorAll('.bf-step-services tbody tr')).toHaveLength(2);
    const summary = root.querySelector<HTMLElement>('.bf-files-summary')!;
    expect(summary.hidden).toBe(false);
    // regression: one byte format (2026-12-16): `{size}` is formatBytes output.
    expect(summary.textContent).toMatch(/^16.171 files · 159\.0 MB read$/);
    expect(root.querySelector('.bf-big strong')!.textContent).toBe(labels.stepTasksActive);
  });

  it('regression: after the files step the bar shows the share of settled services and is named for the step', () => {
    const { root, update } = mount();
    update({ title: 'p', elapsedMs: 0, steps: stepsAt('tasks'), plan, progress, filesDone: true, serviceRows: rows });
    const bar = root.querySelector<HTMLElement>('[role=progressbar]')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('50');
    expect(bar.getAttribute('aria-label')).toBe(labels.stepTasks);
  });
});
