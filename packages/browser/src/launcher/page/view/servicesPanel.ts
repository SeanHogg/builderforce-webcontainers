/**
 * The services list: one card per service (`serviceCard.ts`), ordered tasks, databases, then long-running
 * services (`serviceOrder.ts`), filtered to the running ones or all (`serviceFilter.ts`; the choice lasts for
 * the page session), with a note counting what the filter hides, and a "Hide finished" toggle for completed
 * tasks (never stored). A previewable card switches the preview.
 */
import type { ServiceSnapshot } from '../../../app/types.js';
import { formatLabel, type LauncherLabels } from '../../labels.js';
import { isPreviewable } from '../previewTarget.js';
import { filterServices, readServiceFilter, writeServiceFilter, type ServiceFilter } from '../serviceFilter.js';
import type { PlannedService } from '../launchProgress.js';
import { isFinishedTask, orderServices } from '../serviceOrder.js';
import { el, replaceChildren } from './dom.js';
import { createPlannedServiceItem } from './plannedServiceItem.js';
import { createServiceCard } from './serviceCard.js';

export interface ServicesPanelActions {
  restart(serviceId: string): void;
  showLogs(serviceId: string): void;
}

export interface ServicesPanelOptions extends ServicesPanelActions {
  /** Show `serviceId` in the preview. */
  select(serviceId: string): void;
}

const sessionStore = () => (typeof sessionStorage === 'undefined' ? undefined : sessionStorage);

export function createServicesPanel(labels: LauncherLabels, actions: ServicesPanelOptions) {
  let filter: ServiceFilter = readServiceFilter(sessionStore);
  let shown: readonly ServiceSnapshot[] = [];
  let previewId: string | undefined;
  let started = false;
  // What the manifest declares, listed until the runtime reports a service of the same id (then the real card replaces it).
  let planned: readonly PlannedService[] = [];
  let filesLoading = false;

  const filterButton = (value: ServiceFilter) => {
    const button = el('button', { className: 'bf-button bf-button-quiet bf-segment', attrs: { type: 'button', 'data-focus': `filter:${value}` } });
    button.addEventListener('click', () => setFilter(value));
    return button;
  };
  const runningButton = filterButton('running');
  const allButton = filterButton('all');
  // "Hide finished": off at every launch, nothing stored (a view toggle for this page only).
  let hideFinished = false;
  const hideButton = el('button', { className: 'bf-button bf-button-quiet bf-segment', attrs: { type: 'button', 'data-focus': 'filter:hide-finished' } });
  hideButton.addEventListener('click', () => {
    hideFinished = !hideFinished;
    draw();
  });
  const list = el('ul', { className: 'bf-services' });
  const hiddenText = el('span');
  const showAll = el('button', { className: 'bf-button bf-button-quiet', attrs: { type: 'button', 'data-focus': 'filter:show-all' }, text: labels.servicesShowAll });
  showAll.addEventListener('click', () => setFilter('all'));
  const hiddenNote = el('p', { className: 'bf-note bf-services-hidden', attrs: { hidden: '' } }, [hiddenText, showAll]);
  const root = el('section', { className: 'bf-panel', attrs: { 'aria-label': labels.services } }, [
    el('div', { className: 'bf-panel-head' }, [
      el('h2', { text: labels.services }),
      el('div', { className: 'bf-segmented', attrs: { role: 'group', 'aria-label': labels.servicesFilter } }, [runningButton, allButton, hideButton]),
    ]),
    list,
    hiddenNote,
  ]);

  function setFilter(next: ServiceFilter): void {
    filter = next;
    writeServiceFilter(sessionStore, next);
    draw();
  }

  /** The focused control's `data-focus` key, when focus is inside this panel. */
  function focusedKey(): string | null {
    const active = typeof document === 'undefined' ? null : document.activeElement;
    return active && root.contains(active) ? active.getAttribute('data-focus') : null;
  }

  function refocus(key: string | null): void {
    if (!key) return;
    const target = Array.from(root.querySelectorAll<HTMLElement>('[data-focus]')).find((node) => node.getAttribute('data-focus') === key && !node.closest('[hidden]'));
    // Gone ("Show all" hides itself once pressed; a card the filter now hides, or a service that left): focus moves
    // to the filter that is on — never lost to the page.
    (target ?? (filter === 'all' ? allButton : runningButton)).focus();
  }

  function draw(): void {
    const key = focusedKey();
    runningButton.textContent = labels.servicesFilterRunning;
    const pending = planned.filter((entry) => !shown.some((service) => service.id === entry.id));
    allButton.textContent = formatLabel(labels.servicesFilterAll, { count: shown.length + pending.length });
    runningButton.setAttribute('aria-pressed', String(filter === 'running'));
    allButton.setAttribute('aria-pressed', String(filter === 'all'));

    const oneShotIds = new Set(planned.filter((entry) => entry.oneShot).map((entry) => entry.id));
    const finished = shown.filter((service) => isFinishedTask(service, oneShotIds));
    hideButton.textContent = formatLabel(labels.hideFinished, { count: finished.length });
    hideButton.setAttribute('aria-pressed', String(hideFinished));
    hideButton.hidden = finished.length === 0 && !hideFinished;
    const { shown: visible, hidden } = filterServices(hideFinished ? shown.filter((service) => !finished.includes(service)) : shown, filter);
    const card = (service: ServiceSnapshot) =>
      createServiceCard(service, {
        labels,
        previewing: service.id === previewId,
        ...(isPreviewable(service) ? { select: () => actions.select(service.id) } : {}),
        restart: () => actions.restart(service.id),
        showLogs: () => actions.showLogs(service.id),
      });
    const empty = !started ? labels.notStarted : shown.length === 0 ? labels.noServices : labels.noRunningServices;
    // The runtime's services and the ones still planned, in ONE order: tasks, databases, then long-running services.
    const entries = [
      ...visible.map((service) => ({ id: service.id, type: service.type, node: () => card(service) })),
      ...pending.map((entry) => ({ id: entry.id, type: entry.type, node: () => createPlannedServiceItem(entry, labels, filesLoading) })),
    ];
    const items = orderServices(entries, oneShotIds, planned.map((entry) => entry.id)).map((entry) => entry.node());
    replaceChildren(list, items.length > 0 ? items : [el('li', { className: 'bf-empty', text: empty })]);
    hiddenText.textContent = formatLabel(labels.servicesHidden, { count: hidden.length });
    hiddenNote.hidden = hidden.length === 0;
    refocus(key);
  }

  draw();

  return {
    root,
    /** The services as last rendered (every one, whatever the filter shows). */
    current(): readonly ServiceSnapshot[] {
      return shown;
    },
    /** The manifest's services, listed before the runtime reports them; `filesLoading` says what the unblocked ones wait for. */
    setPlanned(entries: readonly PlannedService[], loadingFiles: boolean): void {
      planned = entries;
      filesLoading = loadingFiles;
      draw();
    },
    /** Render `services`, marking `preview` (the service the preview shows). */
    render(services: readonly ServiceSnapshot[], preview?: string): void {
      started = true;
      shown = [...services];
      previewId = preview;
      draw();
    },
  };
}

export type ServicesPanel = ReturnType<typeof createServicesPanel>;
