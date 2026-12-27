/**
 * Runs a manifest job (`jobs.<name>`) when its trigger fires: a `run` command, or an `invoke` of the service's HTTP
 * route, as a process inside the TARGET SERVICE's filesystem, environment, identity and port policy — never a second
 * channel. The runner learns each service's start context by wrapping the Node provider (`wrap`), so it runs a job only
 * while its service is up. `jobsIssue` says, before a launch, why a host cannot run the manifest's jobs.
 */
import { splitCommandLine, type ApplicationSpec, type RuntimeProvider, type ServiceStartContext } from '@seanhogg/builderforce-webcontainers-core/app';
import { parseDuration, type AppManifest, type JobSpec } from '@seanhogg/builderforce-webcontainers-core/manifest';
import type { NodeServiceHost } from './nodeReadiness.js';
import { acceptsNodeService } from './nodeProvider.js';

export type ManifestJobs = NonNullable<AppManifest['jobs']>;

/** A job's run when its manifest gives no `timeout`. */
export const JOB_DEFAULT_TIMEOUT_MS = 60_000;

type ServiceSpec = ApplicationSpec['services'][number];

/** The service a job runs in. */
export const jobServiceOf = (job: JobSpec): string => (job.run ?? job.invoke).service;

/**
 * The process a job runs: its `run` command split into argv, or (an `invoke`) a Node HTTP request to the service's own
 * port on loopback — no URL or header from the project can pick another origin. Empty when the command is not argv.
 */
export function jobCommand(job: JobSpec, port?: number): string[] {
  if (job.run) {
    const line = splitCommandLine(job.run.command);
    return line.kind === 'argv' ? line.argv : [];
  }
  const options = { hostname: '127.0.0.1', port, method: job.invoke.method ?? 'POST', path: job.invoke.path };
  return [
    'node',
    '-e',
    "const r=require('node:http').request(" +
      JSON.stringify(options) +
      ",s=>{s.resume();s.on('end',()=>{process.exitCode=s.statusCode>=200&&s.statusCode<300?0:1})});r.on('error',()=>{process.exitCode=1});r.end()",
  ];
}

/** Why this host cannot run the manifest's jobs for `spec` (the first reason, prefixed with the job's path), or undefined. */
export function jobsIssue(jobs: ManifestJobs, spec: Pick<ApplicationSpec, 'services'>, options: { locks?: boolean } = {}): string | undefined {
  const services = new Map(spec.services.map((service) => [service.id, service]));
  for (const [id, job] of Object.entries(jobs)) {
    const service = services.get(jobServiceOf(job));
    const path = `jobs.${id}`;
    if (job.availability === 'always-on') return `${path}: always-on scheduling requires a persistent host`;
    if (!service || service.runtime !== 'node') return `${path}: a Node service is required`;
    if (job.invoke && !service.port) return `${path}: the invoked service has no HTTP port`;
    const [program, ...args] = jobCommand(job, service.port);
    if (!program) return `${path}: a directly executable command is required`;
    const acceptance = acceptsNodeService({ ...service, command: program, args });
    if (!acceptance.ok) return `${path}: ${acceptance.reason}`;
    if (options.locks !== false && (!globalThis.navigator?.locks || !globalThis.indexedDB)) return `${path}: Web Locks and IndexedDB are required`;
  }
  return undefined;
}

export interface JobRunner {
  /** The providers with the Node provider wrapped, so the runner hears each service's start. */
  wrap(providers: readonly RuntimeProvider[]): RuntimeProvider[];
  /** Run one fire of `job`; settles when its process ends (rejects on a non-zero exit). `signal` kills it. */
  run(name: string, job: JobSpec, at: Date, signal: AbortSignal): Promise<void>;
  /** Kill every running job; no job runs after. */
  dispose(): void;
}

/** The process host a job runs on: the Node provider's own (`run` with the service's identity). */
export type JobProcessHost = Pick<NodeServiceHost, 'run'>;

export function createJobRunner(runtime: JobProcessHost): JobRunner {
  const contexts = new Map<string, ServiceStartContext>();
  const specs = new Map<string, ServiceSpec>();
  const processes = new Set<ReturnType<JobProcessHost['run']>>();
  let disposed = false;
  const kill = (child: ReturnType<JobProcessHost['run']>) => (child.killTree ? child.killTree() : child.kill('SIGKILL'));

  return {
    wrap: (providers) =>
      providers.map((provider) =>
        provider.id !== 'node'
          ? provider
          : {
              ...provider,
              start(service, context) {
                specs.set(service.id, service);
                contexts.set(service.id, context);
                return provider.start(service, context);
              },
            },
      ),
    async run(name, job, _at, signal) {
      const serviceId = jobServiceOf(job);
      const context = contexts.get(serviceId);
      if (disposed || !context || signal.aborted || context.signal.aborted) return;
      const target = specs.get(serviceId);
      if (!target) throw new Error(`Scheduled service is unavailable: ${serviceId}`);
      const [program, ...args] = jobCommand(job, target.port);
      if (!program) throw new Error(`jobs.${name}: a directly executable command is required`);
      const child = runtime.run(program, args, { cwd: target.root ?? '/', env: context.env, identity: context.security });
      processes.add(child);
      const stop = () => kill(child);
      const timeout = setTimeout(stop, job.timeout ? parseDuration(job.timeout) : JOB_DEFAULT_TIMEOUT_MS);
      signal.addEventListener('abort', stop, { once: true });
      try {
        const drained = child.combinedOutput.pipeTo(new WritableStream({ write: () => undefined }));
        const [code] = await Promise.all([child.wait(), drained]);
        if (code !== 0) throw new Error(`job:${name} exited with ${code}`);
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', stop);
        processes.delete(child);
      }
    },
    dispose() {
      disposed = true;
      for (const child of processes) kill(child);
      processes.clear();
    },
  };
}
