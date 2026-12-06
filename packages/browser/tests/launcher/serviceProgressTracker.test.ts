/** The services table's times and output lines: restart, settle, failed, and the line extraction. */
import { describe, expect, it } from 'vitest';
import type { ServiceSnapshot } from '../../src/app/types.js';
import type { PlannedService } from '../../src/launcher/page/launchProgress.js';
import { createServiceProgressTracker, lastLineOf, MAX_LINE_CHARS } from '../../src/launcher/page/serviceProgressTracker.js';

const planned: PlannedService[] = [
  { id: 'install', type: 'application', oneShot: true, dependsOn: [] },
  { id: 'web', type: 'application', role: 'frontend', oneShot: false, dependsOn: [] },
];
const snap = (id: string, state: ServiceSnapshot['state'], extra: Partial<ServiceSnapshot> = {}): ServiceSnapshot => ({ id, type: 'application', runtime: 'node', role: 'backend', state, restarts: 0, ...extra }) as ServiceSnapshot;

function setup() {
  let clock = 0;
  const tracker = createServiceProgressTracker({ now: () => clock, planned });
  return { tracker, at: (ms: number) => void (clock = ms) };
}

describe('lastLineOf', () => {
  it('is the last non-blank line, trimmed, with ANSI escapes stripped', () => {
    expect(lastLineOf('a\nb\n\n  \n')).toBe('b');
    expect(lastLineOf('x\r\ny\r\n')).toBe('y');
    expect(lastLineOf('\u001b[31mred\u001b[0m\n')).toBe('red');
    expect(lastLineOf('first\n\u001b[0m\n')).toBe('first');
    expect(lastLineOf('\n  \n')).toBeUndefined();
    expect(lastLineOf('')).toBeUndefined();
  });

  it('regression: a very long single line is capped with an ellipsis', () => {
    const line = lastLineOf('x'.repeat(5000)) as string;
    expect(line).toBe(`${'x'.repeat(MAX_LINE_CHARS)}…`);
  });

  it('regression: a multi-MB chunk gives its last line', () => {
    const chunk = `${'filler line\n'.repeat(300_000)}the end\n`;
    expect(chunk.length).toBeGreaterThan(3_000_000);
    expect(lastLineOf(chunk)).toBe('the end');
  });
});

describe('createServiceProgressTracker', () => {
  it('regression: elapsed counts from first under way and freezes at settle', () => {
    const { tracker, at } = setup();
    at(1000);
    tracker.observe([snap('install', 'starting')]);
    expect(tracker.rowsFor('tasks', 4000)[0]!.elapsedMs).toBe(3000);
    at(5000);
    tracker.observe([snap('install', 'stopped', { exitCode: 0 })]);
    expect(tracker.rowsFor('tasks', 99_000)[0]!.elapsedMs).toBe(4000);
  });

  it('regression: a failed service clock is frozen at the failure', () => {
    const { tracker, at } = setup();
    at(1000);
    tracker.observe([snap('web', 'starting')]);
    at(3000);
    tracker.observe([snap('web', 'failed')]);
    expect(tracker.rowsFor('start', 50_000)[0]!.elapsedMs).toBe(2000);
  });

  it('regression: after a restart the time counts from the new start', () => {
    const { tracker, at } = setup();
    at(1000);
    tracker.observe([snap('web', 'starting')]);
    at(2000);
    tracker.observe([snap('web', 'running')]);
    expect(tracker.rowsFor('start', 9000)[0]!.elapsedMs).toBe(1000);
    at(10_000);
    tracker.observe([snap('web', 'starting', { restarts: 1 })]);
    expect(tracker.rowsFor('start', 12_000)[0]!.elapsedMs).toBe(2000);
    at(13_000);
    tracker.observe([snap('web', 'running', { restarts: 1 })]);
    expect(tracker.rowsFor('start', 99_000)[0]!.elapsedMs).toBe(3000);
  });

  it('output keeps the line and says whether it changed, and lists says which step shows a service', () => {
    const { tracker } = setup();
    expect(tracker.output({ serviceId: 'install', text: 'one\ntwo\n' })).toBe(true);
    expect(tracker.output({ serviceId: 'install', text: 'two' })).toBe(false);
    expect(tracker.output({ serviceId: 'install', text: '\n' })).toBe(false);
    expect(tracker.rowsFor('tasks')[0]!.lastLine).toBe('two');
    expect(tracker.lists('tasks', 'install')).toBe(true);
    expect(tracker.lists('start', 'install')).toBe(false);
    expect(tracker.lists('start', 'web')).toBe(true);
    expect(tracker.lists('files', 'web')).toBe(false);
    expect(tracker.lists('start', 'unknown')).toBe(false);
  });
});
