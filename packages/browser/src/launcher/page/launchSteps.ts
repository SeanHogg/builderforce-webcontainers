/**
 * The launch before any service serves: the services the manifest plans, and the steps the loading panel shows
 * (`launchProgress.ts`) — pure, so each rule is tested without a browser. Everything comes from the spec the
 * manifest produced and the runtime's service states: no service is named here.
 */
import { readinessOf, roleOf, type ApplicationSpec, type ServiceState } from '@seanhogg/builderforce-webcontainers-core/app';
import { formatLabel, type LauncherLabels } from '../labels.js';
import type { FilesPlan, FilesProgress, LaunchStep, PlannedService } from './launchProgress.js';
import { formatCount as count } from './loadingMath.js';

/** The manifest's services as the launch plans them, in manifest order (the spec is the one derivation of them, databases included). */
export function plannedServicesOf(spec: ApplicationSpec): PlannedService[] {
  return spec.services.map((service) => {
    const readiness = readinessOf(service);
    return {
      id: service.id,
      type: service.type,
      ...(service.type === 'application' ? { role: roleOf(service) } : {}),
      ...(service.port !== undefined ? { port: service.port } : {}),
      ...(readiness.kind === 'http' ? { healthPath: readiness.path } : {}),
      oneShot: readiness.kind === 'exit-zero',
      dependsOn: [...(service.dependsOn ?? [])],
    };
  });
}

/** A service as the steps read it: the runtime's state for it (`discovered` before it reports), and whether it runs to completion. */
export interface StepService {
  id: string;
  state: ServiceState;
  oneShot: boolean;
}

export interface LaunchStepsInput {
  plan?: FilesPlan;
  progress?: FilesProgress;
  filesDone: boolean;
  services: readonly StepService[];
  /** The start step's detail templates. */
  labels: Pick<LauncherLabels, 'startRunning' | 'startRunningStarting'>;
}

/** The state the runtime gives a service while it builds (`preparing`: its install and bundle, before it starts). */
const BUILDING: ReadonlySet<ServiceState> = new Set(['preparing']);
/** States of a service that is on its way up or up. */
export const UNDER_WAY: ReadonlySet<ServiceState> = new Set(['preparing', 'starting', 'ready', 'running']);
/** States of a service the runtime has not got to yet. */
const NOT_REACHED: ReadonlySet<ServiceState> = new Set(['discovered', 'preparing']);

type StepState = LaunchStep['state'];

/** failed when any of `services` failed, else done / active / pending by `done` and `active`. */
function stateOf(services: readonly StepService[], started: boolean, done: boolean, active: boolean): StepState {
  if (services.some((service) => service.state === 'failed')) return 'failed';
  if (done) return 'done';
  return started && active ? 'active' : 'pending';
}

/**
 * The steps in order: `files` (active until the snapshot has arrived), `tasks` (the one-shot services: installs, migrations;
 * omitted when there are none), `build` (while a service is `preparing`) and `start` (the long-running services, done
 * when every one is `running`). A step with nothing to wait for on is `pending` until the one before it has finished.
 */
export function launchStepsOf(input: LaunchStepsInput): LaunchStep[] {
  const { plan, progress, filesDone, services } = input;
  const tasks = services.filter((service) => service.oneShot);
  const running = services.filter((service) => !service.oneShot);
  const steps: LaunchStep[] = [];

  const read = progress?.files ?? 0;
  steps.push({ id: 'files', state: filesDone ? 'done' : 'active', ...(plan ? { detail: `${count(filesDone ? Math.max(read, plan.totalFiles) : read)} / ${count(plan.totalFiles)}` } : {}) });

  if (tasks.length > 0) {
    const done = tasks.every((service) => service.state === 'stopped');
    steps.push({ id: 'tasks', state: stateOf(tasks, filesDone, done, tasks.some((service) => UNDER_WAY.has(service.state))), detail: tasks.map((service) => service.id).join(', ') });
  }

  const building = services.some((service) => BUILDING.has(service.state));
  const built = services.length > 0 && !services.some((service) => NOT_REACHED.has(service.state));
  steps.push({ id: 'build', state: stateOf([], filesDone, filesDone && built, building) });

  if (running.length > 0) {
    const notUp = running.filter((service) => service.state !== 'running');
    const up = notUp.length === 0;
    const text = input.labels;
    const values = { ready: running.length - notUp.length, total: running.length, ids: notUp.map((service) => service.id).join(', ') };
    steps.push({
      id: 'start',
      state: stateOf(running, filesDone, up, running.some((service) => UNDER_WAY.has(service.state) && !BUILDING.has(service.state))),
      detail: formatLabel(up ? text.startRunning : text.startRunningStarting, values),
    });
  }
  return steps;
}
