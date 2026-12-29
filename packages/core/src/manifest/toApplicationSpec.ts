/**
 * `toApplicationSpec`: one environment of a manifest as the `ApplicationSpec`
 * the application runtime runs. Pure. The environment's overrides apply first,
 * then its tier variables (below each service's own `env`). Each resource the
 * target hosts as a process becomes a service (Postgres → a `database` service
 * on the capability's provider, e.g. PGlite); a resource the target cannot host
 * is a typed decline with the capability's reason, and the app still runs
 * without it. Jobs the target cannot run yet are a warning, not a decline.
 * The produced spec goes through `validateSpec`, whose issues pass through.
 */
import { CONTAINER_RUNTIME, type ReadinessSpec, type ServiceSpec, type ApplicationSpec } from '../app/spec.js';
import { validateSpec } from '../app/validateSpec.js';
import { JOB_CAPABILITIES, resourceCapability } from './capabilities.js';
import { parseDuration } from './duration.js';
import { dedupeIssues, hasErrors, manifestIssue, type ManifestIssue } from './issues.js';
import { isRecord, resolveEnvironment } from './overrides.js';
import { isCommandLineWarning, jobCommandIssues, serviceCommand } from './serviceCommand.js';
import { tierEnv } from './tierEnv.js';
import { resolveStatePolicy, resourcePersistent } from '../capabilities/state.js';
import type { AppManifest, ManifestReadiness, ManifestService, ResolvedEnvironment, ResourceSpec, StateDurability } from './types.js';
import { validateManifest } from './validate.js';

export interface DeclinedResource {
  /** The resource's id, or the service's (a container on a target that runs none). */
  id: string;
  /** Why the target does not host it, from the capability matrix. */
  reason: string;
}

export interface ToApplicationSpecOptions {
  projectId: string;
}

export interface ManifestSpecResult {
  /** Null when any issue is an error. */
  spec: ApplicationSpec | null;
  /** The resolved environment (null for an unknown one). */
  environment: ResolvedEnvironment | null;
  declined: DeclinedResource[];
  issues: ManifestIssue[];
}

/** The port a generated database service listens on by default. */
const DATABASE_PORTS: Readonly<Partial<Record<ResourceSpec['type'], number>>> = { postgres: 5432 };

/** Resources the HOST delivers (vault, AI gateway) — never a process, never a "provisioned by its deployment" decline. */
const HOST_DELIVERED: ReadonlySet<ResourceSpec['type']> = new Set(['connection', 'ai']);

/** `ApplicationSpec` readiness for a manifest readiness. */
export function toReadinessSpec(readiness: ManifestReadiness): ReadinessSpec | undefined {
  const timeoutMs = readiness.timeout === undefined ? undefined : parseDuration(readiness.timeout);
  const timeout = timeoutMs === undefined ? {} : { timeoutMs };
  if ('http' in readiness) return { kind: 'http', path: readiness.http, ...timeout };
  if ('port' in readiness) return { kind: 'port', ...timeout };
  if ('query' in readiness) return { kind: 'query', ...timeout };
  if ('exitZero' in readiness) return { kind: 'exit-zero', ...timeout };
  if ('started' in readiness) return { kind: 'started', ...timeout };
  return undefined;
}

function freePort(preferred: number, taken: Set<number>): number {
  let port = preferred;
  while (taken.has(port)) port++;
  taken.add(port);
  return port;
}

function applicationService(id: string, service: ManifestService, environment: ResolvedEnvironment, databaseIds: ReadonlySet<string>, resources: Record<string, ResourceSpec>, issues: ManifestIssue[]): ServiceSpec {
  const usedDatabases = (service.uses ?? []).flatMap(use => {
    if (databaseIds.has(use)) return [use];
    const resource = resources[use];
    return environment.target === 'browser' && resource?.type === 'queue' && resource.engine === 'redis' && resource.on && databaseIds.has(resource.on) ? [resource.on] : [];
  });
  const dependsOn = [...new Set([...(service.dependsOn ?? []), ...usedDatabases])];
  // Host-delivered uses (`ai`, `connection`) ride on `resourceUses` — the browser seam `serviceEnv` and the port policy read.
  const resourceUses = (service.uses ?? []).flatMap<NonNullable<ServiceSpec['resourceUses']>[number]>((use) => {
    const resource = resources[use];
    if (environment.target === 'browser' && resource?.type === 'queue' && resource.engine === 'redis') return [{ id: use, type: 'queue' }];
    if (environment.target === 'browser' && resource?.type === 'object-storage') {
      return [{ id: use, type: resource.type }];
    }
    if (!resource || !HOST_DELIVERED.has(resource.type)) return [];
    const entry: NonNullable<ServiceSpec['resourceUses']>[number] = { id: use, type: resource.type as 'ai' | 'connection' };
    if (resource.type === 'ai' && resource.models) entry.models = [...resource.models];
    return [entry];
  });
  const readiness = service.readiness ? toReadinessSpec(service.readiness) : service.port === undefined && service.restart === 'always' ? ({ kind: 'started' } as const) : undefined;
  const spec: ServiceSpec = {
    id,
    type: 'application',
    runtime: service.runtime,
    env: { ...tierEnv(service.runtime, environment), ...service.env },
  };
  if (service.role) spec.role = service.role;
  if (service.root) spec.root = service.root;
  if (service.command) Object.assign(spec, serviceCommand(id, { ...service, command: service.command }, environment.target, issues));
  else if (service.args) spec.args = [...service.args];
  if (service.container) spec.container = structuredClone(service.container);
  if (service.port !== undefined) spec.port = service.port;
  if (dependsOn.length > 0) spec.dependsOn = dependsOn;
  if (service.reads && service.reads.length > 0) spec.reads = [...service.reads];
  if (service.preview === true) spec.preview = true;
  if (readiness) spec.readiness = readiness;
  if (service.restart) spec.restartPolicy = service.restart;
  if (resourceUses.length > 0) spec.resourceUses = resourceUses;
  return spec;
}

function databaseService(id: string, resource: ResourceSpec & { type: 'postgres' }, provider: string, port: number, durability: StateDurability): ServiceSpec {
  return {
    id,
    type: 'database',
    runtime: provider,
    port,
    database: { engine: 'postgres', provider, persistent: resourcePersistent(resource.persistent, durability), ...(resource.name ? { name: resource.name } : {}), ...(resource.extensions?.length ? { extensions: [...resource.extensions] } : {}) },
  };
}

function specIssue(issue: ReturnType<typeof validateSpec>[number]): ManifestIssue {
  if (issue.code.startsWith('ingress-')) return manifestIssue('spec', 'ingress', { spec: issue });
  const serviceId = 'serviceId' in issue ? issue.serviceId : undefined;
  return manifestIssue('spec', serviceId ? `services.${serviceId}` : 'services', { spec: issue });
}

/** An error for each `dependsOn`, ingress route and job that still names a service the environment turned off. */
function disabledServiceIssues(resolved: AppManifest, active: Array<[string, ManifestService]>, disabled: Set<string>): ManifestIssue[] {
  if (disabled.size === 0) return [];
  const issues: ManifestIssue[] = [];
  const check = (path: string, id: unknown) => {
    if (typeof id === 'string' && disabled.has(id)) issues.push(manifestIssue('disabled-service', path, { value: id }));
  };
  for (const [id, service] of active) for (const dependency of service.dependsOn ?? []) check(`services.${id}.dependsOn`, dependency);
  (resolved.ingress?.routes ?? []).forEach((route, index) => check(`ingress.routes.${index}.service`, route.service));
  for (const [id, job] of Object.entries(isRecord(resolved.jobs) ? resolved.jobs : {})) {
    check(`jobs.${id}.${job.run ? 'run' : 'invoke'}.service`, (job.run ?? job.invoke)?.service);
  }
  return issues;
}

/** `envName`'s environment of `manifest` as an `ApplicationSpec`, with what was declined and every issue. */
export function toApplicationSpec(manifest: AppManifest, envName: string, options: ToApplicationSpecOptions): ManifestSpecResult {
  const resolution = resolveEnvironment(manifest, envName);
  // Command-line warnings are read again below from the effective commands: the base manifest's may name a command an override replaced.
  const issues = [...validateManifest(manifest).filter((issue) => !isCommandLineWarning(issue)), ...resolution.issues];
  const resolved = resolution.manifest;
  const environment = resolution.environment;
  // A manifest too broken to read further (sections of the wrong shape) is reported, not mapped.
  if (!resolved || !environment || hasErrors(issues)) return { spec: null, environment, declined: [], issues: dedupeIssues(issues) };

  const resources = resolved.resources ?? {};
  const services = resolved.services ?? {};
  // Opt-out state management: resources keep their data unless the environment (or the resource) says otherwise.
  const { durability } = resolveStatePolicy(resolved);
  // A service the environment turned off is not run, so it is not declined either: the app is judged without it.
  const active = Object.entries(services).filter(([, service]) => service.enabled !== false);
  const disabled = new Set(Object.keys(services).filter((id) => services[id]!.enabled === false));
  issues.push(...disabledServiceIssues(resolved, active, disabled));
  const declined: DeclinedResource[] = [];
  const specServices: ServiceSpec[] = [];
  const databaseIds = new Set<string>();
  const takenPorts = new Set(active.flatMap(([, service]) => (service.port === undefined ? [] : [service.port])));

  const redisQueues = new Set<string>();
  for (const resource of Object.values(resources)) {
    if (resource.type === 'queue' && resource.engine === 'redis' && resource.on) redisQueues.add(resource.on);
  }
  for (const [id, resource] of Object.entries(resources)) {
    const capability = resourceCapability(resource.type, environment.target);
    if (!capability.supported) {
      declined.push({ id, reason: capability.reason ?? `The ${environment.target} target does not host "${resource.type}" resources.` });
      continue;
    }
    const defaultPort = DATABASE_PORTS[resource.type];
    if (resource.type === 'postgres' && defaultPort !== undefined && capability.provider) {
      specServices.push(databaseService(id, resource, capability.provider, freePort(defaultPort, takenPorts), durability));
      databaseIds.add(id);
    } else if (environment.target === 'browser' && resource.type === 'redis') {
      const queueBacked = redisQueues.has(id);
      if (queueBacked && resource.persistent === false) {
        declined.push({ id, reason: 'A Redis queue requires persistent message storage.' });
        continue;
      }
      specServices.push({ id, type: 'database', runtime: 'valkey', port: freePort(6379, takenPorts),
        database: { engine: 'redis', provider: 'valkey', persistent: queueBacked || resourcePersistent(resource.persistent, durability), maxMemoryMb: resource.maxMemoryMb },
        readiness: { kind: 'query' } });
      databaseIds.add(id);
    } else if (environment.target === 'browser' && resource.type === 'queue') {
      if (resource.engine !== 'redis' || !resource.on || resources[resource.on]?.type !== 'redis') {
        declined.push({ id, reason: 'The browser supports Redis queues backed by a declared Redis resource.' });
      }
    } else if (!HOST_DELIVERED.has(resource.type) && !(resource.type === 'object-storage' && environment.target === 'browser')) {
      // Host-delivered resources (vault connections, the AI gateway) reach services through the host; anything else hosted is the deployment's to provision.
      declined.push({ id, reason: `"${resource.type}" resources on ${environment.target} are provisioned by its deployment, not run by the application runtime.` });
    }
  }

  for (const [id, service] of active) {
    if (service.runtime === CONTAINER_RUNTIME && environment.target !== 'browser') declined.push({ id, reason: `The ${environment.target} target does not run container services; only the browser target does.` });
    else specServices.push(applicationService(id, service, environment, databaseIds, resources, issues));
  }

  const jobs = isRecord(resolved.jobs) ? Object.keys(resolved.jobs) : [];
  for (const [id, job] of Object.entries(resolved.jobs ?? {})) issues.push(...jobCommandIssues(id, job, services, environment.target));
  const jobCapability = JOB_CAPABILITIES[environment.target];
  if (!jobCapability.supported) {
    for (const id of jobs) issues.push(manifestIssue('jobs-not-run', `jobs.${id}`, { severity: 'warning', detail: jobCapability.reason }));
  }

  const spec: ApplicationSpec = { projectId: options.projectId, services: specServices };
  if (resolved.name !== undefined) spec.name = resolved.name;
  const routes = resolved.ingress?.routes ?? [];
  if (routes.length > 0) spec.ingress = { routes: routes.map((route) => ({ path: route.path, serviceId: route.service })) };
  issues.push(...validateSpec(spec).map(specIssue));
  const all = dedupeIssues(issues);
  return { spec: hasErrors(all) ? null : spec, environment, declined, issues: all };
}
