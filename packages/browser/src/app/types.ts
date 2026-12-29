/**
 * The public shape of a running application (`startApplicationRuntime`): what a
 * host calls, and what it hears back.
 */
import type {
  ApplicationSpec,
  ContainerSpec,
  DatabaseControl,
  ProviderRegistry,
  RestartLimits,
  RuntimeProvider,
  ServiceRole,
  ServiceState,
  ServiceType,
  StateChange,
} from '@seanhogg/builderforce-webcontainers-core/app';
import type { HttpHandler, SecurityContext, ServiceResources } from '@seanhogg/builderforce-webcontainers-core';
import type { HostRelay } from './hostRelay.js';

/** One line of a service's output, or a line the runtime wrote about it (`source: 'runtime'`). */
export interface ServiceLogEntry {
  serviceId: string;
  source: 'output' | 'runtime';
  /** Without the trailing newline. */
  text: string;
  /** `Date.now()` when it arrived. */
  at: number;
}

/**
 * Where a service failed. `declined` and `dependency` never restart; `start`,
 * `readiness` and `exit` follow the restart policy. `stopped` is not a failure:
 * the service was stopped (by `stop()`, or a stop racing a `restart()`) before
 * it was ready. It is never reported through `onError`, and `start()` does not
 * count it as a failure.
 */
export type ServiceErrorPhase = 'declined' | 'dependency' | 'start' | 'readiness' | 'exit' | 'stopped';

export interface ServiceError {
  serviceId: string;
  phase: ServiceErrorPhase;
  message: string;
  /** Set when the process had exited. */
  exitCode?: number;
  /** Whether the runtime will start the service again on its own. */
  willRestart: boolean;
}

/** A service as the host sees it right now. */
export interface ServiceSnapshot {
  id: string;
  type: ServiceType;
  runtime: string;
  role: ServiceRole;
  state: ServiceState;
  /** The spec's `preview: true`; absent otherwise. */
  preview?: true;
  port?: number;
  /** Where a browser reaches it (the preview URL for its port), once it listens. */
  url?: string;
  /** Restarts in a row since it last started by request (`start`/`restart`). */
  restarts: number;
  /** The last exit code, once a process has exited. */
  exitCode?: number;
  /** The last error, until the service is ready again. */
  error?: ServiceError;
  /** What a container runs and its limits. */
  container?: ContainerSpec;
  /** Its measured CPU and memory; absent when the runtime does not measure. */
  resources?: ServiceResources;
}

/**
 * The runtime's processes, attributed to the application identities this
 * runtime mints (`ProcessHost.killApplication`): what ends an application's (or
 * one service's) whole set — `detached` children included — when it stops.
 */
export interface AttributedProcesses {
  killApplication(applicationId: string, serviceId?: string): void;
  /** A service's measured CPU and memory (a `ProcessHost` does); absent: `app.diagnostics()` carries no `resources`. */
  resourceUsage?(applicationId: string, serviceId: string): ServiceResources;
}

/** Where an application's service graph is put in force; returns the unregister. */
export interface ApplicationPortPolicy {
  register(applicationId: string, spec: ApplicationSpec): () => void;
}

/**
 * The runtime an application runs on, as the application runtime needs it: a
 * `PreviewRuntime` (`startPreviewRuntime()`) or a `ProcessHost` IS one.
 */
export interface ApplicationHost extends AttributedProcesses {
  /** The runtime's port policy: the application's `dependsOn` graph is put in force here while it runs (W10 control 4). */
  readonly portPolicy: ApplicationPortPolicy;
  /** Drop the runtime's application state (its `pip install` record, training state) when releasing a named application or disposing an unnamed one. */
  forgetApplication?(applicationId: string): void;
  /** Put the spec's `ingress` in force on the application's preview origins while it runs (a `PreviewRuntime` does); returns the unregister. */
  registerIngress?(applicationId: string, spec: ApplicationSpec): () => void;
  /**
   * Tell the runtime the project directories (`ServiceSpec.root`, project-relative) the application's services will run in, before
   * any of them spawns, so its file-system scoping never depends on spawn order (`FsScopes.declare`). A `PreviewRuntime` does; a host that
   * leaves it out falls back to learning each root at its first spawn.
   */
  declareServiceRoots?(applicationId: string, roots: readonly string[], owner?: object): void;
  /**
   * Project paths (`ServiceSpec.reads`) the services of `applicationId` that run in `root` read beside it, told before any of them
   * spawns. Read-only, and judged like a linked package: never inside another service's directory, never a secret file. A `PreviewRuntime` does.
   */
  declareServiceReads?(applicationId: string, root: string, reads: readonly string[]): void;
  /** The application was disposed for good (never on a stop or restart): its declared service directories are no one's any more. A `PreviewRuntime` does. */
  forgetServiceRoots?(applicationId: string, owner?: object): void;
  /**
   * Hear the runtime's warnings about a service (its linked-package list was cut short, a tsconfig alias has no owning package), each with the
   * service's identity; returns the unsubscribe. The application runtime writes the ones for its own services into their logs. A `PreviewRuntime` does.
   */
  onWarning?(listener: (context: SecurityContext, message: string) => void): () => void;
  /**
   * Register an HTTP handler on the port registry without announcing it as a
   * preview server. The AI page gateway uses this; a host that has no virtual
   * network omits it and no gateway is registered. Must not publish the port
   * on a preview origin and must not treat it as ingress.
   */
  listenHttp?(port: number, handler: HttpHandler, owner?: SecurityContext): { port: number; close(): void };
}

export interface ApplicationRuntimeOptions {
  /** The runtimes services run on (`createNodeProvider(runtime)`), or a registry of them. */
  providers: readonly RuntimeProvider[] | ProviderRegistry;
  /**
   * The runtime the providers spawn on (`startPreviewRuntime()`'s). Required:
   * its port policy gets the application's `dependsOn` graph on `start()` (and
   * loses it on `stop()` / `dispose()`) — without it no service could reach
   * another — and its attributed processes are ended when a service or the
   * application stops.
   */
  runtime: ApplicationHost;
  /** Override `runtime` as the processes ended on stop. */
  processes?: AttributedProcesses;
  /** Override `runtime.portPolicy`. */
  portPolicy?: ApplicationPortPolicy;
  /**
   * Host-held session relay (contract §6). Browser-only. The runtime registers
   * the page AI gateway and passes `aiEndpoint` into `serviceEnv`. Clients
   * supply the relay; they do not open a port or inject env. Absent: no
   * `AI_BASE_URL` is set (the process cannot reach a model host on its own).
   */
  hostRelay?: HostRelay;
  /** Default readiness timeout, when a service's readiness sets none. Default 120000ms. */
  readinessTimeoutMs?: number;
  /** How long a stopping service gets after `SIGTERM` before `SIGKILL`. Default 5000ms. */
  stopTimeoutMs?: number;
  /** Restart limits and backoff for the restart policy. */
  restart?: RestartLimits;
  /** A service that stayed ready this long has its restart count reset when it exits. Default 10000ms. */
  stableAfterMs?: number;
  /** How long a service waits for its dependencies to be ready before it fails (phase `dependency`). Default 600000ms. */
  dependencyTimeoutMs?: number;
  /** Lines of log history kept for late `logs()` readers. Default 5000. */
  logHistory?: number;
  /** Entries a `logs()` reader may fall behind by; past it, entries are dropped and a `runtime` line says how many. Default 1000. */
  logReaderBuffer?: number;
}

export interface ApplicationRuntime {
  readonly projectId: string;
  /** Stable application identity carried by every service's processes (`SecurityContext.applicationId`). */
  readonly applicationId: string;
  /**
   * Start every service: each one after the services it depends on are ready.
   * First, every service must be accepted by a provider: if any is declined,
   * nothing starts and this rejects with `ApplicationStartError` (phase
   * `declined`) — never a half-started application. Otherwise resolves when all
   * are ready (or were stopped meanwhile); rejects with `ApplicationStartError`
   * naming the services that failed for good — the others keep running.
   * Its launch goes through the same queue as `stopService`, `startService` and `restart(id)`.
   */
  start(): Promise<void>;
  /**
   * Stop every service, dependents first: `SIGTERM`, then `SIGKILL` after the stop timeout. `logs()` streams stay open
   * (a later `start()` continues them). It is not queued, and it cancels every `start()`, `startService` and
   * `restart(id)` launch queued before it (they end as stopped), so a queued launch never undoes it.
   */
  stop(): Promise<void>;
  /**
   * Stop and start one service. Other services, dependents included, keep
   * running; a dependent still waiting for it keeps waiting. Resolves when it is
   * ready again. Its dependencies must be up: restarting a service whose
   * dependency is not running fails it (phase `dependency`) at once. Only the call that begins the restart is queued
   * (with `stopService`, `startService` and `start()`, one at a time, in call order); its stop and relaunch proceed in
   * the service's supervisor, so a `stopService` or `stop()` pre-empts it, and waiting for readiness is outside the queue.
   */
  restart(serviceId: string): Promise<void>;
  /**
   * Stop one service and every service that depends on it, dependents first (`SIGTERM`, then `SIGKILL` after the
   * stop timeout). What it depends on keeps running. Resolves once they have all stopped; a stopped service stays
   * stopped (no restart policy brings it back) until `startService`, `restart` or `start`. Throws for an unknown id.
   * If stopping one of them throws, the others are still stopped and an `AggregateError` of the failures is thrown
   * afterwards. `stopService`, `startService`, `start()` and `restart(id)` run one at a time, in the order they were called.
   */
  stopService(serviceId: string): Promise<void>;
  /**
   * Start one service, after the services it depends on: each of those that is not up (or on its way) starts
   * first, in start order, and the service starts once they are ready. A one-off dependency that already finished
   * is not run again (unless `stopService` stopped it together with its own dependency, which makes it run again); the service itself, when it is a finished one-off, runs again. Resolves only when the service
   * is ready. Rejects with `ApplicationStartError` when it or a dependency it started failed for good, was declined
   * by every provider, or was stopped (by `stop()` or `stopService`) before it was ready. Services that depend on it are not started
   * (use `start()` for the whole application). Unlike `start()`, a stop in the middle is a rejection, not a quiet end.
   */
  startService(serviceId: string): Promise<void>;
  /** `stop()`, then close every `logs()` stream (so `for await` loops end). The runtime cannot start again. */
  dispose(): Promise<void>;
  getService(serviceId: string): ServiceSnapshot | undefined;
  /** Every service, in start order. */
  listServices(): ServiceSnapshot[];
  /** Where a browser reaches the service (its preview URL), once it listens. */
  getUrl(serviceId: string): string | undefined;
  /**
   * Output, live, after the history kept so far: one service's, or every
   * service's merged. A reader that falls `logReaderBuffer` entries behind loses
   * the overflow (a `runtime` entry counts it). Open until `dispose()`; cancel
   * the stream to stop reading sooner.
   */
  logs(serviceId?: string): ReadableStream<ServiceLogEntry>;
  onStateChange(listener: (change: StateChange) => void): () => void;
  onError(listener: (error: ServiceError) => void): () => void;
  /**
   * Every service, in start order, with its state, its restarts in a row and last
   * exit code (when there are any) and its last log lines (at most 20, output and
   * runtime notes) — plain data for a load or failure report.
   */
  diagnostics(): ApplicationDiagnostics;
  /**
   * A database service's data: `export()` a snapshot, `import(blob)` one in its
   * place, `reset()` to empty. Each call reaches the database running at that
   * moment and rejects when it is not running. Throws for an id that is not a
   * database service.
   */
  database(serviceId: string): DatabaseControl;
}

/** One service in `app.diagnostics()`. */
export interface ServiceDiagnostics {
  id: string;
  state: ServiceState;
  /** Restarts in a row (see `ServiceSnapshot.restarts`); absent when none. */
  restarts?: number;
  /** The last process's exit code; absent until one has exited. */
  lastExitCode?: number;
  /** The service's last log lines (its output and the runtime's notes about it), oldest first. */
  lastLines: string[];
  /** Measured CPU and memory of its processes; each unmeasurable part says why. Absent when the runtime does not measure. */
  resources?: ServiceResources;
}

/** `app.diagnostics()`: every service, in start order. */
export interface ApplicationDiagnostics {
  services: ServiceDiagnostics[];
}

/** `start()` or `restart()` could not bring every service up. */
export class ApplicationStartError extends Error {
  constructor(readonly failures: ServiceError[]) {
    super(`Services failed to start: ${failures.map((failure) => `${failure.serviceId} (${failure.message})`).join('; ')}`);
    this.name = 'ApplicationStartError';
  }
}

/** True when `error` is an `ApplicationStartError` whose every failure is a `stopped` one: the user's own Stop, not a fault. */
export function isStoppedByUser(error: unknown): boolean {
  return error instanceof ApplicationStartError && error.failures.length > 0 && error.failures.every((failure) => failure.phase === 'stopped');
}
