/**
 * The launch's own log lines (fake clock) and the "Launch timings" section of the diagnostics.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import { createLaunchLog, LAUNCH_LOG_ID, SCAN_LOG_INTERVAL_MS } from '../../src/launcher/page/launchLog.js';
import type { FilesPlan, LaunchStep } from '../../src/launcher/page/launchProgress.js';
import { buildDiagnosticsReport } from '../../src/launcher/page/diagnosticsReport.js';

const MB = 1024 * 1024;
const plan: FilesPlan = {
  root: '/app',
  totalFiles: 16171,
  totalBytes: 159 * MB,
  folders: Array.from({ length: 11 }, (_, i) => ({ path: `f${i}`, files: 1, bytes: 1, usedBy: [] })),
  skipped: [],
};
const step = (id: LaunchStep['id'], state: LaunchStep['state']): LaunchStep => ({ id, state });

function make() {
  let clock = 0;
  const lines: string[] = [];
  const log = createLaunchLog({ labels, now: () => clock, write: (text) => lines.push(text) });
  return { log, lines, at: (ms: number) => void (clock = ms) };
}

describe('launchLog', () => {
  it('regression: the plan line carries the totals, stamped m:ss', () => {
    const { log, lines, at } = make();
    at(5000);
    log.plan(plan);
    // regression: one byte format (2026-12-16): `{size}` is formatBytes output.
    expect(lines).toEqual(['0:05 plan: 16,171 files, 159.0 MB in 11 folders'.replace('16,171', new Intl.NumberFormat(undefined).format(16171))]);
  });

  it('regression: read progress logs every 10%, once per milestone, with a jump giving one line', () => {
    const { log, lines, at } = make();
    log.plan(plan);
    lines.length = 0;
    at(1000);
    log.progress(plan, { files: 100, bytes: 5 * MB, folder: 'api', path: 'api/a' });
    expect(lines).toHaveLength(0);
    log.progress(plan, { files: 6468, bytes: 63 * MB, folder: 'api', path: 'api/a' });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('read 30%');
    expect(lines[0]).toContain('63.0 MB'); // regression: one byte format (2026-12-16)
    expect(lines[0]).toContain('now api/');
    log.progress(plan, { files: 6500, bytes: 63.5 * MB, folder: 'api', path: 'api/b' });
    expect(lines).toHaveLength(1);
    log.progress(plan, { files: 7000, bytes: 70 * MB, folder: '', path: 'x' });
    expect(lines[1]).toContain('read 40%');
    expect(lines[1]).toContain(`now ${labels.folderRoot}`);
  });

  it('logs the end of the read and each step change, with durations', () => {
    const { log, lines, at } = make();
    log.steps([step('files', 'active'), step('tasks', 'pending')]);
    expect(lines).toEqual(['0:00 step Read project files started']);
    at(83_000);
    log.filesRead();
    log.steps([step('files', 'done'), step('tasks', 'active')]);
    expect(lines).toContain('1:23 files read in 1:23');
    expect(lines).toContain('1:23 step Read project files done in 1:23');
    expect(lines).toContain('1:23 step Install and prepare started');
    log.steps([step('files', 'done'), step('tasks', 'active')]);
    expect(lines).toHaveLength(4);
  });

  it('regression: scan lines are throttled to one per 5 s', () => {
    const { log, lines, at } = make();
    log.scan({ files: 4210, bytes: 1, folder: 'frontend' });
    at(SCAN_LOG_INTERVAL_MS - 1);
    log.scan({ files: 5000, bytes: 1, folder: 'frontend' });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('scanning:');
    expect(lines[0]).toContain('now frontend/');
    at(SCAN_LOG_INTERVAL_MS);
    log.scan({ files: 6000, bytes: 1, folder: 'api' });
    expect(lines).toHaveLength(2);
  });

  it('the end of the launch is logged once, in words', () => {
    const { log, lines } = make();
    log.end('failed');
    log.end('page');
    expect(lines).toEqual([`0:00 launch ended: ${labels.loadingFailed}`]);
  });

  it('keeps timings: plan totals, each step start and duration, the total', () => {
    const { log, at } = make();
    log.plan(plan);
    log.steps([step('files', 'active')]);
    at(10_000);
    log.steps([step('files', 'done'), step('build', 'active')]);
    at(20_000);
    log.end('no-page');
    expect(log.timings()).toEqual({
      plan: { files: 16171, bytes: 159 * MB, folders: 11 },
      steps: [
        { id: 'files', startMs: 0, durationMs: 10_000 },
        { id: 'build', startMs: 10_000 },
      ],
      totalMs: 20_000,
    });
  });

  it('regression: a one-shot that exits 0 logs "<service> finished" once', () => {
    const { log, lines, at } = make();
    at(3000);
    log.services([{ id: 'install-api', oneShot: true, state: 'stopped', exitCode: 1 }]);
    expect(lines).toEqual([]);
    log.services([{ id: 'install-api', oneShot: true, state: 'stopped', exitCode: 0 }]);
    log.services([{ id: 'install-api', oneShot: true, state: 'stopped', exitCode: 0 }]);
    expect(lines).toEqual(['0:03 install-api finished']);
    expect(log.timings().services).toEqual([{ id: 'install-api', event: 'finished', atMs: 3000 }]);
  });

  it('regression: a service logs "<service> ready (port N)" once, without a port just "ready"', () => {
    const { log, lines, at } = make();
    log.services([{ id: 'api', oneShot: false, state: 'starting', port: 8787 }]);
    expect(lines).toEqual([]);
    at(12_000);
    log.services([{ id: 'api', oneShot: false, state: 'running', port: 8787 }, { id: 'db', oneShot: false, state: 'running' }]);
    log.services([{ id: 'api', oneShot: false, state: 'running', port: 8787 }]);
    expect(lines).toEqual(['0:12 api ready (port 8787)', '0:12 db ready']);
  });

  it('writes under the id the log panel and diagnostics print as [launcher]', () => {
    expect(LAUNCH_LOG_ID).toBe('launcher');
  });
});

describe('diagnostics: Launch timings', () => {
  const base = {
    now: new Date('2026-12-06T00:00:00Z'),
    pageUrl: 'https://x/',
    userAgent: 'ua',
    header: null,
    status: { text: 'busy', tone: 'busy' as const },
    services: [],
    problems: [],
    logs: { lines: [], dropped: 0 },
  };

  it('regression: the report has a "Launch timings" section: plan totals, each step start and duration', () => {
    const report = buildDiagnosticsReport({
      ...base,
      timings: { plan: { files: 100, bytes: 20 * MB, folders: 3 }, steps: [{ id: 'files', startMs: 0, durationMs: 83_000 }, { id: 'build', startMs: 83_000 }], totalMs: 90_000 },
    });
    expect(report).toContain('## Launch timings');
    expect(report).toContain('Plan: 100 files, 20.0 MB, 3 folders'); // regression: one byte format (2026-12-16)
    expect(report).toContain('- files: start 0:00, took 1:23');
    expect(report).toContain('- build: start 1:23, running');
    expect(report).toContain('Total: 1:30');
  });

  it('regression: the report lists each service\'s ready or finished time', () => {
    const report = buildDiagnosticsReport({
      ...base,
      timings: { steps: [], services: [{ id: 'install-api', event: 'finished', atMs: 5000 }, { id: 'web', event: 'ready', atMs: 65_000 }] },
    });
    expect(report).toContain('- service install-api: finished at 0:05');
    expect(report).toContain('- service web: ready at 1:05');
  });

  it('without timings there is no such section', () => {
    expect(buildDiagnosticsReport(base)).not.toContain('Launch timings');
  });

  it('regression: launcher lines in the log show as [launcher] in the report', () => {
    const report = buildDiagnosticsReport({ ...base, logs: { lines: [{ serviceId: LAUNCH_LOG_ID, source: 'runtime', text: '0:05 plan: 1 files' }], dropped: 0 } });
    expect(report).toContain('[launcher] (runtime) 0:05 plan: 1 files');
  });
});
