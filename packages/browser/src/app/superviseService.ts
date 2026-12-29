/**
 * Run ONE service through its lifecycle: wait for its dependencies (following
 * their readiness as it changes), start it on the provider that accepts it,
 * hold it to its readiness, and when its process exits on its own apply its
 * restart policy. A failure here touches only this service; dependents that are
 * already running keep running. Stopping is `stopService.ts`; restarts wait in
 * `restartScheduler.ts`.
 */
import {
  ACTIVE_STATES,
  createLifecycle,
  readinessOf,
  restartDecision,
  restartPolicyOf,
  roleOf,
  type DatabaseControl,
  type ProviderRegistry,
  type RestartDecision,
  type RestartLimits,
  type ServiceHandle,
  type ServiceSpec,
  type StateChange,
} from '@seanhogg/builderforce-webcontainers-core/app';
import { messageOf, within } from './asyncHelpers.js';
import { ServiceFailure, untilReady, type ReadinessSource } from './awaitReadiness.js';
import { createListeners } from './listeners.js';
import { createRestartScheduler } from './restartScheduler.js';
import { abandonProcess, endAttributed, exitWithin, stopRun, type ServiceRun } from './stopService.js';
import type { ServiceLogs } from './serviceLogs.js';
import type { AttributedProcesses, ServiceError, ServiceErrorPhase, ServiceSnapshot } from './types.js';
import type { SecurityContext, ServiceResources } from '@seanhogg/builderforce-webcontainers-core';

export interface SuperviseOptions {
  spec: ServiceSpec;
  env: Record<string, string>;
  registry: ProviderRegistry;
  logs: ServiceLogs;
  onStateChange(change: StateChange): void;
  onError(error: ServiceError): void;
  /** The services this one depends on. */
  dependencies(): readonly ReadinessSource[];
  /** The ones its build waits for (`ServiceGraph.buildDependenciesOf`): once they are ready its provider's `prepare` runs. Default none (no early build). */
  buildDependencies?(): readonly ReadinessSource[];
  readinessTimeoutMs: number;
  dependencyTimeoutMs: number;
  stopTimeoutMs: number;
  restart: RestartLimits;
  stableAfterMs: number;
  /** The service's identity, minted by the application runtime: its provider spawns with it. */
  security: SecurityContext;
  /** The application's spec `projectId` (stable across runs): passed to the provider's start. */
  projectId?: string;
  /** Every service of the application: passed to the provider's start (`ServiceStartContext.services`). */
  services?: readonly ServiceSpec[];
  /** Ends what outlived the service's process (detached children) when it stops or fails. */
  processes?: AttributedProcesses;
}

export interface SupervisedService extends ReadinessSource {
  /** Start it unless it is up or on its way. Resolves when ready; rejects with `ServiceFailure` when it will not be. */
  start(): Promise<void>;
  /** Stop it (cancelling a pending start or restart); resolves once its process has exited. */
  stop(): Promise<void>;
  /** Stop, then start — unless another stop arrives meanwhile. Dependents waiting for it keep waiting. */
  restart(): Promise<void>;
  url(): string | undefined;
  /** The running service's own measurements, when its provider takes them (a database). */
  resources(): ServiceResources | undefined;
  /** The running process's database operations, when it is a database. */
  database(): DatabaseControl | undefined;
  snapshot(): ServiceSnapshot;
  /** Resolves once the latest process's output is in the log (bounded by the stop timeout after its exit); at once if it has not exited. */
  outputDrained(): Promise<void>;
}

interface Outcome {
  phase: ServiceErrorPhase;
  message: string;
  exitCode?: number;
  /** Exited 0 while running: stopped, not failed. */
  clean?: boolean;
}

/**
 * An exit's message: `Exited with code N.`, keeping why readiness failed when the process exited before it
 * was ready — the provider's own reason when it already names this exit (`Exited with code N before opening
 * port 3000.`), else `Exited with code N before ready: <reason>`.
 */
function exitMessage(code: number, readinessReason: string | undefined): string {
  if (readinessReason === undefined) return `Exited with code ${code}.`;
  if (new RegExp(`^Exited with code ${code}\\b`).test(readinessReason)) return readinessReason;
  return `Exited with code ${code} before ready: ${readinessReason}`;
}

export function superviseService(options: SuperviseOptions): SupervisedService {
  const { spec, logs } = options;
  const readiness = readinessOf(spec);
  const policy = restartPolicyOf(spec);
  const timeoutMs = readiness.timeoutMs ?? options.readinessTimeoutMs;
  const changes = createListeners<void>();
  const lifecycle = createLifecycle(spec.id, (change) => {
    options.onStateChange(change);
    changes.emit();
  });
  const scheduler = createRestartScheduler();
  const serviceError = (phase: ServiceErrorPhase, message: string, willRestart = false, exitCode?: number): ServiceError => ({ serviceId: spec.id, phase, message, exitCode, willRestart });

  let active: ServiceRun | undefined;
  /** The latest run, active or not: its output is what `outputDrained()` waits for. */
  let lastRun: ServiceRun | undefined;
  /** Ready for dependents: running, or a one-off that finished. */
  let satisfied = false;
  /** Between a `restart()`'s stop and its start. */
  let restarting = false;
  let attempt = 0;
  /** Counts `stop()` calls, coalesced ones too: a start queued behind a stop is dropped when another stop arrived. */
  let stopRequests = 0;
  let stopping: Promise<void> | undefined;
  /** The last process's exit: a launch waits for it (bounded), so a new process never races the old one for its port. */
  let lastExit: Promise<unknown> | undefined;
  let exitCode: number | undefined;
  let lastError: ServiceError | undefined;
  let downReason = serviceError('stopped', 'Not started.');

  function launch(): void {
    const run: ServiceRun = { controller: new AbortController() };
    active = run;
    lastRun = run;
    satisfied = false;
    void execute(run);
  }

  /** The provider's start context for one run. */
  const contextOf = (run: ServiceRun) => ({ env: options.env, signal: run.controller.signal, security: options.security, projectId: options.projectId, ...(options.services ? { services: options.services } : {}) });

  /**
   * Build while the other dependencies are still on their way: once the build dependencies are ready, the provider's
   * `prepare` (when it has one). Its failure is noted, not the service's: the start builds again and reports its own.
   */
  function prepareEarly(run: ServiceRun): void {
    const sources = options.buildDependencies?.();
    if (!sources) return;
    const resolution = options.registry.resolve(spec);
    if (!resolution.ok || !resolution.provider.prepare) return;
    const { provider } = resolution;
    void untilReady(sources, { signal: run.controller.signal, timeoutMs: options.dependencyTimeoutMs }).then(
      async () => {
        if (active !== run) return;
        try {
          await provider.prepare!(spec, contextOf(run));
        } catch (error) {
          if (!run.controller.signal.aborted) logs.note(spec.id, `Building ahead of the start failed (${messageOf(error)}); it builds again when it starts.`);
        }
      },
      () => undefined, // error-logging: a build dependency that fails fails the service through its own wait (`execute`), which reports it
    );
  }

  async function execute(run: ServiceRun): Promise<void> {
    lifecycle.transition('preparing');
    prepareEarly(run);
    try {
      await untilReady(options.dependencies(), { signal: run.controller.signal, timeoutMs: options.dependencyTimeoutMs });
    } catch (error) {
      const message = error instanceof ServiceFailure ? `Dependency "${error.error.serviceId}" is not available: ${error.error.message}` : `Dependencies not ready: ${messageOf(error)}`;
      return end(run, { phase: 'dependency', message });
    }
    if (active !== run) return;
    const resolution = options.registry.resolve(spec);
    if (!resolution.ok) return end(run, { phase: 'declined', message: resolution.reason });
    if (lastExit) await within(lastExit, { ms: options.stopTimeoutMs, onTimeout: () => undefined, signal: run.controller.signal, onAbort: () => undefined });
    if (active !== run) return;

    lifecycle.transition('starting');
    let handle: ServiceHandle;
    try {
      run.handlePromise = Promise.resolve(resolution.provider.start(spec, contextOf(run)));
      handle = await run.handlePromise;
    } catch (error) {
      return end(run, { phase: 'start', message: messageOf(error) });
    }
    run.handle = handle;
    if (active !== run) {
      // Stopped while the provider was starting it: the stop owns the process, unless it gave up waiting.
      if (run.abandoned) lastExit = abandonProcess(handle);
      else void handle.output.cancel().catch(() => undefined);
      return;
    }
    run.drained = logs.pipe(spec.id, handle.output);
    lastExit = handle.wait();
    // An exit is acted on once the process's output is in the log: its last line comes before "Completed." or
    // "Failed …", and before its state changes. The exit code is recorded at once (the ONE place it is): a
    // readiness failure that raced the exit sees it and leaves the outcome to `exited`, which runs after the drain.
    const settled = handle.wait().then(async (code) => {
      run.exitCode = code;
      exitCode = code;
      await outputOf(run, code);
      return code;
    });
    void settled.then((code) => exited(run, code));

    try {
      // A one-off that is ready because it exited is ready once its output is in the log too (`exited` takes it
      // from there). A provider may also call it ready while it still runs: that is ready now, as before — waiting
      // for an exit that has not happened would hold a running service in `starting` until its readiness timeout.
      const isReady = readiness.kind === 'exit-zero' ? handle.ready().then(() => exitedThenDrained(run, handle, settled)) : handle.ready();
      await within(isReady, {
        ms: timeoutMs,
        onTimeout: () => {
          throw new Error(`Not ready after ${timeoutMs}ms (${readiness.kind} readiness).`);
        },
        signal: run.controller.signal,
      });
    } catch (error) {
      if (active !== run) return;
      const reason = messageOf(error);
      // A process that exited is `exited`'s to judge, once its output is drained (a one-off that exited 0 is
      // ready); it keeps why readiness failed for the message.
      if (run.exitCode !== undefined || (await exitWithin(handle, 0)) !== undefined) {
        run.readinessReason = reason;
        return;
      }
      if (active !== run) return;
      return end(run, { phase: 'readiness', message: reason });
    }
    if (active === run) becomeReady(run);
  }

  /** Once the process has exited, its exit handled after the drain (`settled`); at once while it still runs. */
  async function exitedThenDrained(run: ServiceRun, handle: ServiceHandle, settled: Promise<number>): Promise<void> {
    if (run.exitCode !== undefined || (await exitWithin(handle, 0)) !== undefined) await settled;
  }

  /**
   * The run's output, to its last line, in the log — waited for at most `stopTimeoutMs` after the exit. Output
   * ends after the exit (every provider's guarantee); the bound only keeps a provider that broke it from holding
   * the service's state, and the log says so. One wait per run.
   */
  function outputOf(run: ServiceRun, code: number | undefined): Promise<void> {
    const drained = run.drained;
    if (!drained) return Promise.resolve();
    const ms = options.stopTimeoutMs;
    // A pipe that rejects still lets the exit be acted on (`exited` runs): the failure is noted in the log, never swallowed.
    const reported = (error: unknown) => {
      logs.note(spec.id, `Output could not be read to its end: ${messageOf(error)}`);
      return true;
    };
    return (run.outputDone ??= within(drained.then(() => true, reported), { ms, onTimeout: () => false }).then((ended) => {
      if (!ended) logs.note(spec.id, `Output did not end within ${ms}ms of the exit (code ${code}); later lines may follow.`);
    }));
  }

  function becomeReady(run: ServiceRun): void {
    run.readyAt = Date.now();
    lastError = undefined;
    lifecycle.transition('ready');
    satisfied = true;
    lifecycle.transition('running');
    if (run.completed) complete(run);
  }

  /** The process exited with `code` (already recorded) and its output is in the log. */
  function exited(run: ServiceRun, code: number): void {
    if (active !== run) return;
    if (readiness.kind === 'exit-zero' && code === 0) {
      // A one-off finished: that IS its readiness, whatever the provider's ready() does.
      run.completed = true;
      if (lifecycle.state === 'running') complete(run);
      else if (lifecycle.state === 'starting') becomeReady(run);
      return;
    }
    end(run, { phase: 'exit', message: exitMessage(code, run.readinessReason), exitCode: code, clean: lifecycle.state === 'running' && code === 0 });
  }

  /** A one-off service finished: stopped, and its readiness stays met for its dependents. */
  function complete(run: ServiceRun): void {
    active = undefined;
    run.controller.abort();
    logs.note(spec.id, 'Completed.');
    lifecycle.transition('stopped');
  }

  function end(run: ServiceRun, outcome: Outcome): void {
    if (active !== run) return;
    active = undefined;
    run.controller.abort();
    if (run.handle && run.exitCode === undefined) run.handle.kill('SIGKILL');
    endAttributed(options.processes, options.security); // before a restart: nothing of this run holds its ports
    if (run.readyAt !== undefined && Date.now() - run.readyAt >= options.stableAfterMs) attempt = 0;

    const terminal = outcome.phase === 'declined' || outcome.phase === 'dependency';
    const decision: RestartDecision = terminal ? { restart: false, reason: 'policy' } : restartDecision(policy, readiness.kind, outcome.exitCode ?? 1, attempt, options.restart);
    const error = serviceError(outcome.phase, outcome.message, decision.restart, outcome.exitCode);
    satisfied = false;
    downReason = error;
    // Scheduled before the transition, so waiters hearing it see a restart pending, not a service down.
    if (decision.restart) scheduler.schedule(decision.delayMs, launch);
    lifecycle.transition(outcome.clean ? 'stopped' : 'failed');

    if (outcome.clean) logs.note(spec.id, 'Exited with code 0.');
    else {
      lastError = error;
      logs.note(spec.id, `Failed (${outcome.phase}): ${outcome.message}`);
      options.onError(error);
    }
    if (decision.restart) {
      attempt += 1;
      logs.note(spec.id, `Restarting in ${decision.delayMs}ms (${policy}, attempt ${attempt}).`);
    }
  }

  async function stopNow(): Promise<void> {
    scheduler.cancel();
    const run = active;
    active = undefined;
    // Synchronously: from now on dependents do not see it as ready.
    satisfied = false;
    downReason = serviceError('stopped', 'Stopped.');
    if (ACTIVE_STATES.has(lifecycle.state)) {
      lifecycle.transition('stopping');
      const stopped = run ? await stopRun(run, options.stopTimeoutMs) : undefined;
      if (stopped) lastExit = stopped.wait();
      // Its last lines are in the log before it is `stopped` (a process that never exited has no end to wait for).
      if (stopped && run) {
        const code = run.exitCode ?? (await exitWithin(stopped, 0));
        if (code !== undefined) await outputOf(run, code);
      }
      endAttributed(options.processes, options.security);
      lifecycle.transition('stopped');
    } else if (lifecycle.state === 'failed') lifecycle.transition('stopped');
    else changes.emit(); // a finished one-off is no longer ready
  }

  const service: SupervisedService = {
    id: spec.id,
    async start() {
      const requests = stopRequests;
      if (stopping) await stopping;
      if (requests !== stopRequests) throw new ServiceFailure(serviceError('stopped', 'Stopped before it started.'));
      if (!satisfied && !ACTIVE_STATES.has(lifecycle.state) && !scheduler.pending) {
        attempt = 0;
        launch();
      }
      return untilReady([service]);
    },
    stop() {
      stopRequests += 1;
      stopping ??= stopNow().finally(() => (stopping = undefined));
      return stopping;
    },
    async restart() {
      restarting = true;
      try {
        const stopped = service.stop();
        const requests = stopRequests;
        await stopped;
        if (requests !== stopRequests) throw new ServiceFailure(serviceError('stopped', 'Stopped while restarting.'));
        attempt = 0;
        launch();
      } finally {
        restarting = false;
        changes.emit();
      }
      return untilReady([service]);
    },
    readiness: () => (satisfied ? 'ready' : ACTIVE_STATES.has(lifecycle.state) || scheduler.pending || restarting ? 'pending' : 'down'),
    failure: () => downReason,
    onChange: (listener) => changes.on(listener),
    outputDrained: () => (lastRun?.exitCode === undefined ? Promise.resolve() : outputOf(lastRun, lastRun.exitCode)),
    url: () => active?.handle?.url(),
    resources: () => active?.handle?.resources?.(),
    database: () => active?.handle?.database,
    snapshot: () => ({
      id: spec.id,
      type: spec.type,
      runtime: spec.runtime,
      role: roleOf(spec),
      state: lifecycle.state,
      ...(spec.preview === true ? { preview: true as const } : {}),
      port: spec.port,
      ...(spec.container ? { container: spec.container } : {}),
      url: active?.handle?.url(),
      restarts: attempt,
      exitCode,
      error: lastError,
    }),
  };
  return service;
}
