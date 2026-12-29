/**
 * The launcher page's environment: the services it plans (the manifest's, before the runtime reports them) and the
 * ones the runtime reports, projected by core's `projectEnvironment` — the ONE mapping from the page's state to a
 * `ServiceView` (state, what it waits for, last error). The panel and the diagnostics report both read it.
 */
import { projectEnvironment, type EnvironmentIssue, type EnvironmentView, type ProjectOptions } from '@seanhogg/builderforce-webcontainers-core/app/view';
import type { EnvironmentTier } from '@seanhogg/builderforce-webcontainers-core/manifest';
import type { ServiceRole, ServiceSpec, ServiceType } from '@seanhogg/builderforce-webcontainers-core/app';
import { serviceStateOf } from '../../app/environmentInput.js';
import type { ServiceSnapshot } from '../../app/types.js';
import type { PlannedService } from './launchProgress.js';

export interface LauncherEnvironmentInput {
  planned?: readonly PlannedService[];
  services: readonly ServiceSnapshot[];
  name?: string | null;
  environment?: string | null;
  tier?: EnvironmentTier | null;
  issues?: readonly EnvironmentIssue[];
  /** `Date.now()` of the moment the page's state was read. */
  updatedAt?: number;
}

/**
 * The services as a spec the projection reads: the planned ones in manifest order (a one-shot task has `exit-zero`
 * readiness; the others are long-running), then any the runtime reports that the plan did not list.
 */
function servicesOf(planned: readonly PlannedService[], snapshots: readonly ServiceSnapshot[]): ServiceSpec[] {
  const reported = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot]));
  const fromPlan = planned.map((entry): ServiceSpec => {
    const live = reported.get(entry.id);
    return {
      id: entry.id,
      // A reported service's type (the order's rank) and port (its card) come from the runtime's snapshot only, as
      // before the projection: the plan's port is shown only for a service that has not been reported yet.
      type: live ? live.type : (entry.type as ServiceType),
      runtime: live?.runtime ?? '',
      ...(entry.role ? { role: entry.role as ServiceRole } : {}),
      ...(!live && entry.port !== undefined ? { port: entry.port } : {}),
      ...(live?.container ? { container: live.container } : {}),
      dependsOn: [...entry.dependsOn],
      readiness: entry.oneShot ? { kind: 'exit-zero' } : { kind: 'started' },
    };
  });
  const listed = new Set(planned.map((entry) => entry.id));
  const unplanned = snapshots
    .filter((snapshot) => !listed.has(snapshot.id))
    .map((snapshot): ServiceSpec => ({
      id: snapshot.id,
      type: snapshot.type,
      runtime: snapshot.runtime,
      role: snapshot.role,
      ...(snapshot.port !== undefined ? { port: snapshot.port } : {}),
      ...(snapshot.container ? { container: snapshot.container } : {}),
      readiness: { kind: 'started' },
    }));
  return [...fromPlan, ...unplanned];
}

export function projectLauncherEnvironment(input: LauncherEnvironmentInput, options?: ProjectOptions): EnvironmentView {
  return projectEnvironment(
    {
      id: input.name ?? '',
      name: input.name ?? null,
      environment: input.environment ?? null,
      tier: input.tier ?? null,
      spec: { services: servicesOf(input.planned ?? [], input.services) },
      services: input.services.map(serviceStateOf),
      issues: input.issues ?? [],
      updatedAt: input.updatedAt ?? Date.now(),
    },
    options,
  );
}
