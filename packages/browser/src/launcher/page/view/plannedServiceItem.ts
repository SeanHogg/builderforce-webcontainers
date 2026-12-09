/**
 * One planned service: what the manifest declares, listed before the runtime reports it. It
 * says what the service is and what it waits for ("Waiting for files" while the project is
 * read, "Queued" behind its dependencies). No actions: there is nothing to restart yet.
 * Reads the environment projection's `ServiceView` (`dependsOn`, `waitingOn`), never its own mapping.
 */
import type { ServiceView } from '@seanhogg/builderforce-webcontainers-core/app/view';
import { formatLabel, type LauncherLabels } from '../../labels.js';
import { el } from './dom.js';
import { typeText } from './serviceText.js';

/**
 * `declaredDependsOn`: the dependencies the manifest names, as written (the projection keeps only those that are
 * services of the plan); "after X" lists them all, an id the plan does not list included.
 */
export function createPlannedServiceItem(service: ServiceView, labels: LauncherLabels, filesLoading: boolean, declaredDependsOn: readonly string[] = service.dependsOn): HTMLLIElement {
  const waitingForFiles = filesLoading && declaredDependsOn.length === 0;
  const kind = [
    service.oneShot ? labels.plannedTask : typeText(labels, service.type),
    declaredDependsOn.length > 0 ? formatLabel(labels.plannedAfter, { services: declaredDependsOn.join(', ') }) : undefined,
    service.port !== undefined ? `:${service.port}` : undefined,
  ].filter((part): part is string => !!part);
  return el('li', { className: 'bf-service bf-service-planned', attrs: { 'data-state': 'planned', 'data-planned': service.id, 'data-waiting-on': service.waitingOn.join(' ') } }, [
    el('div', { className: 'bf-service-head' }, [
      el('strong', { text: service.id }),
      el('span', { className: 'bf-state bf-state-planned', text: waitingForFiles ? labels.waitingForFiles : labels.queued }),
    ]),
    el('div', { className: 'bf-service-meta' }, [el('span', { text: kind.join(' · ') })]),
  ]);
}
