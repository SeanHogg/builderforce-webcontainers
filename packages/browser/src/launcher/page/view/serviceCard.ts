/**
 * One service's card: its state, port, restarts, CPU, memory and last error, with Restart, Stop or Start, and Logs.
 * A previewable card (see `previewTarget.ts`) is also the preview's switch: its head is
 * a toggle button (`aria-pressed`, Enter/Space), and a click anywhere on the card
 * outside its buttons does the same. The action buttons never switch the preview.
 * Every button carries `data-focus` so the panel can put focus back after a re-render.
 * Stop shows while the service is up or on its way, Start while it is stopped or failed; each only when the host
 * passes the action (`stop` / `start`). A never-started (`discovered`) service also offers Start.
 */
import { ACTIVE_STATES } from '@seanhogg/builderforce-webcontainers-core/app';
import type { ServiceErrorView, ServiceView } from '@seanhogg/builderforce-webcontainers-core/app/view';
import { formatLabel, type LauncherLabels } from '../../labels.js';
import { el } from './dom.js';
import { createServiceUsage } from './serviceUsage.js';
import { stateText } from './serviceText.js';

/** What a card draws: a `ServiceView` from the environment projection (`projectLauncherEnvironment`), with its `lastError`. */
export type CardService = Pick<ServiceView, 'id' | 'runtime' | 'state' | 'restarts' | 'port'> & Partial<Pick<ServiceView, 'image' | 'limits' | 'resources'>> & { lastError?: ServiceErrorView };

export interface ServiceCardOptions {
  labels: LauncherLabels;
  /** The preview shows this service. */
  previewing: boolean;
  /** Present when the service is previewable: show it in the preview. */
  select?: () => void;
  restart(): void;
  showLogs(): void;
  /** Present when the host can stop one service (and what depends on it). */
  stop?: () => void;
  /** Present when the host can start one service (after what it depends on). */
  start?: () => void;
}

export function createServiceCard(service: CardService, options: ServiceCardOptions): HTMLLIElement {
  const { labels, previewing, select } = options;
  const lastError = service.lastError;
  const restart = el('button', { className: 'bf-button', attrs: { type: 'button', 'data-focus': `${service.id}:restart` }, text: labels.restart });
  restart.addEventListener('click', () => options.restart());
  const toggle = (action: 'stop' | 'start', run: () => void, text: string) => {
    const button = el('button', { className: 'bf-button', attrs: { type: 'button', 'data-focus': `${service.id}:${action}` }, text });
    button.addEventListener('click', () => run());
    return button;
  };
  const stopButton = options.stop && ACTIVE_STATES.has(service.state) ? toggle('stop', options.stop, labels.stop) : undefined;
  const startButton = options.start && (service.state === 'stopped' || service.state === 'failed' || service.state === 'discovered') ? toggle('start', options.start, labels.start) : undefined;
  const logs = el('button', { className: 'bf-button bf-button-quiet', attrs: { type: 'button', 'data-focus': `${service.id}:logs` }, text: labels.showLogs });
  logs.addEventListener('click', () => options.showLogs());

  const headParts = [
    el('strong', { text: service.id }),
    el('span', { className: 'bf-chip', text: service.runtime }),
    el('span', { className: `bf-state bf-state-${service.state}`, text: stateText(labels, service.state) }),
  ];
  let head: HTMLElement;
  if (select) {
    head = el(
      'button',
      {
        className: 'bf-service-head bf-service-select',
        attrs: { type: 'button', 'aria-pressed': String(previewing), title: formatLabel(labels.previewService, { service: service.id }), 'data-focus': `${service.id}:select` },
      },
      [...headParts, el('span', { className: 'bf-chip bf-preview-mark', text: previewing ? labels.previewing : labels.previewAction })],
    );
    head.addEventListener('click', select);
  } else {
    head = el('div', { className: 'bf-service-head' }, headParts);
  }

  const attrs: Record<string, string> = { 'data-state': service.state };
  if (select) attrs['data-previewable'] = 'true';
  if (previewing) {
    attrs['data-previewing'] = 'true';
    attrs['aria-current'] = 'true';
  }
  const card = el('li', { className: 'bf-service', attrs }, [
    head,
    el('div', { className: 'bf-service-meta' }, [
      service.port !== undefined && el('span', { text: formatLabel(labels.port, { port: service.port }) }),
      el('span', { text: formatLabel(labels.restarts, { count: service.restarts }) }),
      service.image !== undefined && el('span', { text: formatLabel(labels.image, { image: service.image }) }),
      previewing && el('span', { className: 'bf-shown', text: labels.shownInPreview }),
    ]),
    createServiceUsage(service, labels),
    lastError && el('p', { className: 'bf-service-error', text: `${lastError.phase}: ${lastError.message}` }),
    el('div', { className: 'bf-actions' }, [restart, stopButton, startButton, logs]),
  ]);
  // A pointer click on the card's body (not on one of its buttons or links, and not the end of a text selection — copying an
  // error) selects too; keyboard users have the head button.
  if (select) {
    card.addEventListener('click', (event) => {
      const target = event.target as Element | null;
      if (target?.closest('button, a')) return;
      if (typeof getSelection === 'function' && (getSelection()?.toString() ?? '') !== '') return;
      select();
    });
  }
  return card;
}
