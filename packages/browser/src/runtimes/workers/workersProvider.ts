/**
 * The `workers` runtime provider: a Cloudflare Worker running in the browser
 * runtime, without workerd. `wrangler dev` is not run; a service on this runtime
 * is a Worker project (its `wrangler.toml` names `main` and the bindings), and
 * the provider
 *
 * 1. reads `wrangler.toml` from the service's root,
 * 2. bundles `main` with the host's esbuild-wasm (the tsconfig `paths` of `tsconfig = "..."` in the wrangler file, else the
 *    service's `tsconfig.json` / `jsconfig.json`: `pickTsconfig`, the choice the linked-package readers make too), the platform modules replaced
 *    by shims (`shims/`), plus a server that turns each request into
 *    `worker.fetch(request, env, ctx)`,
 * 3. runs that bundle as a Node process (the Node provider's `start`, so the
 *    readiness, port and restart behaviour are a Node service's).
 *
 * Step 2 is the provider's `prepare`: it runs once the installs are done, while the service still waits for its migration
 * and sibling Workers, and `start` runs the bundle it built (preparedBundles.ts: the same bundle while nothing it read has
 * changed, so a restart does not bundle again either).
 *
 * The command is `wrangler dev` with the flags this runtime knows:
 * `--config <file>`, `--generate-secret NAME` (repeatable: a random value for a
 * secret nothing supplied, for this launch only; never logged or stored) and
 * `--crons` (run the `[triggers]` crons on a timer; off by default).
 * KV, R2, Durable Objects (with storage, alarms and WebSockets), service bindings to the application's other Workers
 * (serviceBindings.ts) and `[vars]` / `.dev.vars` are provided; Containers answer 503. A KV, R2 or Durable Object's
 * data is kept under `/.bfwc/workers/<service>/`, outside the service's root.
 */
import { readinessOf, type Acceptance, type RuntimeProvider, type ServiceSpec, type ServiceStartContext } from '@seanhogg/builderforce-webcontainers-core/app';
import { projectToBase, resolveFrom, type Bundler, type VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { createNodeProvider, type NodeProviderOptions } from '../../app/nodeProvider.js';
import type { NodeServiceHost } from '../../app/nodeReadiness.js';
import { createEsbuildWasmBundler } from '../../esbuildWasm.js';
import { pickTsconfig } from '../../shared/localLinks.js';
import { bundleWorker } from './bundleWorker.js';
import { createCacheStorageBundleStore, type BundleStore } from './bundleStore.js';
import { createPreparedBundles } from './preparedBundles.js';
import { readWorkerConfig, readWorkerLinks, type WorkerConfig } from './wranglerConfig.js';
import { resolveServiceBindings, type BindableService } from './serviceBindings.js';

export interface WorkersProviderOptions extends NodeProviderOptions {
  /** The project's files: where `wrangler.toml` and the Worker's sources are read, and the bundle is written. */
  fs: VirtualFileSystem;
  /** Default: esbuild-wasm, loaded on first use. */
  bundler?: () => Promise<Bundler>;
  /**
   * The project's directory as its processes see it (`PreviewRuntime.root`; default `/`). `fs` addresses the project from `/`;
   * the Worker's process sees it below this, so every path handed to that process (the bundle, its state, a module left out of
   * the bundle) is given below it.
   */
  root?: string;
  /** Where bundles are kept across launches (bundleStore.ts). Default: the browser's Cache Storage. */
  bundleStore?: BundleStore;
}

export interface WorkersInvocation {
  config: string;
  generateSecrets: string[];
  runCrons: boolean;
}

const DEFAULT_CONFIG = 'wrangler.toml';

/** `[wrangler] [dev] [--config f] [--generate-secret NAME]… [--crons]`, or why it is not one. */
export function parseWorkersCommand(service: ServiceSpec): { ok: true; invocation: WorkersInvocation } | { ok: false; reason: string } {
  const words = [service.command, ...(service.args ?? [])].filter((word): word is string => !!word);
  if (words[0] === 'wrangler') words.shift();
  if (words[0] === 'dev') words.shift();
  const invocation: WorkersInvocation = { config: DEFAULT_CONFIG, generateSecrets: [], runCrons: false };
  for (let at = 0; at < words.length; at++) {
    const flag = words[at]!;
    const value = flag === '--config' || flag === '--generate-secret' ? words[++at] : undefined;
    if ((flag === '--config' || flag === '--generate-secret') && !value) return { ok: false, reason: `Service "${service.id}": ${flag} needs a value.` };
    if (flag === '--config') invocation.config = value!;
    else if (flag === '--generate-secret') {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value!)) return { ok: false, reason: `Service "${service.id}": "${value}" is not a variable name.` };
      invocation.generateSecrets.push(value!);
    } else if (flag === '--crons') invocation.runCrons = true;
    else return { ok: false, reason: `Service "${service.id}": the workers runtime does not know "${flag}". It takes --config, --generate-secret NAME and --crons.` };
  }
  return { ok: true, invocation };
}

/** What the server shim needs to run a Worker: its bindings and where its state and secrets come from. */
export interface WorkerRuntimeConfig {
  bindings: WorkerConfig['bindings'];
  crons: string[];
  /** The service's root: `.dev.vars` is read from it. */
  root: string;
  /** Where KV, R2 and Durable Object data is kept. */
  stateDir: string;
  generateSecrets: string[];
  runCrons: boolean;
}

/** The generated entry module: the Worker's `main`, served by the runtime's server. */
export function workerEntrySource(main: string, config: WorkerRuntimeConfig): string {
  return `import * as mod from ${JSON.stringify(main)};\nimport { serve } from 'bfwc:server';\nserve({ mod, config: ${JSON.stringify(config)} });\n`;
}

/** The application's services, each with the Worker `name` its wrangler config gives (none for a service on another runtime). */
export function bindableServices(fs: VirtualFileSystem, services: readonly ServiceSpec[]): BindableService[] {
  return services.map((spec) => {
    if (spec.runtime !== 'workers') return { spec };
    const parsed = parseWorkersCommand(spec);
    if (!parsed.ok) return { spec }; // that service's own start declines it, with the reason: it runs no Worker to bind to
    const { name } = readWorkerLinks(fs, spec.root ?? '/', parsed.invocation.config);
    return name ? { spec, workerName: name } : { spec };
  });
}

/** `config` with its service bindings resolved (`resolveServiceBindings`: throws for one no sibling answers); `config` itself when it has none. */
export function withServiceBindings(service: ServiceSpec, config: WorkerConfig, bindings: ReturnType<typeof readWorkerLinks>['services'], siblings: () => BindableService[]): WorkerConfig {
  if (bindings.length === 0) return config;
  return { ...config, bindings: { ...config.bindings, services: resolveServiceBindings(service, bindings, siblings()) } };
}

export function acceptsWorkersService(service: ServiceSpec, fs?: VirtualFileSystem): Acceptance {
  const decline = (reason: string): Acceptance => ({ ok: false, reason });
  if (service.type !== 'application') return decline(`The workers runtime runs application services; "${service.id}" is a ${service.type} service.`);
  if (service.port === undefined) return decline(`Service "${service.id}": a Worker needs a port to serve on.`);
  const readiness = readinessOf(service).kind;
  if (readiness === 'query' || readiness === 'exit-zero') return decline(`"${readiness}" readiness does not fit a Worker; service "${service.id}" is ready on "http" or "port".`);
  const parsed = parseWorkersCommand(service);
  if (!parsed.ok) return decline(parsed.reason);
  const config = resolveFrom(service.root ?? '/', parsed.invocation.config);
  if (fs && !fs.isFile(config)) return decline(`Service "${service.id}": ${config} does not exist.`);
  return { ok: true };
}

/** `host` is the runtime (`startPreviewRuntime()`'s): the bundle runs as a process of it. */
export function createWorkersProvider(host: NodeServiceHost, options: WorkersProviderOptions): RuntimeProvider {
  const { start: startNode } = createNodeProvider(host, options);
  const createBundler = options.bundler ?? createEsbuildWasmBundler;
  /** One bundler for every Worker of the runtime: its bundles run one at a time (bundleWorker.ts). A failed load is tried again. */
  let bundler: Promise<Bundler> | undefined;
  const loadBundler = (): Promise<Bundler> =>
    (bundler ??= createBundler().catch((error: unknown) => {
      bundler = undefined;
      throw error;
    }));
  const bundles = createPreparedBundles(options.fs, options.bundleStore ?? createCacheStorageBundleStore());
  const stateDirOf = (service: ServiceSpec) => `/.bfwc/workers/${service.id}`;
  const inProcess = (path: string) => projectToBase(options.root ?? '/', path);

  /** The service's bundle: the one `prepare` built (or is building) when it is still current, else a new one. */
  function bundleOf(service: ServiceSpec, context: ServiceStartContext): Promise<string> {
    const parsed = parseWorkersCommand(service);
    if (!parsed.ok) return Promise.reject(new Error(parsed.reason));
    const { invocation } = parsed;
    const root = service.root ?? '/';
    const config = withServiceBindings(service, readWorkerConfig(options.fs, root, invocation.config), readWorkerLinks(options.fs, root, invocation.config).services, () => bindableServices(options.fs, context.services ?? []));
    const stateDir = stateDirOf(service);
    const entrySource = workerEntrySource(config.main, { bindings: config.bindings, crons: config.crons, root: inProcess(root), stateDir: inProcess(stateDir), generateSecrets: invocation.generateSecrets, runCrons: invocation.runCrons });
    const tsconfig = config.tsconfig ?? pickTsconfig(root, (path) => options.fs.isFile(path));
    const outDir = `${stateDir}/dist`;
    return bundles.get(`${context.projectId ?? ''}/${service.id}`, JSON.stringify([entrySource, tsconfig, outDir]), async (inputs) =>
      bundleWorker({ fs: options.fs, bundler: await loadBundler(), entrySource, tsconfig, outDir, inProcess, onRead: (path) => inputs.record(path), onWrite: (path) => inputs.wrote(path), onWarning: (message) => host.warn?.(context.security, message) }));
  }

  return {
    id: 'workers',
    accepts: (service) => acceptsWorkersService(service, options.fs),
    // The bundle needs the installed packages, not the database or the sibling Workers: it is built as soon as the installs finish.
    prepare: async (service, context) => {
      await bundleOf(service, context);
    },
    async start(service, context) {
      // The Worker's KV, R2 and Durable Object data: `/.bfwc` is read-only to application processes, this one directory is its own.
      host.grantServiceState?.(context.security, stateDirOf(service));
      const bundle = await bundleOf(service, context);
      return startNode({ ...service, command: 'node', args: [inProcess(bundle)] }, context);
    },
  };
}
