/**
 * Readiness checks for services running on the in-browser Node runtime: a port
 * opening (the runtime's own server signals), and a health URL answering over
 * the runtime's in-runtime localhost — never the page's network.
 */
import type { PortChange, RuntimeProcess, SecurityContext, ServerAddress } from '@seanhogg/builderforce-webcontainers-core';
import type { ReadinessSpec } from '@seanhogg/builderforce-webcontainers-core/app';
import type { SpawnOptions } from '../node/processIdentity.js';
import { sleep, within } from './asyncHelpers.js';
import { exitWithin } from './stopService.js';

/** Who a readiness probe runs as: the service's identity, from its directory (so it is held to the service's quota and view). */
export interface ProbeIdentity {
  identity: SecurityContext;
  cwd: string;
}

/** The slice of a runtime (`startPreviewRuntime()`'s, or the core `Kernel` adapted) the Node provider uses. */
export interface NodeServiceHost {
  /** `options.identity`: who the process is (the service's minted identity); a host without identities ignores it. */
  run(command: string, args: string[], options?: SpawnOptions): RuntimeProcess;
  /** A server started listening on a port (or a dev script handed off to the preview). */
  onServerListening(listener: (server: ServerAddress) => void): () => void;
  /** A virtual server opened or closed its port. */
  onPortChange(listener: (change: PortChange) => void): () => void;
  /**
   * Send a request to a virtual server directly, without a process
   * (`PreviewRuntime.request`, the core `Kernel.request`). Without it, `http`
   * readiness probes from inside the runtime with a short `node -e` fetch.
   * `caller`: the probing service's identity (the port registry decides with it).
   */
  request?(port: number, request: { url: string }, caller?: SecurityContext): Promise<{ status: number } | undefined>;
  /**
   * Processes running, with their ports (`PreviewRuntime.listProcesses`). With
   * it, a service whose port another process still holds fails at once instead
   * of waiting out its readiness timeout.
   */
  listProcesses?(): ReadonlyArray<{ ports: readonly number[] }>;
  /** `PreviewRuntime.grantServiceState`: one service's own processes may write `dir` (a project path inside `/.bfwc`). A host without file scopes has nothing to grant. */
  grantServiceState?(context: SecurityContext, dir: string): void;
  /** A warning about a service, for its log (`PreviewRuntime.warn`). A host without the seam drops it. */
  warn?(context: SecurityContext, message: string): void;
}

/** 2xx and 3xx count as answering. */
export const isHealthy = (status: number) => status >= 200 && status < 400;

/** Whether some process of `host` listens on `port` (false when the host cannot tell). */
export const portHeld = (host: NodeServiceHost, port: number): boolean => host.listProcesses?.().some((info) => info.ports.includes(port)) ?? false;

/**
 * A program the runtime's Node runs: exits 0 when `GET url` is healthy, 1
 * otherwise. It sets `process.exitCode` and lets the event loop drain: a
 * `process.exit()` inside a promise callback would surface, under the
 * in-process `Kernel`, as the host's unhandled rejection.
 */
export function httpProbeScript(url: string): string {
  return (
    `fetch(${JSON.stringify(url)}).then(` +
    `(r) => { process.exitCode = r.status >= 200 && r.status < 400 ? 0 : 1; return r.body && r.body.cancel(); }, ` +
    `() => { process.exitCode = 1; });`
  );
}

/** Ask once, within `timeoutMs`, whether `http://localhost:<port><path>` is healthy, from inside the runtime. */
export async function probeHttp(host: NodeServiceHost, port: number, path: string, timeoutMs: number, as?: ProbeIdentity): Promise<boolean> {
  const url = path.startsWith('/') ? path : `/${path}`;
  if (host.request) {
    const response = await within(host.request(port, { url }, as?.identity), { ms: timeoutMs, onTimeout: () => undefined }).catch(() => undefined);
    return response !== undefined && isHealthy(response.status);
  }
  const probe = host.run('node', ['-e', httpProbeScript(`http://localhost:${port}${url}`)], as && { identity: as.identity, cwd: as.cwd });
  void probe.combinedOutput.cancel().catch(() => undefined);
  const code = await exitWithin(probe, timeoutMs);
  if (code === undefined) probe.kill('SIGKILL');
  return code === 0;
}

/** Probe until healthy; rejects when `signal` aborts (the process exited, the service stopped). */
export async function untilHttpHealthy(host: NodeServiceHost, port: number, path: string, intervalMs: number, signal: AbortSignal, as?: ProbeIdentity): Promise<void> {
  for (;;) {
    if (signal.aborted) throw new Error(`Gave up waiting for http://localhost:${port}${path}.`);
    if (await probeHttp(host, port, path, Math.max(intervalMs * 4, 2000), as)) return;
    await sleep(intervalMs, signal);
  }
}

/** What a started service shows of itself, for {@link untilReady}. */
export interface ReadinessSignals {
  /** The runtime's id, for the reason it cannot check a kind of readiness. */
  runtime: string;
  port?: number;
  started: Promise<void>;
  portOpen: Promise<void>;
  exit: Promise<number>;
  /** Resolves once `path` answers healthy; asked only after the port opened. */
  healthy(path: string): Promise<void>;
}

/** Resolves when the service meets `readiness`; rejects with the reason it cannot. */
export function untilReady(readiness: ReadinessSpec, { runtime, port, started, portOpen, exit, healthy }: ReadinessSignals): Promise<void> {
  const exitsBefore = (what: string) =>
    exit.then((code): never => {
      throw new Error(`Exited with code ${code} before ${what}.`);
    });
  switch (readiness.kind) {
    case 'port':
      return Promise.race([portOpen, exitsBefore(`opening port ${port}`)]);
    case 'http':
      return Promise.race([portOpen.then(() => healthy(readiness.path)), exitsBefore(`answering ${readiness.path}`)]);
    case 'exit-zero':
      return exit.then((code) => {
        if (code !== 0) throw new Error(`Exited with code ${code}.`);
      });
    case 'started':
      return started;
    case 'query':
      return Promise.reject(new Error(`The ${runtime} runtime cannot check "query" readiness.`));
  }
}
