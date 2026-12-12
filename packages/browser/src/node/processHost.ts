/**
 * The page side of the Node runtime: one Web Worker per process. The page owns
 * the master file system and the port table; each worker gets a snapshot of
 * the files at start — a pack cached across spawns plus the journal ops since
 * it (core vfs/snapshots.ts) — and writes flow both ways as batched ops (a worker's
 * write reaches the page, then every other worker; fsSync.ts). Children a worker spawns
 * (the shell running `node`, `child_process`) are started here too, so every
 * process — however deep — can be killed by terminating its worker. Ending a
 * process (exit, kill, dispose) ends its children too, unless spawned `detached`.
 *
 * A process's Worker kind follows its command, as the host's `ProcessKindPolicy`
 * routes it (processKinds.ts): with the Python runtime's policy, Python
 * commands run in a Python process Worker, everything else in a Node one. Both
 * speak the same protocol, so a shell's `python app.py` or Node's
 * `spawn('python')` is just another child.
 *
 * Responses from a worker's servers stream through here chunk by chunk (see
 * responseWire.ts); connections — upgraded (WebSockets) and raw TCP, to a
 * worker's servers or dialled by it — are relayed as raw bytes (connectionRelay.ts).
 * Each process's identity is assigned here at spawn (processIdentity.ts): its ports,
 * loopbacks and dials carry it, its application's quota admits it, and an application
 * process sees only its service's view of the file system (fsScope.ts).
 */
import {
  DEFAULT_ENV,
  PortRegistry,
  ServerEvents,
  PLATFORM_CONTEXT,
  WORKSPACE_CONTEXT,
  allocatePid,
  baseToProject,
  bufferResponse,
  normalizePath,
  createIpcEndpoint,
  deny,
  isApplicationId,
  runArguments,
  signalExitCode,
  toRuntimeProcess,
  type ByteChannel,
  type ChildHandle,
  type CodeScanVerdict,
  type HttpRequestData,
  type HttpResponseData,
  type HttpStreamResponse,
  type ProcessOptions,
  type RuntimeProcess,
  type SecurityContext,
  type ServiceResources,
  type ShieldDecision,
  type VfsSnapshots,
  type VirtualFileSystem,
} from '@seanhogg/builderforce-webcontainers-core';
import { ServiceGraphPolicy } from '@seanhogg/builderforce-webcontainers-core/app';
import type { HostToWorker, WorkerKind, WorkerToHost } from './protocol.js';
import { portPath } from './protocol.js';
import { NODE_ONLY, type ProcessKindPolicy } from './processKinds.js';
import { ResponseReceiver } from './responseWire.js';
import { ChildRelay, isChildMessage } from './childRelay.js';
import { ConnectionRelay, isConnectionMessage } from './connectionRelay.js';
import { WorkerSupply } from './workerSupply.js';
import { handOver } from './handOver.js';
import { FsSync } from './fsSync.js';
import { decisionFor, incompleteVerdict } from './writeScan.js';
import { SpawnRefusedError } from './processQuota.js';
import { ProcessIdentities, type ProcessShieldOptions, type SpawnOptions, type SpawnOrigin } from './processIdentity.js';
import { ProcessPorts } from './processPorts.js';
import { IngressLimit } from '../security/ingressLimit.js';
import { ViewSupplies } from './viewSupply.js';
import { hostPacks } from './blobPack.js';
import type { Proc } from './procRecord.js';
import { DevHandoffs } from './devHandoffs.js';
import { describeWorkerFailure, type WorkerFailureEvent } from '../workerFailure.js';
import { PRIVATE_TMP, privateHomeEnv } from './privateHome.js';
import { parseResourceReport, ProcessUsageLedger } from './processUsage.js';

/** The part of `Worker` the host uses — a real Worker, or an in-thread fake in tests. */
export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror?: ((event: WorkerFailureEvent) => void) | null;
  terminate(): void;
}

export interface ProcessHostOptions {
  fs: VirtualFileSystem;
  /** Where a process starts when `run` names no `cwd`. Default `/`. */
  cwd?: string;
  /** A process Worker of `kind` (as `kinds` routes the command), for an application's process (`applicationId`) or the workspace's (undefined). */
  createWorker(kind: WorkerKind, applicationId?: string): WorkerLike;
  /** Which Worker kind runs a command, and what that kind needs. Default: every process is Node. */
  kinds?: ProcessKindPolicy;
  /** Origin and base path previews are served under (`/__bfwc/<id>/`). */
  previewOrigin: string;
  /** The preview origin of an application's processes and ports (W10 control 1). Default: `previewOrigin` for all. Throws to refuse the application. */
  previewOriginOf?(applicationId: string): string;
  previewBase: string;
  /** The dev server's preview URL, for the `vite`/`react-scripts start` handoff. */
  previewUrl?: string;
  registry?: string;
  /** Cache npm tarballs in Cache Storage. Default true. */
  packageCache?: boolean;
  env?: Record<string, string>;
  /** How long a killed process may take to exit before its worker is terminated. Default 2000ms. */
  killGraceMs?: number;
  /** After a spawn, keep one spare Worker primed with the file system, so the next spawn sends only the changes since. Default true. */
  warmWorker?: boolean;
  /** Process quotas, file-system views and the decisions they report (Security Shield). */
  security?: ProcessShieldOptions;
}

/** A running process, as `listProcesses()` reports it. */
export interface ProcessInfo {
  pid: number;
  command: string;
  args: string[];
  cwd: string;
  /** Epoch ms. */
  startedAt: number;
  /** Ports its servers listen on. */
  ports: number[];
}

export class ProcessHost {
  /** The port policy: applications register their service graph here (`startApplicationRuntime`'s `portPolicy`). */
  readonly portPolicy = new ServiceGraphPolicy();
  /** Its refusals go to the shield's telemetry as the page-side caller. */
  readonly ports: PortRegistry;
  /** The request-body limit on loopback and host-API HTTP (control 3; the service worker bounds its own path). */
  private readonly ingress: IngressLimit;
  /** Servers listening, ports opening and closing. */
  readonly servers = new ServerEvents();
  /** The live dev-server handoffs, each its announcing process's (`devHandoffs`). */
  readonly handoffs = new DevHandoffs();
  private readonly procs = new Set<Proc>();
  private readonly stopPorts: () => void;
  /** Each process's servers and loopback requests, as itself. */
  private readonly served: ProcessPorts;
  /** Application processes' Workers and snapshots, per file-system view. */
  private readonly views: ViewSupplies;
  /** The processes' file systems kept in step with the page's, and the snapshots new ones start from. */
  private readonly fsSync: FsSync<Proc>;
  /** New processes' Workers: a primed spare when there is one, else a new Worker and the snapshot. */
  readonly workers: WorkerSupply;
  private readonly kinds: ProcessKindPolicy;
  /** The CPU of processes that ended, per service. */
  private readonly usage = new ProcessUsageLedger();
  /** Who each process is, its application's quota and its view of the file system. */
  private readonly identities: ProcessIdentities;

  constructor(private readonly options: ProcessHostOptions) {
    this.kinds = options.kinds ?? NODE_ONLY;
    const telemetry = options.security?.telemetry;
    this.ports = new PortRegistry({ policy: this.portPolicy, onDecision: telemetry?.portDecision });
    this.ingress = new IngressLimit({ telemetry, maxBodyBytes: options.security?.maxBodyBytes });
    this.identities = new ProcessIdentities(options.cwd ?? '/', options.security, options.fs);
    const onRefused = (context: SecurityContext | undefined, op: unknown, decision: ShieldDecision) => context && this.identities.refused(context, op, decision);
    // ONE pack pair for the page: the workspace's snapshots and every view's share one content store (REL-G017).
    const packs = hostPacks();
    this.fsSync = new FsSync(options.fs, {
      packs,
      send: (proc, ops) => this.post(proc, { type: 'fs', ops }),
      onRefused,
      scanner: options.security?.scanner,
      onScanned: (context, verdict) => this.reportVerdict(context, verdict),
    });
    this.workers = new WorkerSupply((kind) => options.createWorker(kind), this.fsSync.snapshots, options.warmWorker !== false);
    // An application's Workers start on its own preview origin when it has one.
    this.views = new ViewSupplies(options.fs, (kind, applicationId) => options.createWorker(kind, applicationId), options.warmWorker !== false, packs);
    this.served = new ProcessPorts(this.ports, (proc, message) => this.post(proc, message), (pid) => this.identityOf(pid), this.ingress);
    this.stopPorts = this.ports.watch(({ type, port }) => {
      const url = this.serverUrl(port);
      // Only to processes that may reach it: a process cannot list ports its policy hides (W10 control 4).
      for (const proc of this.procs) {
        const caller = this.identityOf(proc.pid);
        if (caller && this.ports.reaches(port, caller)) this.post(proc, { type: 'ports', open: type === 'open' ? [port] : [], closed: type === 'close' ? [port] : [] });
      }
      this.servers.portChanged({ type, port, url });
    });
  }

  /** What each new process starts from: one pack reused until the project outgrows it, plus the ops since. */
  get snapshots(): VfsSnapshots {
    return this.fsSync.snapshots;
  }

  serverUrl(port: number): string {
    return new URL(portPath(this.options.previewBase, port), this.originOf(this.ports.ownerOf(port)?.applicationId)).href;
  }

  /** The preview origin an application's processes and ports use (the shared one for the workspace and the platform). */
  private originOf(applicationId: string | undefined): string {
    return applicationId === undefined || !this.options.previewOriginOf ? this.options.previewOrigin : this.options.previewOriginOf(applicationId);
  }

  /** Start a command in its own Web Worker, as a stream-based {@link RuntimeProcess}. */
  run(command: string, args?: string[], options?: SpawnOptions): RuntimeProcess;
  run(command: string, options?: SpawnOptions): RuntimeProcess;
  run(command: string, argsOrOptions?: string[] | SpawnOptions, maybeOptions?: SpawnOptions): RuntimeProcess {
    const [args, options] = runArguments(argsOrOptions, maybeOptions) as [string[], SpawnOptions];
    return toRuntimeProcess(this.spawnChild(command, args, options), !!options.terminal);
  }

  /** A page-side start: the process is `options.identity` (default `workspace`). Throws EAGAIN when its application is over quota. */
  spawnChild(requested: string, requestedArgs: string[] = [], options: SpawnOptions = {}): ChildHandle {
    return this.spawn({ identity: options.identity }, requested, requestedArgs, options);
  }

  /** Who process `pid` is, as the page assigned it; undefined once it exited. */
  identityOf(pid: number): SecurityContext | undefined {
    return this.identities.identityOf(pid);
  }

  /** An application's service directories (absolute), known before any of its processes spawns (`FsScopes.declare`). */
  declareServiceRoots(applicationId: string, roots: readonly string[], owner?: object): void {
    this.identities.declareRoots(applicationId, roots, owner);
  }

  /** Paths (absolute) the services of an application that run in `root` read beside it (`ProcessIdentities.declareReads`). */
  declareServiceReads(applicationId: string, root: string, reads: readonly string[]): void {
    this.identities.declareReads(applicationId, root, reads);
  }

  /** A directory (absolute) inside a platform path that one service's own processes may write: where the platform keeps its state. */
  grantServiceState(context: SecurityContext, dir: string): void {
    this.identities.grantState(context, dir);
  }

  /** An application was disposed for good: forget its service directories (a stop or restart never does; `killApplication` keeps them). */
  forgetServiceRoots(applicationId: string, owner?: object): void {
    this.usage.forget(applicationId);
    this.identities.forgetRoots(applicationId, owner);
  }

  /** A service's measured CPU and memory: its live processes' latest reports plus the CPU of those that ended (`app.diagnostics()`). */
  resourceUsage(applicationId: string, serviceId: string): ServiceResources {
    const live = [...this.procs].filter((proc) => this.identities.attributedTo(proc.pid, applicationId, serviceId)).map((proc) => proc.usage);
    return this.usage.forService(applicationId, serviceId, live);
  }

  /** End every process of an application (of one of its services, given `serviceId`) now — `detached` ones included. */
  killApplication(applicationId: string, serviceId?: string): void {
    for (const proc of [...this.procs]) if (this.identities.attributedTo(proc.pid, applicationId, serviceId)) this.terminate(proc, signalExitCode('SIGKILL'));
    // The whole application ended: its views' mirrors, snapshots and warm spares go too (rebuilt if it spawns again).
    if (serviceId === undefined) {
      this.views.release(applicationId);
      this.identities.releaseViews(applicationId);
    }
  }

  private spawn(origin: SpawnOrigin, requested: string, requestedArgs: string[], options: ProcessOptions, ancestors: readonly number[] = []): ChildHandle {
    const cwd = options.cwd ?? this.options.cwd ?? '/';
    this.guardEntry(origin, requested, requestedArgs, cwd);
    const admitted = this.identities.admit(origin, cwd);
    // Decided before the process exists: an application refused a preview origin (previewOriginOf throws) leaves no record behind.
    const previewOrigin = this.originOf(admitted.context.applicationId);
    const pid = allocatePid();
    // An application process's HOME and TMPDIR are its service's private directories (made here, before its snapshot); what the
    // caller passes (the service's own env, a parent's) still wins.
    if (admitted.home && !this.options.fs.isDirectory(`${admitted.home}/${PRIVATE_TMP}`)) this.options.fs.mkdir(`${admitted.home}/${PRIVATE_TMP}`);
    const env = { ...DEFAULT_ENV, ...this.options.env, ...(admitted.home ? privateHomeEnv(admitted.home) : {}), ...options.env };
    // An application process's command is routed (shebangs, scripts read) on its view's mirror: nothing outside its subtree is read for it.
    const routeFs = admitted.view ? this.views.mirrorFor(admitted.view) : this.options.fs;
    const { kind, command, args } = this.kinds.route(requested, requestedArgs, { fs: routeFs, cwd, env });
    // An application process starts from its own view's supply: nothing outside the view is in its pack or spare.
    const { worker, snapshot } = (admitted.view ? this.views.supplyFor(admitted.view) : this.workers).take(kind);
    let resolveExit!: (code: number) => void;
    const exit = new Promise<number>((resolve) => (resolveExit = resolve));
    const proc: Proc = {
      ancestors,
      pid,
      kind,
      info: { pid, command, args: [...args], cwd, startedAt: Date.now() },
      worker,
      stdout: new Set(),
      stderr: new Set(),
      exited: false,
      resolveExit: (code) => {
        if (proc.exited) return;
        proc.exited = true;
        this.cleanup(proc);
        resolveExit(code);
      },
      registrations: new Map(),
      children: new ChildRelay((childCommand, childArgs, childOptions) => {
        this.fsSync.flush(); // the child must see every write made so far
        return this.spawn({ parent: pid }, childCommand, childArgs, childOptions, [...ancestors, pid]); // its parent's identity, whatever the Worker asked
      }, (message) => this.post(proc, message)),
      responses: new ResponseReceiver(),
      loopbacks: new Map(),
      connections: new ConnectionRelay(this.ports, (message) => this.post(proc, message), { pid, identityOf: (of) => this.identityOf(of) }),
    };
    if (options.ipc) proc.ipc = createIpcEndpoint((data) => this.post(proc, { type: 'ipc', data }), () => this.post(proc, { type: 'ipc-disconnect' }));
    this.identities.register(pid, admitted);
    this.procs.add(proc);
    this.fsSync.add(proc, { view: admitted.view, context: this.identityOf(pid) });
    worker.onmessage = (event) => this.onWorkerMessage(proc, event.data as WorkerToHost);
    worker.onerror = (event) => {
      // The whole cause (message, stack, failing module) and what the process was running: never a bare "failed".
      for (const l of proc.stderr) l(`Process worker failed (${[command, ...args].join(' ')}): ${describeWorkerFailure(event)}\n`);
      proc.resolveExit(1);
    };
    this.post(proc, {
      type: 'start',
      pid,
      command,
      args,
      cwd,
      env,
      terminal: options.terminal, ipc: options.ipc, thread: options.thread,
      snapshot,
      ports: ((self) => (self ? this.ports.reachablePorts(self) : []))(this.identityOf(pid)), // only what it may reach (W10 control 4)
      previewOrigin,
      previewBase: this.options.previewBase,
      previewUrl: this.options.previewUrl,
      registry: this.options.registry,
      // Applications cannot seed each other's installs because each runs on its own origin (separate Cache Storage), not because of this mode.
      // 'verified' adds that an application process reads, and writes, only self-verifying tarballs (a strong integrity hash in the key, re-checked on every read), never a packument or a URL-keyed entry.
      packageCache: this.options.packageCache === false ? false : admitted.view ? 'verified' : 'full',
      foreignCommands: this.kinds.foreignCommands,
      codeScan: this.options.security?.scanner ? { onIncomplete: this.options.security.onScanIncomplete ?? 'warn' } : undefined,
      ...this.kinds.startOptions(kind, this.identityOf(pid) ?? admitted.context),
    });

    return {
      pid,
      onStdout: (l) => (proc.stdout.add(l), () => proc.stdout.delete(l)),
      onStderr: (l) => (proc.stderr.add(l), () => proc.stderr.delete(l)),
      write: (data) => this.post(proc, { type: 'stdin', data }),
      closeStdin: () => this.post(proc, { type: 'stdin', data: null }),
      kill: (signal = 'SIGTERM') => this.kill(proc, signal),
      killTree: () => this.killTree(pid),
      resize: (cols, rows) => this.post(proc, { type: 'resize', cols, rows }),
      exit,
      ipc: proc.ipc?.endpoint,
    };
  }

  private killTree(pid: number): void {
    for (const proc of [...this.procs].reverse()) {
      if (proc.pid === pid || proc.ancestors.includes(pid)) this.terminate(proc, signalExitCode('SIGKILL'));
    }
  }

  /** Post a process-kind message (a training checkpoint, a save acknowledgement) to process `pid`; false when it is gone. */
  notify(pid: number, message: HostToWorker): boolean {
    const proc = [...this.procs].find((candidate) => candidate.pid === pid);
    if (!proc || proc.exited) return false;
    this.post(proc, message);
    return true;
  }

  /** Every process still running, oldest first — children started by a shell included. */
  list(): ProcessInfo[] {
    return [...this.procs].map((proc) => ({ ...proc.info, args: [...proc.info.args], ports: [...proc.registrations.keys()] }));
  }

  /** Dispatch an HTTP request to the server on `port` and wait for the whole response. `caller`: who asks (the port registry decides). A body over the limit is answered 413. */
  async request(port: number, request: HttpRequestData, caller?: SecurityContext): Promise<HttpResponseData | undefined> {
    const refused = this.ingress.refuse(port, request, caller ?? PLATFORM_CONTEXT, 'host');
    return refused ? bufferResponse(refused) : this.ports.requestBuffered(port, request, caller);
  }

  /** Dispatch an HTTP request to the server on `port` (the preview's `/__port/<port>/` path); resolves at the head, the body streaming. A body over the limit is answered 413. */
  async requestStream(port: number, request: HttpRequestData, caller?: SecurityContext): Promise<HttpStreamResponse | undefined> {
    return this.ingress.refuse(port, request, caller ?? PLATFORM_CONTEXT, 'host') ?? this.ports.request(port, request, caller);
  }

  /** Open an upgraded connection (a WebSocket) to the server on `port`; returns the client end. */
  upgrade(port: number, request: HttpRequestData, caller?: SecurityContext): ByteChannel | undefined {
    return this.ports.upgrade(port, request, caller);
  }

  dispose(): void {
    for (const proc of [...this.procs]) this.terminate(proc, signalExitCode('SIGKILL'));
    this.stopPorts();
    this.workers.dispose();
    this.views.dispose();
    this.fsSync.dispose();
  }

  /** Report a scan verdict that refused the code or could not finish, as the process it concerns (or the workspace). */
  private reportVerdict(context: SecurityContext | undefined, verdict: CodeScanVerdict): void {
    const found = decisionFor(verdict);
    if (found) this.identities.report(context ?? WORKSPACE_CONTEXT, found.decision, found.evidence);
  }

  /**
   * A process's `npm install` asks the page's scanner about a package before writing it. The process is
   * untrusted: whatever origin it claims, the scan is an `install`, and a scanner fault answers incomplete.
   */
  private async scanFor(proc: Proc, message: Extract<WorkerToHost, { type: 'scan' }>): Promise<void> {
    const scanner = this.options.security?.scanner;
    if (!scanner || !Array.isArray(message.subjects)) return;
    const subjects = message.subjects.filter((s) => typeof s?.path === 'string' && (typeof s.content === 'string' || s.content instanceof Uint8Array));
    let verdicts: readonly CodeScanVerdict[];
    try {
      verdicts = await scanner.scan('install', subjects);
    } catch {
      // error-logging: a scanner fault fails to INCOMPLETE (reported below as code.scan_incomplete), never to clean
      verdicts = subjects.map((s) => incompleteVerdict(s.path));
    }
    for (const verdict of verdicts) this.reportVerdict(this.identityOf(proc.pid), verdict);
    this.post(proc, { type: 'scan-result', scanId: message.scanId, verdicts: [...verdicts] });
  }

  /**
   * Before a process exists: refuse a command whose script (any argument that names a file) the scanner
   * blocked at its current version. A file still being scanned is reported `code.scan_incomplete` and runs:
   * a write is asynchronous to scan, so the window cannot be closed without making every spawn wait.
   */
  private guardEntry(origin: SpawnOrigin, command: string, args: readonly string[], cwd: string): void {
    if (!this.options.security?.scanner) return;
    const context = ('parent' in origin ? this.identityOf(origin.parent) : origin.identity) ?? WORKSPACE_CONTEXT;
    for (const token of [command, ...args]) {
      if (token.startsWith('-')) continue;
      const path = normalizePath(token.startsWith('/') ? token : `${cwd}/${token}`);
      if (this.fsSync.isBlocked(path)) {
        this.identities.report(context, deny('code.blocked'), { path });
        throw new SpawnRefusedError('code.blocked');
      }
      if (this.fsSync.isScanPending(path)) this.identities.report(context, deny('code.scan_incomplete'), { path });
    }
  }

  private kill(proc: Proc, signal: string): void {
    if (proc.exited) return;
    if (signal === 'SIGKILL') return this.terminate(proc, signalExitCode('SIGKILL'));
    this.post(proc, { type: 'kill', signal });
    // A process stuck in a loop never sees the signal: terminate its worker.
    setTimeout(() => {
      if (!proc.exited) this.terminate(proc, signalExitCode(signal));
    }, this.options.killGraceMs ?? 2000);
  }

  /** Stop a process now: its children first (sibling Workers that would outlive it), then its own Worker. */
  private terminate(proc: Proc, code: number): void {
    if (proc.exited) return;
    proc.children.killAll('SIGKILL');
    proc.worker.terminate();
    proc.resolveExit(code);
  }

  /**
   * A server announced by `proc`. The URL is the page's, never the Worker's: a
   * port this process registered is served at its owner's preview origin
   * (serverUrl); a port nobody listens on is a dev-server handoff, served at the
   * runtime's preview URL and recorded as THIS process's (`handoffs`, with its
   * page-side identity). A port another process listens on is not this one's to
   * announce. A handoff's root counts only within the process's own working
   * directory (the host confines it to the project too, host.ts). While one
   * application's handoff is live, another application's is refused
   * (`ingress.handoff_conflict`): it never takes over the shared preview.
   */
  private onListening(proc: Proc, message: Extract<WorkerToHost, { type: 'listening' }>): void {
    const port = Number(message.port);
    if (!Number.isInteger(port) || port <= 0 || port >= 65536) return;
    const handoff = !proc.registrations.has(port);
    if (handoff && this.ports.ownerOf(port)) return;
    const url = handoff ? this.options.previewUrl : this.serverUrl(port);
    if (!url) return;
    if (!handoff) return this.servers.announce({ port, url });
    const root = typeof message.root === 'string' && baseToProject(proc.info.cwd, message.root) !== undefined ? normalizePath(message.root) : undefined;
    const context = this.identityOf(proc.pid);
    // One application's live handoff is never replaced by another application's: the first keeps the shared preview.
    const rival = isApplicationId(context?.applicationId) ? this.handoffs.list().find((live) => isApplicationId(live.context?.applicationId) && live.context!.applicationId !== context!.applicationId) : undefined;
    if (rival) {
      this.identities.report(context!, deny('ingress.handoff_conflict'), { port, liveApplicationId: rival.context!.applicationId, livePort: rival.port });
      return;
    }
    this.handoffs.announce({ pid: proc.pid, port, ...(root === undefined ? {} : { root }), ...(context ? { context } : {}) });
    this.servers.announce(root === undefined ? { port, url } : { port, url, root });
  }

  private cleanup(proc: Proc): void {
    this.usage.retire(this.identityOf(proc.pid), proc.usage); // before the identity is released: its CPU stays with its service
    this.handoffs.end(proc.pid);
    this.served.close(proc);
    proc.connections.closeAll();
    proc.ipc?.closed();
    // Exited on its own: its children get SIGTERM (and the grace period), as a real parent's would.
    proc.children.killAll('SIGTERM');
    this.procs.delete(proc);
    this.identities.release(proc.pid);
    this.kinds.exited(proc.pid);
    this.fsSync.remove(proc);
    queueMicrotask(() => proc.worker.terminate());
  }

  private post(proc: Proc, message: HostToWorker): void {
    if (message.type === 'start') return handOver(proc.worker, message, () => proc.resolveExit(1)); // the file system travels here
    if (!proc.exited) proc.worker.postMessage(message);
  }

  private onWorkerMessage(proc: Proc, message: WorkerToHost): void {
    if (proc.exited) return; // its record is gone: a late message is never applied unscoped or unowned
    if (isChildMessage(message)) return proc.children.receive(message);
    if (isConnectionMessage(message)) return proc.connections.receive(message);
    switch (message.type) {
      case 'stdout':
        for (const l of proc.stdout) l(message.data);
        return;
      case 'stderr':
        for (const l of proc.stderr) l(message.data);
        return;
      case 'exit':
        this.fsSync.flush();
        return proc.resolveExit(message.code);
      case 'fs':
        return this.fsSync.applyFrom(proc, message.ops);
      case 'primed':
        return; // a spare's acknowledgement; WorkerSupply reads it before the spare becomes a process
      case 'usage':
        proc.usage = parseResourceReport(message.report) ?? proc.usage; // a malformed report keeps the last good one
        return;
      case 'ipc':
        return proc.ipc?.receive(message.data);
      case 'ipc-disconnect':
        return proc.ipc?.closed();
      case 'listen':
        return this.served.listen(proc, message);
      case 'unlisten':
        this.served.unlisten(proc, message.port);
        return this.handoffs.end(proc.pid, message.port); // a handoff withdrawn (interrupted) unlistens the port it announced
      case 'response-head':
      case 'response-chunk':
      case 'response-end':
        return proc.responses.receive(message);
      case 'loopback':
        return this.served.loopback(proc, message);
      case 'request-cancel':
        return proc.loopbacks.get(message.reqId)?.();
      case 'listening':
        return this.onListening(proc, message);
      case 'scan':
        return void this.scanFor(proc, message);
      default:
        // A message of one process kind (python-installed): its policy decides, knowing who sent it — from the
        // page-side record of this Worker, never the message. Each application writes only its own record
        // (keyed by its applicationId), so one cannot seed another's (or the terminal's) installs.
        {
          const identity = this.identityOf(proc.pid);
          if (identity) this.kinds.receive(proc.kind, message, identity);
        }
    }
  }
}
