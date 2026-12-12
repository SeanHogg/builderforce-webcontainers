/**
 * The launch's schedule: the manifest's `jobs` and its agents' `triggers.cron`, fired in this page while it holds the
 * application's schedule lock — the same scheduler (`createManifestScheduler`) a browser tab and a cloud host run.
 * Jobs run through the job runner (inside their service's process policy); agent fires run through what a plugin
 * binds (`LauncherPluginContext.schedule`). A manifest whose jobs this page cannot run keeps launching: the reason is a
 * problem on the page and only its agent triggers are scheduled.
 */
import { resolveEnvironment, type AppManifest } from '@seanhogg/builderforce-webcontainers-core/manifest';
import type { ApplicationSpec, RuntimeProvider } from '@seanhogg/builderforce-webcontainers-core/app';
import { browserScheduleHost, type BrowserScheduleHost } from '../../app/browserScheduleHost.js';
import { createJobRunner, jobsIssue, type JobRunner } from '../../app/jobRunner.js';
import { collectTriggers } from '../../app/jobScheduler.js';
import { createManifestScheduler, type ManifestScheduler, type ScheduleTargets } from '../../app/manifestScheduler.js';
import type { PreviewRuntime } from '../../runtimeOptions.js';

export interface LaunchScheduleDeps {
  /** Default `browserScheduleHost`. */
  scheduleHost?: typeof browserScheduleHost;
  /** A fire that failed, or jobs this page cannot run. */
  problem(text: string): void;
}

export interface LaunchSchedule {
  /** The providers with Node wrapped for the job runner (unchanged when the manifest has no jobs). */
  providers(runtime: PreviewRuntime, providers: RuntimeProvider[]): RuntimeProvider[];
  /** Claim the lock and build the scheduler, once the application exists. */
  open(spec: Pick<ApplicationSpec, 'services'>): Promise<void>;
  /** `LauncherPluginContext.schedule`: binds made before `open` apply once it opens. */
  bind(targets: Pick<ScheduleTargets, 'agent'>): () => void;
  /** Arm the timers (after the services started). */
  start(): void;
  dispose(): void;
}

/** The launch's schedule, or none when the environment's manifest has no cron trigger. */
export function launchSchedule(manifest: AppManifest, environment: string, projectId: string, deps: LaunchScheduleDeps): LaunchSchedule | undefined {
  const resolved = resolveEnvironment(manifest, environment).manifest ?? manifest;
  if (collectTriggers(resolved).length === 0) return undefined;
  const jobs = resolved.jobs && Object.keys(resolved.jobs).length > 0 ? resolved.jobs : undefined;
  let runner: JobRunner | undefined;
  let host: BrowserScheduleHost | undefined;
  let scheduler: ManifestScheduler | undefined;
  let disposed = false;
  const binds = new Map<Pick<ScheduleTargets, 'agent'>, () => void>();

  return {
    providers(runtime, providers) {
      if (!jobs) return providers;
      runner = createJobRunner(runtime);
      return runner.wrap(providers);
    },
    async open(spec) {
      const issue = jobs ? jobsIssue(jobs, spec) : undefined;
      if (issue) deps.problem(issue);
      const scheduled = issue ? { agents: resolved.agents } : { jobs: resolved.jobs, agents: resolved.agents };
      if (collectTriggers(scheduled as AppManifest).length === 0) return;
      host = await (deps.scheduleHost ?? browserScheduleHost)({
        scope: JSON.stringify([projectId, environment]),
        onError: (error, trigger) => deps.problem(`${trigger.id}: ${error instanceof Error ? error.message : String(error)}`),
      });
      if (disposed) return void host.release();
      const run = runner;
      scheduler = createManifestScheduler({ manifest: scheduled, host, scope: JSON.stringify([projectId, environment]), ...(run && !issue ? { targets: { job: (name, job, at, signal) => run.run(name, job, at, signal) } } : {}) });
      for (const [targets] of binds) binds.set(targets, scheduler.bind(targets));
    },
    bind(targets) {
      binds.set(targets, scheduler?.bind(targets) ?? (() => undefined));
      return () => {
        binds.get(targets)?.();
        binds.delete(targets);
      };
    },
    start: () => scheduler?.start(),
    dispose() {
      disposed = true;
      scheduler?.stop();
      runner?.dispose();
      void host?.release();
    },
  };
}
