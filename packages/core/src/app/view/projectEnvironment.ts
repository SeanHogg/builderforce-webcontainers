/**
 * `projectEnvironment(snapshot)`: the ONE projection of an application's environment — its services in display
 * order with state, what each waits for, the dependency edges, issues and freshness. A pure function over plain
 * data, so the launcher page, the web frontend and a container target all draw the same picture.
 */
import { containerLimitsOf, readinessOf, roleOf, type ServiceSpec } from '../spec.js';
import { isFinishedTask, orderServices } from './serviceOrder.js';
import type { EnvironmentEdge, EnvironmentSnapshot, EnvironmentView, ServiceStateInput, ServiceView } from './types.js';

export interface ProjectOptions {
  /**
   * `grouped` (default): tasks, databases, then long-running services, the spec's order inside each (`orderServices`).
   * `given`: the order `snapshot.services` lists them in (a runtime's start order), the spec's own for any it omits.
   * Only services of the spec are listed either way: in `given`, an id in `snapshot.services` that the spec does not
   * list is dropped (the view is the spec's services, not whatever a surface reports).
   */
  ordering?: 'grouped' | 'given';
}

function viewOf(spec: ServiceSpec, reported: ServiceStateInput | undefined, known: ReadonlySet<string>, oneShot: boolean): ServiceView {
  const port = reported?.port ?? spec.port;
  const exitCode = reported?.exitCode;
  const state = reported?.state ?? 'discovered';
  return {
    id: spec.id,
    type: spec.type,
    role: roleOf(spec),
    runtime: reported?.runtime ?? spec.runtime,
    state,
    oneShot,
    finished: isFinishedTask({ id: spec.id, state, ...(exitCode !== undefined ? { exitCode } : {}) }, oneShot ? new Set([spec.id]) : new Set()),
    ...(port !== undefined ? { port } : {}),
    ...(reported?.url !== undefined ? { url: reported.url } : {}),
    restarts: reported?.restarts ?? 0,
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(reported?.lastError ? { lastError: reported.lastError } : {}),
    ...(reported?.resources ? { resources: reported.resources } : {}),
    ...(spec.container?.image ? { image: spec.container.image } : {}),
    ...(spec.container ? { limits: containerLimitsOf(spec.container) } : {}),
    dependsOn: [...new Set(spec.dependsOn ?? [])].filter((id) => known.has(id)),
    waitingOn: [],
  };
}

/** A service other services may start after: up, or a one-off that finished. */
const isReady = (view: ServiceView, oneShotIds: ReadonlySet<string>): boolean => view.state === 'running' || view.state === 'ready' || isFinishedTask(view, oneShotIds);

export function projectEnvironment(snapshot: EnvironmentSnapshot, options: ProjectOptions = {}): EnvironmentView {
  const specs = snapshot.spec.services;
  const specIds = specs.map((service) => service.id);
  const known = new Set(specIds);
  const reportedById = new Map(snapshot.services.map((service) => [service.id, service]));
  const oneShotIds = new Set(specs.filter((service) => readinessOf(service).kind === 'exit-zero').map((service) => service.id));

  const bySpecOrder = specs.map((service) => viewOf(service, reportedById.get(service.id), known, oneShotIds.has(service.id)));
  const byId = new Map(bySpecOrder.map((view) => [view.id, view]));
  for (const view of bySpecOrder) view.waitingOn = view.dependsOn.filter((id) => !isReady(byId.get(id)!, oneShotIds));

  const given = snapshot.services.map((service) => service.id).filter((id) => known.has(id));
  const givenFirst = [...new Set([...given, ...specIds])].map((id) => byId.get(id)!);
  const services = options.ordering === 'given' ? givenFirst : orderServices(bySpecOrder, oneShotIds, specIds);

  const edges: EnvironmentEdge[] = services.flatMap((view) => view.dependsOn.map((from) => ({ from, to: view.id })));
  return {
    id: snapshot.id,
    name: snapshot.name,
    environment: snapshot.environment ?? null,
    tier: snapshot.tier ?? null,
    services,
    edges,
    issues: [...(snapshot.issues ?? [])],
    freshness: { updatedAt: snapshot.updatedAt },
  };
}
