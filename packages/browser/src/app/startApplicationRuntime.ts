/**
 * `startApplicationRuntime(spec, options)`: run an application of several
 * services in this runtime. Each service starts once the services it depends on
 * are ready; a failed service applies its own restart policy and leaves the
 * others alone; `stop()` stops dependents before what they depend on.
 *
 * The spec is validated up front (`ApplicationSpecError`). Nothing starts until
 * `start()`, and `start()` starts nothing unless every service is accepted.
 */
import {
  acceptApplication,
  createProviderRegistry,
  readinessOf,
  serviceEnv,
  serviceGraph,
  type ApplicationSpec,
  type ProviderRegistry,
  type ServiceSpec,
  type StateChange,
} from '@seanhogg/builderforce-webcontainers-core/app';
import { isFinishedTask } from '@seanhogg/builderforce-webcontainers-core/app/view';
import { hashAlgorithm } from '@seanhogg/builderforce-webcontainers-core';
import { createOperationChain } from './operationChain.js';
import { applicationDiagnostics } from './appDiagnostics.js';
import { startAiGateway } from './aiGateway.js';
import { bindObjectStorage } from './objectStorage.js';
import { messageOf } from './asyncHelpers.js';
import { ServiceFailure } from './awaitReadiness.js';
import { createListeners } from './listeners.js';
import { createServiceLogs } from './serviceLogs.js';
import { startClosure, stopClosure } from './serviceClosure.js';
import { superviseService, type SupervisedService } from './superviseService.js';
import { ApplicationStartError, type ApplicationRuntime, type ApplicationRuntimeOptions, type ServiceError, type ServiceSnapshot } from './types.js';

const DEFAULTS = { readinessTimeoutMs: 120_000, dependencyTimeoutMs: 600_000, stopTimeoutMs: 5_000, stableAfterMs: 10_000 };

const isRegistry = (providers: ApplicationRuntimeOptions['providers']): providers is ProviderRegistry => 'resolve' in providers;

/**
 * Wait for each start; throw one `ApplicationStartError` for the services that failed. A service stopped meanwhile
 * did not fail (`start()`), unless `stoppedFails`: a single-service start that was stopped is not ready, so it fails.
 */
async function settle(starts: Array<[string, Promise<void>]>, stoppedFails = false): Promise<void> {
  const results = await Promise.allSettled(starts.map(([, start]) => start));
  const failures = results.flatMap((result, index): ServiceError[] => {
    if (result.status === 'fulfilled') return [];
    const error: ServiceError =
      result.reason instanceof ServiceFailure ? result.reason.error : { serviceId: starts[index]![0], phase: 'start', message: messageOf(result.reason), willRestart: false };
    return error.phase === 'stopped' && !stoppedFails ? [] : [error];
  });
  if (failures.length > 0) throw new ApplicationStartError(failures);
}

/**
 * Named applications keep their identity across service changes. Unnamed
 * specs retain their service-based ids so existing preview origins and their
 * storage remain accessible.
 */
function deriveApplicationId(spec: ApplicationSpec): string {
  const named = spec.name !== undefined;
  const key = named
    ? JSON.stringify(spec.name)
    : spec.services.map((service) => `${service.id}\u0000${service.root ?? '/'}`).sort().join('\u0001');
  const digest = hashAlgorithm('sha256').digest(new TextEncoder().encode(key));
  const suffix = Array.from(digest.subarray(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
  return `app:${spec.projectId}:${named ? 'named-' : ''}${suffix}`;
}

export function startApplicationRuntime(spec: ApplicationSpec, options: ApplicationRuntimeOptions): ApplicationRuntime {
  const graph = serviceGraph(spec);
  const serviceSpecs = new Map(spec.services.map((service) => [service.id, service]));
  const registry = isRegistry(options.providers) ? options.providers : createProviderRegistry(options.providers);
  const logs = createServiceLogs({ history: options.logHistory, readerBuffer: options.logReaderBuffer });
  const stateChanges = createListeners<StateChange>();
  const errors = createListeners<ServiceError>();
  const services = new Map<string, SupervisedService>();
  let disposed = false;
  // Derived here, never a value the spec sets: every service's processes carry it (W10 principle 3).
  const applicationId = deriveApplicationId(spec);
  const named = spec.name !== undefined;
  // The runtime's warnings about this application's services (a linked-package list cut short) join those services' logs.
  const stopWarnings = options.runtime.onWarning?.((context, message) => {
    if (context.applicationId === applicationId && services.has(context.serviceId)) logs.note(context.serviceId, message);
  });
  /** A client's login for a database: generated and held by the database's provider (W10 control 5). */
  const databaseCredentials = (database: ServiceSpec, client: ServiceSpec) => {
    const resolution = registry.resolve(database);
    return resolution.ok ? resolution.provider.databaseCredentials?.(database, client) : undefined;
  };

  const databaseHttpEndpoint = (database: ServiceSpec, client: ServiceSpec) => {
    const resolution = registry.resolve(database);
    return resolution.ok ? resolution.provider.databaseHttpEndpoint?.(database, client) : undefined;
  };

  // The runtime the application runs on: ends its attributed processes, holds its port graph.
  const processes = options.processes ?? options.runtime;
  const portPolicy = options.portPolicy ?? options.runtime.portPolicy;

  // Host-delivered AI (contract §5): one exclusive port per backend `ai` use, before env is computed. No relay or no listenHttp: no AI_BASE_URL.
  const listenHttp = options.runtime.listenHttp?.bind(options.runtime);
  const gateway = options.hostRelay && listenHttp
    ? startAiGateway({ applicationId, services: spec.services, relay: options.hostRelay, listen: listenHttp })
    : undefined;
  const aiEndpoint = (resourceId: string, client: ServiceSpec) => {
    const baseUrl = gateway?.baseUrl(client.id, resourceId);
    return baseUrl ? { baseUrl } : undefined;
  };

  let storage: ReturnType<typeof bindObjectStorage>;
  try {
    storage = bindObjectStorage(spec, applicationId, listenHttp);
    for (const id of graph.startOrder) {
      // Start order: every dependency is created before its dependents.
      const dependencies = graph.dependenciesOf(id).map((dependency) => services.get(dependency)!);
      const buildDependencies = graph.buildDependenciesOf(id).map((dependency) => services.get(dependency)!);
      services.set(
        id,
        superviseService({
          spec: serviceSpecs.get(id)!,
          env: { ...storage.environment.get(id), ...serviceEnv(spec, id, { databaseCredentials, databaseHttpEndpoint, aiEndpoint }) },
          registry,
          logs,
          onStateChange: (change) => stateChanges.emit(change),
          onError: (error) => errors.emit(error),
          dependencies: () => dependencies,
          buildDependencies: () => buildDependencies,
          readinessTimeoutMs: options.readinessTimeoutMs ?? DEFAULTS.readinessTimeoutMs,
          dependencyTimeoutMs: options.dependencyTimeoutMs ?? DEFAULTS.dependencyTimeoutMs,
          stopTimeoutMs: options.stopTimeoutMs ?? DEFAULTS.stopTimeoutMs,
          restart: options.restart ?? {},
          stableAfterMs: options.stableAfterMs ?? DEFAULTS.stableAfterMs,
          security: Object.freeze({ applicationId, serviceId: id }),
          projectId: spec.projectId,
          services: spec.services,
          processes,
        }),
      );
    }
  } catch (error) {
    stopWarnings?.();
    storage!?.close();
    gateway?.close();
    throw error;
  }

  const service = (serviceId: string) => {
    const found = services.get(serviceId);
    if (!found) throw new Error(`No service "${serviceId}" in this application.`);
    return found;
  };
  /** A service's measured usage: its provider's own (a database), else its processes'; undefined when the runtime does not measure. */
  const resourcesOf = (serviceId: string) => service(serviceId).resources() ?? processes.resourceUsage?.(applicationId, serviceId);
  const snapshotOf = (serviceId: string): ServiceSnapshot => {
    const resources = resourcesOf(serviceId);
    return { ...service(serviceId).snapshot(), ...(resources ? { resources } : {}) };
  };
  const assertLive = () => {
    if (disposed) throw new Error('This application runtime was disposed.');
  };
  /** The service graph in force on the runtime's ports while the application runs (W10 control 4). */
  let unregisterGraph: (() => void) | undefined;
  /** The spec's ingress routes, in force on the application's preview origins while it runs (W11). */
  let unregisterIngress: (() => void) | undefined;
  /** Every service directory, told to the runtime before any process spawns (idempotent): on EVERY path that spawns. */
  // `owner` is this handle: two live handles that share an application id each keep their own declaration, and declaring again replaces this one's.
  const rootsOwner = {};
  const declareRoots = () => {
    options.runtime.declareServiceRoots?.(applicationId, spec.services.map((service) => service.root ?? '/'), rootsOwner);
    // What each service reads beside its own directory (`ServiceSpec.reads`), known before its first process as its directory is.
    for (const service of spec.services) if (service.reads?.length) options.runtime.declareServiceReads?.(applicationId, service.root ?? '/', service.reads);
  };
  const register = () => {
    storage.open();
    gateway?.open(); // a stop() closed the port; reopen it (same port, same env) before any service starts
    unregisterGraph ??= portPolicy.register(applicationId, spec);
    if (spec.ingress?.routes.length) unregisterIngress ??= options.runtime.registerIngress?.(applicationId, spec);
  };
  /** Bumped by every `stop()`: a launch queued before it is cancelled (it would otherwise undo the stop). */
  let stopEpoch = 0;
  const cancelled = (serviceId: string) =>
    new ServiceFailure({ serviceId, phase: 'stopped', message: 'Stopped before it started.', willRestart: false });
  const isStopped = (error: unknown) => error instanceof ServiceFailure && error.error.phase === 'stopped';
  const stopAll = async () => {
    stopEpoch += 1;
    const registeredGraph = unregisterGraph;
    unregisterIngress?.();
    unregisterIngress = undefined;
    for (const id of graph.stopOrder) await service(id).stop();
    storage.close();
    gateway?.close(); // this handle's ports only; start() reopens them on the same port numbers
    // Another handle can own this name after a rejected start or a completed stop.
    if (named && (!registeredGraph || registeredGraph !== unregisterGraph)) return;
    processes.killApplication(applicationId); // whatever outlived its service: the whole attributed set
    if (named) options.runtime.forgetApplication?.(applicationId);
    unregisterGraph?.();
    unregisterGraph = undefined;
  };

  /** All or nothing: a declined service means another target, never a half-started app. */
  const assertAccepted = (candidates: readonly ServiceSpec[]) => {
    const acceptance = acceptApplication(candidates, registry);
    if (acceptance.ok) return;
    const failures = acceptance.declined.map(({ serviceId, reason }): ServiceError => ({ serviceId, phase: 'declined', message: reason, willRestart: false }));
    failures.forEach((failure) => errors.emit(failure));
    throw new ApplicationStartError(failures);
  };
  /** Single-service stop, start and restart never interleave: a start cannot land on dependencies that are going down. */
  const operations = createOperationChain();
  /** A one-off the application ran to completion: a plain start would skip it as already satisfied. */
  const isFinishedOneOff = (id: string) => {
    const target = serviceSpecs.get(id)!;
    return isFinishedTask(service(id).snapshot(), new Set(readinessOf(target).kind === 'exit-zero' ? [id] : []));
  };

  return {
    projectId: spec.projectId,
    applicationId,
    async start() {
      assertLive();
      // The launching is on the chain (a single-service stop cannot interleave); waiting for readiness is outside it.
      const epoch = stopEpoch;
      let starts: Array<[string, Promise<void>]>;
      try {
        starts = await operations.run(async () => {
          if (epoch !== stopEpoch) throw cancelled(spec.services[0]?.id ?? ''); // before assertLive: dispose() bumps the epoch, so a queued launch ends quietly
          assertLive();
          assertAccepted(spec.services);
          // Before any service runs: its dials are decided against this graph.
          register();
          declareRoots();
          // In start order, so each service exists and is on its way before its dependents look at it.
          return graph.startOrder.map((id): [string, Promise<void>] => [id, service(id).start()]);
        });
      } catch (error) {
        if (isStopped(error)) return; // stopped meanwhile: not a failure of start()
        throw error;
      }
      await settle(starts);
    },
    stop: stopAll,
    async restart(serviceId) {
      assertLive();
      const target = service(serviceId);
      // Only the launch is on the chain: readiness is awaited outside it, so a Stop is never queued behind a slow restart.
      const epoch = stopEpoch;
      let restarting: Array<[string, Promise<void>]>;
      try {
        restarting = await operations.run(async (): Promise<Array<[string, Promise<void>]>> => {
          if (epoch !== stopEpoch) throw cancelled(serviceId);
          assertLive();
          declareRoots();
          if (named) register();
          return [[serviceId, target.restart()]];
        });
      } catch (error) {
        if (isStopped(error)) return;
        throw error;
      }
      await settle(restarting);
    },
    async stopService(serviceId) {
      assertLive();
      service(serviceId);
      return operations.run(async () => {
        assertLive();
        // Dependents first, in stop order: nothing is left running on a service that is going down.
        const failures: unknown[] = [];
        for (const id of stopClosure(graph, serviceId)) {
          try {
            await service(id).stop();
          } catch (error) {
            failures.push(error); // the rest still stop: a failed stop must not leave dependents up
          }
        }
        if (failures.length > 0) throw new AggregateError(failures, `${failures.length} service(s) failed to stop.`);
      });
    },
    async startService(serviceId) {
      assertLive();
      service(serviceId);
      // Only the launching is serialised with stops: waiting for readiness happens outside the chain, so a stop is
      // never held up behind a start that is still waiting (and stops it, which fails that start as `stopped`).
      const epoch = stopEpoch;
      const starts = await operations.run(async () => {
        assertLive();
        if (epoch !== stopEpoch) throw new ApplicationStartError([cancelled(serviceId).error]);
        const closure = startClosure(graph, serviceId);
        const starting = new Set(closure);
        assertAccepted(spec.services.filter((candidate) => starting.has(candidate.id)));
        // The graph and the declared roots are in force before any process spawns (idempotent, so a running application is untouched).
        register();
        declareRoots();
        // Dependencies first, in start order; one already up or on its way is left as it is, and a finished one-off
        // dependency is not run again. The target itself is: asking for it by name is asking for it to run.
        return closure.map((id): [string, Promise<void>] => [id, id === serviceId && isFinishedOneOff(id) ? service(id).restart() : service(id).start()]);
      });
      await settle(starts, true);
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      await stopAll();
      gateway?.close(); // stop() closed it too; idempotent
      if (!named) options.runtime.forgetApplication?.(applicationId);
      // This handle's declaration goes (every application: a named one's removed services stop counting too); another live handle's stays.
      options.runtime.forgetServiceRoots?.(applicationId, rootsOwner);
      // Live readers get every service's last lines before their streams end (each wait bounded by the stop timeout).
      // (Each stop already waits for its running process's output; this covers whatever exited outside a stop.)
      await Promise.all([...services.values()].map((supervised) => supervised.outputDrained()));
      stopWarnings?.();
      logs.close();
    },
    getService: (serviceId) => (services.has(serviceId) ? snapshotOf(serviceId) : undefined),
    listServices: () => graph.startOrder.map(snapshotOf),
    diagnostics: () =>
      applicationDiagnostics(graph.startOrder.map(snapshotOf), logs),
    getUrl: (serviceId) => services.get(serviceId)?.url(),
    logs: (serviceId) => logs.stream(serviceId),
    onStateChange: (listener) => stateChanges.on(listener),
    onError: (listener) => errors.on(listener),
    database(serviceId) {
      const target = service(serviceId);
      if (serviceSpecs.get(serviceId)?.type !== 'database') throw new Error(`Service "${serviceId}" is not a database.`);
      const running = async () => target.database() ?? Promise.reject(new Error(`Database "${serviceId}" is not running.`));
      return {
        export: async () => (await running()).export(),
        import: async (data) => (await running()).import(data),
        reset: async () => (await running()).reset(),
      };
    },
  };
}
