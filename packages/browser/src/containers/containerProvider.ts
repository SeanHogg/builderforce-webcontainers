/**
 * The `container` runtime provider: runs a Linux image, or one built from the project's Dockerfile, as a service. Each
 * container is a virtual machine in its own Worker; its port, its volumes and what it may connect to are held here.
 */
import { requestOverChannel, upgradeOverChannel, joinChannels, normalizePath } from '@seanhogg/builderforce-webcontainers-core';
import {
  CONTAINER_RUNTIME, containerLimitsOf, readinessOf,
  type Acceptance, type ContainerBuildSpec, type ContainerLimits, type RuntimeProvider, type ServiceHandle, type ServiceSpec, type ServiceStartContext,
} from '@seanhogg/builderforce-webcontainers-core/app';
import { portHeld, untilHttpHealthy, untilReady, type NodeServiceHost } from '../app/nodeReadiness.js';
import type { WorkerLike } from '../node/processHost.js';
import type { PreviewRuntime } from '../runtimeOptions.js';
import { claimRuntimeLease, type ClaimedRuntimeLease, type LockManagerLike } from '../shared/runtimeLease.js';
import { buildContext, type ContextFiles } from './buildContext.js';
import { openContainer } from './containerSession.js';
import { containerKeyId, type ContainerKey, type ContainerStore } from './containerStore.js';
import { EGRESS_PORT, HOST_ADDRESS } from './guestNetwork.js';
import type { ImageSource } from './imageSource.js';
import type { BuildInput, ContainerSource, ExecResult } from './protocol.js';

const PROBE_INTERVAL_MS = 250;
const LOCAL_ADDRESS = /\b(?:localhost|127\.0\.0\.1):(\d{1,5})\b/g;
const AI_ADDRESS_SUFFIX = 'AI_BASE_URL';

/** The part of the runtime containers use. */
export type ContainerHost = NodeServiceHost & Pick<PreviewRuntime, 'listenService' | 'connect'> & {
  /** The project's files, by project path. */
  readonly fs: ContextFiles;
};

export interface ContainerProviderOptions {
  /** The host's project id: what volumes are kept under, with the application's and the service's. */
  projectId: string;
  images: ImageSource | { unavailable: string };
  createWorker(): WorkerLike;
  store: ContainerStore;
  /** `navigator.locks`: keeps a volume to one tab. */
  locks: LockManagerLike | undefined;
}

export interface ContainerInfo {
  /** What it runs: an image's name, or its Dockerfile's path. */
  source: string;
  limits: Required<ContainerLimits>;
  containerPort?: number;
  volumes: Record<string, string>;
}

/** What a container's handle offers beside every service's. */
export interface ContainerControls {
  exec(argv: string[]): Promise<ExecResult>;
  pause(): void;
  resume(): void;
  inspect(): ContainerInfo;
}

export function acceptsContainerService(service: ServiceSpec): Acceptance {
  const { container } = service;
  if (!container) return { ok: false, reason: `Service "${service.id}" has no "container" block.` };
  if (!container.image === !container.build) return { ok: false, reason: `Service "${service.id}" needs an image or a build, and not both.` };
  if (readinessOf(service).kind === 'query') return { ok: false, reason: `"query" readiness is for databases; service "${service.id}" runs in a container.` };
  return { ok: true };
}

/** The runtime ports the container may connect to: the services it depends on, and its model gateway. */
function outboundPortsOf(service: ServiceSpec, { env, services = [] }: ServiceStartContext): Set<number> {
  const needed = services.filter(({ id, port }) => port !== undefined && service.dependsOn?.includes(id));
  const blocked = needed.find(({ port }) => port === EGRESS_PORT);
  if (blocked) throw new Error(`A container cannot reach port ${EGRESS_PORT} of another service. Give "${blocked.id}" a different port.`);
  const usesModels = service.resourceUses?.some(({ type }) => type === 'ai');
  const gateways = usesModels ? Object.entries(env).flatMap(([name, value]) => (name.endsWith(AI_ADDRESS_SUFFIX) && URL.canParse(value) ? [Number(new URL(value).port)] : [])) : [];
  return new Set([...needed.map(({ port }) => port!), ...gateways]);
}

/** Inside the container `localhost` is the container, so an address of a port it may reach names the runtime instead. */
function containerEnv(env: Readonly<Record<string, string>>, ports: ReadonlySet<number>, containerPort: number | undefined): Record<string, string> {
  const pointed = Object.entries(env).map(([name, value]) => [name, value.replace(LOCAL_ADDRESS, (whole, port: string) => (ports.has(Number(port)) ? `${HOST_ADDRESS}:${port}` : whole))]);
  return { ...Object.fromEntries(pointed), ...(containerPort === undefined ? {} : { PORT: String(containerPort) }) };
}

const dockerfilePath = (build: ContainerBuildSpec): string => build.dockerfile ?? 'Dockerfile';

function buildInput(service: ServiceSpec, build: ContainerBuildSpec, host: ContainerHost): BuildInput {
  const context = build.context ?? service.root ?? '/';
  const directory = normalizePath(context);
  const dockerfile = host.fs.readText(normalizePath(`${directory}/${dockerfilePath(build)}`));
  if (dockerfile === undefined) throw new Error(`There is no ${dockerfilePath(build)} in ${context}.`);
  return { dockerfile, files: buildContext(host.fs, directory), target: build.target, args: build.args };
}

/** Identifies a build by everything it reads from the project. As with Docker, a base image's tag that moved does not rebuild. */
async function buildHash({ dockerfile, files, target, args }: BuildInput): Promise<string> {
  const sha256 = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)).toString();
  const digests = await Promise.all(Object.keys(files).sort().map(async (path) => [path, await sha256(files[path]!)]));
  return sha256(new TextEncoder().encode(JSON.stringify([dockerfile, target, Object.entries(args ?? {}).sort(), digests])));
}

export function createContainerProvider(host: ContainerHost, options: ContainerProviderOptions): RuntimeProvider {
  const { images, store } = options;

  async function claim(service: ServiceSpec, key: ContainerKey): Promise<ClaimedRuntimeLease | undefined> {
    if (!service.container!.volumes) return undefined;
    const lease = await claimRuntimeLease(options.locks, containerKeyId(key));
    if (lease.state.kind === 'owner') return lease;
    await lease.release();
    throw new Error(`The volumes of "${service.id}" are open in another tab. Close it, then start this service again.`);
  }

  async function sourceOf(service: ServiceSpec, source: ImageSource, key: ContainerKey): Promise<{ source: ContainerSource; inputHash?: string }> {
    const { image, build } = service.container!;
    if (!build) return { source: { kind: 'image', image: await source.pull(image!) } };
    const input = buildInput(service, build, host);
    const inputHash = await buildHash(input);
    const kept = await store.build(key, inputHash);
    return { source: kept ? { kind: 'built', image: kept } : { kind: 'build', build: input }, inputHash };
  }

  return {
    id: CONTAINER_RUNTIME,
    accepts: acceptsContainerService,
    async start(service, context): Promise<ServiceHandle & ContainerControls> {
      if ('unavailable' in images) throw new Error(images.unavailable);
      const { container, port } = service;
      const { volumes = {}, build, image } = container!;
      const readiness = readinessOf(service);
      if (port !== undefined && portHeld(host, port)) throw new Error(`Port ${port} is already in use by another process.`);
      const containerPort = port === undefined ? undefined : (container!.containerPort ?? port);
      const ports = outboundPortsOf(service, context);
      const limits = containerLimitsOf(container!);
      const key: ContainerKey = { projectId: options.projectId, specProjectId: context.projectId ?? '', serviceId: service.id };

      const lease = await claim(service, key);
      try {
        // Downloads happen here, before the readiness timeout starts to count.
        const [boot, saved, { source, inputHash }] = await Promise.all([images.boot(), store.volumes(key, Object.keys(volumes)), sourceOf(service, images, key)]);
        context.signal.throwIfAborted();
        const session = openContainer({
          worker: options.createWorker(),
          images,
          start: {
            type: 'start', name: service.id, source, boot, limits, containerPort, mounts: volumes, volumes: saved,
            command: { command: service.command, args: service.args },
            env: containerEnv(context.env, ports, containerPort),
            hostNames: service.dependsOn ?? [],
            outboundPorts: [...ports],
          },
          connect: (target) => host.connect(target, context.security),
          async saveVolume(name, archive) {
            if (lease?.state.kind !== 'owner' || !lease.assertFence(lease.state.fencingToken)) throw new Error('another tab has taken it over.');
            await store.saveVolume(key, name, archive);
          },
          saveBuild: (built) => store.saveBuild(key, inputHash!, built),
        });

        let url: string | undefined;
        const stopFollowing = host.onPortChange((change) => {
          if (change.port === port) url = change.type === 'open' ? change.url : undefined;
        });
        let listener: { close(): void } | undefined;
        const portOpen = session.listening.then(() => {
          const name = `localhost:${port}`;
          listener = host.listenService(port!, {
            connection: (socket) => joinChannels(session.dial(), socket),
            http: (request) => requestOverChannel(session.dial(), request, name),
            upgrade: (request, socket) => upgradeOverChannel(session.dial(), request, socket, name),
          }, context.security);
        });
        const probing = new AbortController();
        const stopProbing = () => probing.abort();
        context.signal.addEventListener('abort', stopProbing, { once: true });
        const exit = session.exit.then(async (code) => {
          stopProbing();
          context.signal.removeEventListener('abort', stopProbing);
          listener?.close();
          stopFollowing();
          // Before the exit is told, so a restart finds the volumes free.
          await lease?.release();
          return code;
        });

        let ready: Promise<void> | undefined;
        const untilServiceReady = () =>
          Promise.race([
            session.failure,
            untilReady(readiness, {
              runtime: CONTAINER_RUNTIME, port, portOpen, exit, started: session.started,
              healthy: (path) => untilHttpHealthy(host, port!, path, PROBE_INTERVAL_MS, probing.signal, { identity: context.security, cwd: service.root ?? '/' }),
            }),
          ]);
        return {
          output: session.output,
          ready: () => (ready ??= untilServiceReady()),
          wait: () => exit,
          kill: (signal = 'SIGTERM') => session.signal(signal),
          url: () => url,
          resources: session.resources,
          exec: session.exec,
          pause: session.pause,
          resume: session.resume,
          inspect: () => ({ source: image ?? dockerfilePath(build!), limits, containerPort, volumes: { ...volumes } }),
        };
      } catch (error) {
        await lease?.release();
        throw error;
      }
    },
  };
}
