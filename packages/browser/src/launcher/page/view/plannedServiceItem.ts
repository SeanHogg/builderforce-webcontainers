/**
 * One planned service: what the manifest declares, listed before the runtime reports it. It
 * says what the service is and what it waits for ("Waiting for files" while the project is
 * read, "Queued" behind its dependencies). No actions: there is nothing to restart yet.
 */
import { formatLabel, type LauncherLabels } from '../../labels.js';
import type { PlannedService } from '../launchProgress.js';
import { el } from './dom.js';
import { typeText } from './serviceText.js';

export function createPlannedServiceItem(service: PlannedService, labels: LauncherLabels, filesLoading: boolean): HTMLLIElement {
  const waitingForFiles = filesLoading && service.dependsOn.length === 0;
  const kind = [
    service.oneShot ? labels.plannedTask : typeText(labels, service.type),
    service.dependsOn.length > 0 ? formatLabel(labels.plannedAfter, { services: service.dependsOn.join(', ') }) : undefined,
    service.port !== undefined ? `:${service.port}` : undefined,
  ].filter((part): part is string => !!part);
  return el('li', { className: 'bf-service bf-service-planned', attrs: { 'data-state': 'planned', 'data-planned': service.id } }, [
    el('div', { className: 'bf-service-head' }, [
      el('strong', { text: service.id }),
      el('span', { className: 'bf-state bf-state-planned', text: waitingForFiles ? labels.waitingForFiles : labels.queued }),
    ]),
    el('div', { className: 'bf-service-meta' }, [el('span', { text: kind.join(' · ') })]),
  ]);
}
