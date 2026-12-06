// @vitest-environment jsdom
/** The services table the loading panel shows after the files step: one row per service, updated in place. */
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import type { ServiceStepRow } from '../../src/launcher/page/serviceStepRows.js';
import { createServiceStepSection } from '../../src/launcher/page/view/serviceStepSection.js';

const row = (extra: Partial<ServiceStepRow> & { id: string }): ServiceStepRow => ({ state: 'discovered', oneShot: true, restarts: 0, ...extra });

afterEach(() => document.body.replaceChildren());

function mount() {
  const section = createServiceStepSection(labels);
  document.body.append(section.root);
  return section;
}
const rowOf = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>(`tr[data-service="${id}"]`)!;

describe('serviceStepSection', () => {
  it('renders one row per service with its state word, time and last line in the title', () => {
    const { root, update } = mount();
    update([
      row({ id: 'install-web', state: 'starting', elapsedMs: 65_000, lastLine: 'added 10 packages' }),
      row({ id: 'migrate', state: 'stopped', exitCode: 0, elapsedMs: 3000 }),
      row({ id: 'api', state: 'running', oneShot: false }),
    ]);
    expect(root.classList.contains('bf-step-services')).toBe(true);
    expect(root.hidden).toBe(false);
    expect(root.getAttribute('aria-label')).toBe(labels.serviceStepTable);
    expect(Array.from(root.querySelectorAll('tbody tr')).map((tr) => tr.getAttribute('data-service'))).toEqual(['install-web', 'migrate', 'api']);
    const install = rowOf(root, 'install-web');
    expect(install.getAttribute('data-state')).toBe('starting');
    expect(install.children[1]!.textContent).toBe(labels.stateStarting);
    expect(install.getAttribute('data-outcome')).toBe('active');
    expect(install.children[2]!.textContent).toBe('1:05');
    expect(install.children[3]!.textContent).toBe('added 10 packages');
    expect((install.children[3] as HTMLElement).title).toBe('added 10 packages');
    expect(rowOf(root, 'migrate').children[1]!.textContent).toBe(labels.serviceFinished);
    expect(rowOf(root, 'api').children[1]!.textContent).toBe(labels.stateRunning);
    expect(rowOf(root, 'api').getAttribute('data-outcome')).toBe('ok');
    expect(rowOf(root, 'migrate').getAttribute('data-outcome')).toBe('ok');
  });

  it('updates in place: the same row elements survive a second update with the same ids', () => {
    const { root, update } = mount();
    update([row({ id: 'a' }), row({ id: 'b' })]);
    const first = rowOf(root, 'a');
    update([row({ id: 'a', state: 'stopped', exitCode: 0, elapsedMs: 1000 }), row({ id: 'b', state: 'preparing' })]);
    expect(rowOf(root, 'a')).toBe(first);
    expect(first.children[1]!.textContent).toBe(labels.serviceFinished);
    expect(rowOf(root, 'b').children[1]!.textContent).toBe(labels.statePreparing);
  });

  it('shows the restart count beside the state when above zero', () => {
    const { root, update } = mount();
    update([row({ id: 'web', state: 'starting', oneShot: false, restarts: 3 })]);
    expect(rowOf(root, 'web').children[1]!.textContent).toContain('restarted 3×');
    update([row({ id: 'web', state: 'starting', oneShot: false, restarts: 0 })]);
    expect(rowOf(root, 'web').children[1]!.textContent).toBe(labels.stateStarting);
  });

  it('hides itself with no rows, and a failed one-shot says failed', () => {
    const { root, update } = mount();
    update([]);
    expect(root.hidden).toBe(true);
    update([row({ id: 'm', state: 'stopped', exitCode: 2 })]);
    expect(root.hidden).toBe(false);
    expect(rowOf(root, 'm').children[1]!.textContent).toBe(labels.stateFailed);
    expect(rowOf(root, 'm').getAttribute('data-outcome')).toBe('failed');
    update([row({ id: 'd' })]);
    expect(rowOf(root, 'd').children[1]!.textContent).toBe(labels.stateDiscovered);
    expect(rowOf(root, 'd').getAttribute('data-outcome')).toBe('waiting');
  });
});
