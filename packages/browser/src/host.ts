import { serviceRootsInBase } from './node/serviceRoots.js';
import {
  ATTRIBUTION_OFF_MARKER,
  DevServer,
  attributionFromMarker,
  dirname,
  PortCookieJars,
  baseToProject,
  buildProject,
  projectToBase,
  runArguments,
  rootedFileSystem,
  exportZip,
  importZip,
  normalizePath,
  textResponse,
  type PreviewUpdate,
  type ProcessOptions,
  type SecurityContext,
} from '@seanhogg/builderforce-webcontainers-core';
import { PREVIEW_ID, previewBase, randomNonce } from './protocol.js';
import { createPageFileSystem } from './pageFileSystem.js';
import { createProcessHost, databaseWorkerFactory, trackWorkers } from './node/index.js';
import { createPythonProcessKind } from './runtimes/python/pythonProcessKind.js';
import { createPhpProcessKind } from './runtimes/php/phpProcessKind.js';
import { createDotnetProcessKind } from './runtimes/dotnet/dotnetProcessKind.js';
import { createRustProcessKind } from './runtimes/rust/rustProcessKind.js';
import { listenToPreview } from './previewMessages.js';
import { listenToPreviewBridge } from './previewBridge.js';
import { openRelay, relayTransport, sameOriginTransport, type PreviewTransport } from './transport.js';
import { attachPreview } from './previewAttach.js';
import { checkPreviewOrigins } from './previewOrigin.js';
import { hostFrameAncestors, relayConfigUrl } from './relayConfig.js';
import { createShieldTelemetry } from './security/shieldTelemetry.js';
import { createListeners } from './app/listeners.js';
import { createPreviewOrigins } from './previewOrigins.js';
import { createPreviewIngress, type PreviewIngress } from './previewIngress.js';
import { createEsbuildWasmBundler, createEsbuildWasmTransformer } from './esbuildWasm.js';
import { createCdnComponentCompilers } from './componentCompilers.js';
import { createCdnStyleCompilers } from './styleCompilers.js';
import { watchForPreviewUpdates } from './previewUpdates.js';
import { cdnOriginsOf, createPreviewEgress } from './previewEgress.js';
import { offlineCdnFactory } from './offlineCdn.js';
import { createDiagnostics, observeHostRequests } from './diagnostics.js';
import type { PreviewRuntime, PreviewRuntimeOptions, SameOriginOptions } from './runtimeOptions.js';

export { toWire } from './previewAttach.js';
export type { CommonRuntimeOptions, PreviewRuntime, PreviewRuntimeOptions, RelayOptions, RuntimeBuildOptions, SameOriginOptions } from './runtimeOptions.js';

const DEFAULT_ROOT = '/home/project';

function randomId(): string {
  return globalThis.crypto?.randomUUID?.().replace(/-/g, '').slice(0, 16) ?? Math.random().toString(36).slice(2, 18);
}

/**
 * Boot a preview runtime in this page: a virtual file system, a dev server over
 * it, and a service worker that routes the preview iframe's requests back here.
 *
 * Needs a secure context (https or localhost) for the service worker — and
 * nothing else: no cross-origin isolation headers, no SharedArrayBuffer. Pass
 * `relayUrl` to serve the preview from its own origin (see `RelayOptions`);
 * same-origin previews are refused unless `unprotectedSameOrigin` is set.
 */
export async function startPreviewRuntime(options: PreviewRuntimeOptions): Promise<PreviewRuntime> {
  const id = options.id ?? randomId();
  if (!PREVIEW_ID.test(id)) throw new Error(`Preview id "${id}" may only contain letters, digits, "_" and "-".`);

  // ONE telemetry per runtime: every page-side chokepoint reports to it; its sink is the embedder's.
  const telemetry = createShieldTelemetry({ sink: options.security?.sink });
  // W10 control 10: refused before anything boots when the preview would share this page's origin.
  checkPreviewOrigins(options, location.origin, telemetry);
  const cdnOrigins = cdnOriginsOf(options.cdn);
  const diagnostics = createDiagnostics({ cdnOrigins });
  // Observed from the start, so the boot's CDN/compiler requests are seen before the browser's resource-timing buffer fills.
  const stopHostRequests = observeHostRequests(diagnostics, cdnOrigins);
  const startDone = diagnostics.begin('runtime.start');
  /** The egress a preview origin's responses may reach (host-side; never from an attach): the package CDN's origins plus the embedder's. */
  const previewEgress = createPreviewEgress(options);
  // The shared origin's worker takes its egress, report endpoint and CSP mode from its own URL (`relayConfig`).
  // `ancestors`: who may frame the previews. The worker replaces an app's own framing controls with them, so the embedder's gate must vouch for each.
  const frameAncestors = hostFrameAncestors(location.origin, options.previewFrameAncestors);
  const sharedConfig = { egress: previewEgress(undefined), cdn: cdnOrigins, report: options.cspReportUrl, cspMode: options.previewCspMode, ancestors: frameAncestors };
  const transport = await diagnostics.time(
    'serviceWorker.ready',
    options.relayUrl
      ? relayTransport(relayConfigUrl(options.relayUrl, sharedConfig, location.href))
      : sameOriginTransport(relayConfigUrl((options as SameOriginOptions).serviceWorkerUrl, sharedConfig, location.href), options.scope),
  ).catch((error: unknown) => {
    stopHostRequests();
    throw error;
  });

  const base = previewBase(transport.scope, id);
  // Every bridge this runtime injects carries it; preview messages without it are refused.
  const nonce = randomNonce();
  const root = normalizePath(options.root ?? DEFAULT_ROOT);
  // Processes see the whole tree; everything else sees the project as `/`.
  const files = createPageFileSystem();
  const fs = rootedFileSystem(files, root);
  const components = options.components ?? createCdnComponentCompilers();
  const styles = options.styles ?? createCdnStyleCompilers();
  /** Run in every preview page: dev-server documents and pages virtual servers serve alike. */
  let previewScripts: string[] = [...(options.previewScripts ?? [])];
  let server: DevServer;
  try {
    const transformer = options.transformer ?? (await diagnostics.time('compiler.load', createEsbuildWasmTransformer()));
    server = new DevServer({ fs, transformer, base, cdn: offlineCdnFactory(options.cdn, options.cdnCache), components, styles, attribution: attributionFromMarker(files, options.attribution), previewScripts, previewNonce: nonce, hot: options.hot, page: options.page });
  } catch (error) {
    stopHostRequests();
    transport.dispose();
    throw error;
  }

  const previewUrl = new URL(base, transport.origin).href;
  /** Attaches this runtime's previews to an application relay as it opens (control 1); set once the process host exists. */
  let attachTo: (relay: PreviewTransport, applicationId: string) => () => void = () => () => undefined;
  const origins = createPreviewOrigins({
    shared: transport,
    relayUrl: options.relayUrl,
    embeddingOrigin: location.origin,
    previewOrigin: options.previewOrigin,
    sharedPreviewOrigin: options.sharedPreviewOrigin ?? (options.unprotectedSameOrigin ? 'unprotected' : undefined),
    previewEgress,
    cdnOrigins,
    cspReportUrl: options.cspReportUrl,
    cspMode: options.previewCspMode,
    frameAncestors,
    runtimeId: id,
    workerPolicy: options.workerPolicy,
    createWorker: options.node?.createWorker,
    open: openRelay,
    onOpened: (relay, applicationId) => attachTo(relay, applicationId),
    telemetry,
  });
  // In relay mode processes run on the preview origin (the relay starts them; with `previewOrigin`, the application's own relay), never the host's;
  // a custom `node.createWorker` is handed each application's origin and policy (`WorkerTarget`).
  const node = { ...options.node, createWorker: origins.createWorker };
  // Python commands run in Python process Workers (Pyodide), PHP commands in PHP ones (php-wasm), .NET commands in .NET ones (Mono), beside the Node ones.
  // Memory cannot be shared with a Worker behind a relay or on another origin: training's shared checkpoint flag is off there
  // (a SharedArrayBuffer in the start message could not cross). A custom `node.createWorker` is the embedder's to judge (`sharedFlags`).
  const relayed = !!options.relayUrl || origins.enabled;
  const pythonOptions = options.python?.training && relayed ? { ...options.python, training: { ...options.python.training, sharedFlags: false } } : options.python;
  const python = createPythonProcessKind(pythonOptions);
  const php = createPhpProcessKind(options.php, python);
  // Prebuilt wasm32-wasip1 modules (and the declined cargo/rustc) run in Rust process Workers.
  const kinds = createRustProcessKind(createDotnetProcessKind(options.dotnet, php));
  // Control 1: an application gets its own preview origin, or — only with the named opt-out — shares the relay's (`origins.originOf` refuses or announces it, before the process exists).
  // A service's warnings (its linked-package list cut short) go to whoever listens: the application runtime writes them into the service's log.
  const warnings = createListeners<{ context: SecurityContext; message: string }>();
  const processes = createProcessHost({ fs: files, cwd: root, base, origin: transport.origin, originOf: origins.originOf, previewUrl, options: node, kinds, security: { telemetry, scanner: options.security?.scanner, onScanIncomplete: options.security?.onScanIncomplete, onWarning: (context, message) => warnings.emit({ context, message }) } });
  // Training checkpoints and save acknowledgements reach a process through the host.
  python.training?.connect((pid, message) => processes.notify(pid, message));
  // Databases never run where processes do in relay mode: their Workers start on this (host) origin.
  const databaseWorkers = trackWorkers(databaseWorkerFactory(options.node));

  const cookies = new PortCookieJars();
  /** Whether a request that came through `origin` may reach `port`: only through its owner's preview origin. */
  const admitPort = (origin: string, port: number) => {
    if (processes.ports.isExclusive(port)) return false; // an owner-only port (the AI gateway) is on no preview origin
    if (origins.mayServe(origin, processes.ports.ownerOf(port))) return true;
    // The asker is a preview document on `origin`: no process of ours, so unattributed; the port's owner is evidence.
    const owner = processes.ports.ownerOf(port);
    telemetry.report('ingress.app_origin_mismatch', undefined, { port, origin, ownerApplicationId: owner?.applicationId ?? null });
    return false;
  };
  /** The project directory the live handoff serves (`/`: the whole project — no handoff, or one outside the project). */
  const handoffServed = (directory: string | undefined) => (directory === undefined ? undefined : baseToProject(root, directory)) ?? '/';
  /**
   * The application whose frontend the live dev-server handoff serves: the shared dev server serves it. Only when the
   * announcing process is that application's frontend service and the served directory is its own (`ingress.handoffApplication`).
   */
  const handoffApplication = () => {
    const live = processes.handoffs.current();
    return live ? ingress.handoffApplication(live.context, handoffServed(live.root)) : undefined;
  };
  // Applications' ingress tables (registered from their specs by `startApplicationRuntime`), per preview origin.
  const ingress: PreviewIngress = createPreviewIngress({
    ownerOf: (port) => processes.ports.ownerOf(port),
    handoffApplication,
    onSharedOrigin: (applicationId) => origins.mayServe(transport.origin, { applicationId, serviceId: '' }),
  });
  const attachOn = (relay: PreviewTransport, devServer?: DevServer, applicationId?: string) =>
    attachPreview({
      transport: relay,
      id,
      server: devServer,
      processes,
      cookies,
      scripts: () => previewScripts,
      bridgeNonce: nonce,
      mayServePort: (port) => admitPort(relay.origin, port),
      ingress: ingress.view(applicationId),
    });
  // The shared origin serves the dev server; an application's own origin only that application's ports.
  const stopAttach = attachOn(transport, server);
  attachTo = (relay, applicationId) => attachOn(relay, undefined, applicationId);

  // Every frame showing this preview hears what each burst of edits changed.
  const sendAll = (update: PreviewUpdate) => {
    for (const relay of origins.transports()) relay.send(base, update);
  };
  const reload = () => sendAll({ type: 'reload' });

  // A dev-server handoff (`vite`, `ng serve`) serves its own directory — a frontend in `/web` beside an `/api` —
  // at the preview URL, for as long as the process that announced it lives (or until it is interrupted); then the
  // handoff before it is in force again, else the whole project. Confined to the project: a directory outside it
  // serves the project as without a handoff, so a handoff only ever narrows what is served. Open previews reload.
  const stopRoots = processes.handoffs.onChange(() => {
    const served = handoffServed(processes.handoffs.current()?.root);
    if (served !== server.servedRoot) {
      server.setRoot(served);
      reload();
    }
    ingress.refresh(); // the shared origin's table follows the live handoff's application
  });
  const stopWatching = options.liveReload === false ? undefined : watchForPreviewUpdates(fs, server, sendAll);

  const previewMessages = listenToPreview(window, origins.accepts, base, nonce);
  // Diagnostics: what previews report (this page's own requests are observed from the start, above).
  previewMessages.onCspViolation((violation) => diagnostics.cspViolation(violation));
  previewMessages.onTiming((timing) => diagnostics.previewTiming(timing));
  // WebSockets and document.cookie for virtual servers, which a service worker cannot carry.
  const bridge = listenToPreviewBridge(window, origins.accepts, base, { upgrade: (port, request) => processes.upgrade(port, request), cookies, nonce, admitPort, telemetry });
  startDone();

  return {
    id,
    url: previewUrl,
    fs,
    root,
    server,
    phpPlatform: php.platform,
    pythonTraining: python.training,
    writeTree: (files, at) => fs.writeTree(files, at),
    // With the project at `/`, the hidden badge marker's directory is inside it: never ship it in a download.
    exportZip: (zipOptions) =>
      exportZip(fs, root === '/' ? { ...zipOptions, exclude: [...(zipOptions?.exclude ?? []), dirname(ATTRIBUTION_OFF_MARKER).slice(1)] } : zipOptions),
    importZip: (zip, at, limits) => importZip(fs, zip, at, limits),
    reload,
    profile: () => server.profile(),
    async build(buildOptions = {}) {
      const bundler = options.bundler ?? (await createEsbuildWasmBundler());
      return buildProject({ files: fs, bundler, cdn: options.cdn, components, styles, base: buildOptions.base, minify: buildOptions.minify });
    },
    onError: (listener) => previewMessages.onError(listener),
    onPreviewConsole: (listener) => previewMessages.onConsole(listener),
    onCspViolation: (listener) => previewMessages.onCspViolation(listener),
    diagnostics: () => diagnostics.snapshot(),
    setPreviewScripts(scripts) {
      previewScripts = [...scripts];
      server.setPreviewScripts(previewScripts);
      reload();
    },
    run(command: string, argsOrOptions?: string[] | ProcessOptions, maybeOptions?: ProcessOptions) {
      const [args, runOptions] = runArguments(argsOrOptions, maybeOptions);
      return processes.run(command, args, runOptions.cwd === undefined ? runOptions : { ...runOptions, cwd: projectToBase(root, runOptions.cwd) });
    },
    onServerListening: (listener) => processes.servers.onListening(listener),
    onPortChange: (listener) => processes.servers.onPortChange(listener),
    listProcesses: () => processes.list().map((info) => ({ ...info, cwd: baseToProject(root, info.cwd) ?? info.cwd })),
    request: (port, request, caller) => processes.request(port, { method: 'GET', headers: {}, body: null, ...request }, caller),
    listenTcp: (port, accept, owner) => processes.ports.listen(port, async () => textResponse(502, 'Not an HTTP server'), undefined, accept, owner),
    listenService: (port, { connection, http, upgrade }, owner) => {
      // An application of containers alone starts no process, so nothing else would open the origin its previews load from.
      origins.transportFor(owner.applicationId);
      return processes.ports.listen(port, http, upgrade, connection, owner);
    },
    listenHttp: (port, handler, owner) => {
      if (!owner) throw new Error('listenHttp needs an owning service.');
      return processes.ports.listenExclusive(port, handler, owner);
    },
    connect: (port, caller) => processes.ports.connect(port, caller),
    portPolicy: processes.portPolicy,
    registerIngress: (applicationId, spec) => ingress.register(applicationId, spec),
    declareServiceRoots: (applicationId, roots, owner) => processes.declareServiceRoots(applicationId, serviceRootsInBase(root, roots), owner),
    declareServiceReads: (applicationId, serviceRoot, reads) => processes.declareServiceReads(applicationId, projectToBase(root, serviceRoot), serviceRootsInBase(root, reads)),
    forgetServiceRoots: (applicationId, owner) => processes.forgetServiceRoots(applicationId, owner),
    grantServiceState: (context, dir) => processes.grantServiceState(context, projectToBase(root, dir)),
    resourceUsage: (applicationId, serviceId) => processes.resourceUsage(applicationId, serviceId),
    killApplication(applicationId, serviceId) {
      processes.killApplication(applicationId, serviceId);
      if (serviceId === undefined) origins.release(applicationId); // its relay closes; its origin stays its own
    },
    forgetApplication: (applicationId) => python.forgetApplication(applicationId),
    createDatabaseWorker: () => databaseWorkers.create(),
    security: () => telemetry,
    onWarning: (listener) => warnings.on(({ context, message }) => listener(context, message)),
    warn: (context, message) => warnings.emit({ context, message }),
    cookies,
    dispose() {
      stopRoots();
      bridge.dispose();
      stopAttach();
      processes.dispose();
      origins.dispose();
      databaseWorkers.terminateAll();
      previewMessages.dispose();
      stopHostRequests();
      stopWatching?.();
      transport.dispose();
      server.dispose();
    },
  };
}
