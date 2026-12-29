/// <reference types="node" />
/**
 * `createLocalLauncher` (make.md › PRD 31 §4 W11, "Local launch from the VSIX"):
 * a loopback HTTPS server whose URL, opened in an ordinary browser, runs the
 * project's `builderforce.json` application in this runtime and shows it.
 *
 * One port, several origins told apart by SNI and `Host` (`hosts.ts`): the host
 * page on `localhost`, the relay on `127.0.0.1`, one `<key>.localhost` per
 * application — so control 1's per-application origins hold locally, and every one
 * of them is https like production (the runtime refuses http preview origins). Each
 * host gets its own leaf certificate from the user's local CA (`tls/`), issued on
 * first use. It binds 127.0.0.1 only, refuses every other server name and `Host`
 * (DNS rebinding), and its `/__bf/*` API needs the random per-launch token the URL
 * carries (in its fragment). `host` / `lan` (opt-in, `lanAccess.ts`) bind beyond loopback; then
 * every request must carry the token. The host's `ingress` proxies, `setup`, `startPage`, `egress`
 * and `cdnPins` come from the manifest (`hostSettings.ts`), a project with no manifest is served
 * as a static site (`staticSite.ts`), and the page's reports reach `onReport`/`onLog`/`onError`.
 *
 * The browser warns until the CA is trusted: `caTrustCommand(launcher.ca)` is the
 * step, run by the caller after the user approves it (`bfwc-launch --trust`, the VSIX).
 */
import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo, Server } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { WORKSPACE_PATH_DEFAULTS, type IngressProxy } from '@seanhogg/builderforce-webcontainers-core/manifest';
import { resolveLabels, type LauncherLabels } from '../labels.js';
import { LAUNCH_TOKEN_PARAM, type LauncherReport } from '../protocol.js';
import type { LauncherEnvironmentControl } from '../environmentProtocol.js';
import { createEnvironmentChannel } from './environmentChannel.js';
import { launcherPluginIssues, launcherPluginPath, launcherPluginStylePath, type LaunchPluginInfo, type LauncherPluginSource } from '../plugin.js';
import { createDiagnosticsWriter } from './diagnosticsWriter.js';
import type { HostSettings } from './hostSettings.js';
import { enforceLanToken, lanWarning, LAN_TOKEN_QUERY, resolveBind } from './lanAccess.js';
import { createReportSink } from './reportRoute.js';
import { createStaticSite, type StaticSite } from './staticSite.js';
import { resolveDotnetBundle } from './dotnetBundle.js';
import { createDiskPackageCache } from '../../packageProxy/server/diskCache.js';
import { createGuardedDownload } from './guardedDownload.js';
import { createImageRegistry } from './imageRegistry.js';
import { resolveLinuxBundle } from './linuxBundle.js';
import { classifyHostname, launcherHosts, type LauncherHosts } from './hosts.js';
import { requestUrl, sendText } from './httpResponses.js';
import { loadLauncherAssets } from './launcherAssets.js';
import { buildLaunchInfo, projectIdOf } from './launchInfo.js';
import { validateLaunchPage } from './launchPage.js';
import { servePageOrigin } from './pageRoutes.js';
import { servePreviewOrigin } from './previewRoutes.js';
import { filesRequestFor } from './filesPlanContext.js';
import { resolveExcludedDirectories, streamProjectTree, type ProjectLimits } from './projectFiles.js';
import type { TreeSelection } from './projectSelection.js';
import { createSelectionCache } from './selectionCache.js';
import type { FilesLine } from '../filesStream.js';
import { createProjectIgnore } from './projectIgnore.js';
import { createProjectWatch } from './projectWatch.js';
import { createReadScope, type ReadScope } from './readScope.js';
import { changeInScope } from './changeScope.js';
import { resolveFrameAncestors, validateFrameAncestors } from './frameAncestors.js';
import type { LauncherForwardAi } from './aiRelay.js';
import type { LauncherFetchSource } from './sourceRelay.js';
import type { LauncherPlatformFetch } from './platformRelay.js';
import { createLeafCache } from './tls/issueCert.js';
import { loadOrCreateLocalCa, type LocalCa } from './tls/localCa.js';
import { createSniCallback } from './tls/sni.js';

/** Where the local CA lives unless `tls.storeDir` says otherwise. */
export function defaultCaStoreDir(): string {
  return join(homedir(), '.builderforce', 'launcher-ca');
}

/** Where pulled container images are kept, shared by every project. */
export const defaultImageCacheDir = (): string => join(homedir(), '.builderforce', 'images');

export interface LocalLauncherOptions {
  /** The project directory: its `builderforce.json` and its files. */
  projectDir: string;
  /** The manifest environment to run; default: the first `browser` environment, else the first. */
  environment?: string;
  /** The manifest's text, used instead of `builderforce.json` (a project without one, detected in memory). */
  manifestText?: string;
  /**
   * A project-relative HTML file (`/mockup.html`) shown at `/` instead of `index.html`: a page launched
   * on its own, with the files beside it. Must be an existing `.html`/`.htm` file inside `projectDir`
   * (`validateLaunchPage`); the launch fails with the reason otherwise.
   */
  page?: string;
  /** The port (default 0: a free one). */
  port?: number;
  /** Label overrides for the page (English by default). */
  labels?: Partial<LauncherLabels>;
  /** The .NET runtime bundle's directory; default `@seanhogg/builderforce-webcontainers-dotnet` when it resolves. */
  dotnetBundleDir?: string;
  /** Where pulled container images are kept (default {@link defaultImageCacheDir}). */
  imageCacheDir?: string;
  /** This package's built `dist/` (default: found beside this module). `assetsDir` is the same directory under its PRD 49 name. */
  distDir?: string;
  /** Alias of `distDir`: the built asset directory the launcher serves. */
  assetsDir?: string;
  /** When set, preview pages may POST `/__bfwc/report` with header `x-bfwc-report-token`. */
  reportToken?: string;
  /**
   * The host's model relay for `ai` resources (contract §6): attaches the signed-in session host-side and
   * streams the completion back; never returns a token. Absent, `ai` resources get no `AI_BASE_URL`.
   */
  forwardAi?: LauncherForwardAi;
  /**
   * The host's live-source read (`POST /__bf/source`, `HostRelay.fetchSource` on the page): the page's CSP blocks
   * third-party APIs, so a plugin asks the host. Build it with `createGuardedSourceFetch` (https only, a host
   * allowlist, a size cap, a timeout, no credentials). Absent, the route is a 404.
   */
  fetchSource?: LauncherFetchSource;
  /**
   * The host's platform API call (`POST /__bf/platform`, `HostRelay.platformFetch` on the page): attaches the signed-in
   * session host-side, for the allowlisted workforce paths only (`PLATFORM_RELAY_ROUTES`). Absent, the route is a 404.
   */
  platformFetch?: LauncherPlatformFetch;
  /** Opt in to checkpoint and inbox requests only for this authenticated platform project. */
  workforceStateApplicationId?: string;
  /**
   * The host's page plugins (`../plugin.ts`): each module is served from the page's origin and activated by the
   * page once the application is booted. A bad or duplicate id throws.
   */
  plugins?: readonly LauncherPluginSource[];
  /**
   * Extra origins that may frame a preview, beside the launcher page's own (a VS Code webview, an embedding
   * site): exact `https://host[:port]`, `http://localhost|127.0.0.1[:port]` or `vscode-webview://<id>` origins; a wildcard,
   * a path, or any other http origin throws. They are also the `ancestors` the `sw.js` gate vouches for.
   */
  frameAncestors?: readonly string[];
  /** Directory names to leave out of the file API and live sync, beside the built-in ones (`node_modules`, `.git`, …): single names, no path separators. */
  ignoredDirs?: readonly string[];
  /**
   * LAN access, opt-in. `host` (`192.168.1.20`, a host name) binds that address; `lan: true` binds every
   * interface. Default: `127.0.0.1` only. Beyond loopback EVERY request needs the launch token
   * (`lanAccess.ts`) and `LocalLauncher.warnings` says so.
   */
  host?: string;
  lan?: boolean;
  /** Same-origin proxies to host-side services (replaces the manifest's `ingress.proxies`). Loopback targets only unless `ingressAllowedHosts` names the host. */
  ingress?: readonly IngressProxy[];
  /** Hosts besides loopback an ingress proxy may target. Only the host can open one; a manifest cannot. */
  ingressAllowedHosts?: readonly string[];
  /** Command lines run before the services start (replaces the manifest's `setup`). */
  setup?: readonly string[];
  /** A project-relative HTML file shown at `/` (replaces the manifest's `startPage`; `page` still wins). */
  startPage?: string;
  /** Egress origins previews may reach (replaces the manifest's `egress`); validated by `manifestEgress.ts`. */
  egress?: readonly string[];
  /** CDN pins `name@range` (replaces the manifest's `cdnPins`). */
  cdnPins?: readonly string[];
  /** Serve a project with no manifest as a static site (default true). */
  staticFallback?: boolean;
  /** A page's report (`POST /__bf/report`), after it was scrubbed and written to the diagnostics folder. */
  onReport?(report: LauncherReport): void;
  /** Each log or setup-output line a page reported. */
  onLog?(line: string): void;
  /** A failure: a page's error report, a request the launcher failed to answer, a diagnostics file that cannot be written. */
  onError?(error: unknown): void;
  /** How long a command from `LocalLauncher.environment` waits for the page to answer (default 120s). */
  environmentCommandTimeoutMs?: number;
  /** Override the tree caps (tests). */
  limits?: ProjectLimits;
  /** The change stream's debounce (default 120ms). */
  watchDebounceMs?: number;
  /**
   * HTTPS with the user's local CA (default: stored in `~/.builderforce/launcher-ca`).
   * `false` serves plain http — tests only: the runtime refuses http preview origins,
   * so the page refuses to boot an application there.
   */
  tls?: { storeDir: string } | false;
}

export interface LocalLauncher {
  /** Open this in a browser: `https://localhost:<port>/#token=<token>`. */
  readonly url: string;
  readonly port: number;
  /** The project id the runtime runs under (stable per project directory). */
  readonly projectId: string;
  /** The local CA's PEM certificate (what a browser must trust); null with `tls: false`. */
  readonly caCertPath: string | null;
  /** The local CA (its PEM/DER paths, for `caTrustCommand`); null with `tls: false`. */
  readonly ca: LocalCa | null;
  /** The URL for another device on the network (the token in the query, which sets a cookie); null unless `host`/`lan` bound beyond loopback and an address is known. */
  readonly lanUrl: string | null;
  /** Things to tell the person who started the launcher (the LAN warning). */
  readonly warnings: readonly string[];
  /** The host's view of, and control over, the run in the launcher page (`../environmentProtocol.ts`). */
  readonly environment: LauncherEnvironmentControl;
  /** Stop serving: ends every change stream, stops the watch, frees the port. */
  close(): Promise<void>;
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

export async function createLocalLauncher(options: LocalLauncherOptions): Promise<LocalLauncher> {
  const root = await realpath(options.projectDir);
  const page = options.page === undefined ? undefined : await validateLaunchPage(root, options.page);
  const pluginIssues = launcherPluginIssues(options.plugins ?? []);
  if (pluginIssues.length > 0) throw new TypeError(`Launcher plugins: ${pluginIssues.join(' ')}`);
  const pluginFiles = new Map<string, string | (() => Promise<string>)>();
  for (const plugin of options.plugins ?? []) {
    pluginFiles.set(`${plugin.id}.js`, plugin.module);
    if (plugin.style !== undefined) pluginFiles.set(`${plugin.id}.css`, plugin.style);
    for (const [name, load] of plugin.chunks ?? []) pluginFiles.set(name, load);
  }
  const pluginInfo: LaunchPluginInfo[] = (options.plugins ?? []).map((plugin) => ({
    id: plugin.id,
    url: launcherPluginPath(plugin.id),
    ...(plugin.style !== undefined ? { styleUrl: launcherPluginStylePath(plugin.id) } : {}),
    ...(plugin.config !== undefined ? { config: plugin.config } : {}),
  }));
  const [assets, dotnet, linux] = await Promise.all([
    loadLauncherAssets(options.distDir ?? options.assetsDir),
    resolveDotnetBundle(root, options.dotnetBundleDir),
    resolveLinuxBundle(root),
  ]);
  const download = createGuardedDownload();
  const registry = createImageRegistry(download, createDiskPackageCache(options.imageCacheDir ?? defaultImageCacheDir()));
  const projectId = projectIdOf(root);
  const labels = resolveLabels(options.labels);
  const token = randomBytes(24).toString('base64url');
  /** Signs `/preview` tickets (previewPage.ts). */
  const previewSecret = randomBytes(32);
  const tls = options.tls === undefined ? { storeDir: defaultCaStoreDir() } : options.tls;
  const ca = tls === false ? null : await loadOrCreateLocalCa(tls.storeDir);
  const scheme = ca ? 'https' : 'http';
  const extraFrameAncestors = validateFrameAncestors(options.frameAncestors);
  const excluded = resolveExcludedDirectories(options.ignoredDirs);
  const ignore = createProjectIgnore(root);
  const watch = createProjectWatch(root, { debounceMs: options.watchDebounceMs, limits: options.limits, excluded, ignore });
  /** The last tree selection, so a page reload does not walk the project again; any change the watch reports drops it (selectionCache.ts). */
  const selections = createSelectionCache<TreeSelection, FilesLine>();
  const stopInvalidating = watch.subscribe({ changes: () => selections.invalidate(), error: () => selections.invalidate() });
  const streams = new Set<ServerResponse>();
  /** What the last `only` files request read (readScope.ts); the change stream sends nothing outside it. */
  let scope: ReadScope | undefined;
  const bind = resolveBind({ host: options.host, lan: options.lan });
  const warnings: string[] = [];
  let hosts: LauncherHosts | undefined;
  let frameAncestors: string[] | undefined;
  /** What the launcher acts on beside the manifest, as of the last `launch.json` (hostSettings.ts). */
  let settings: HostSettings | undefined;
  let staticSite: StaticSite | undefined;
  const writer = createDiagnosticsWriter(root, () => settings?.diagnosticsDir ?? WORKSPACE_PATH_DEFAULTS.diagnostics);
  const environment = createEnvironmentChannel({ commandTimeoutMs: options.environmentCommandTimeoutMs });
  const sink = createReportSink(writer, { onReport: options.onReport, onLog: options.onLog, onError: options.onError });
  /** Where the manifest sits in the project, as of the last `launch.json`: the change stream always sends it (changeScope.ts). */
  let manifestRel: string | undefined;
  const buildInfo = async () => {
    const info = await buildLaunchInfoFor();
    manifestRel = info.manifestRel;
    return info;
  };
  const buildLaunchInfoFor = () =>
    buildLaunchInfo({
      root, projectId, hosts: hosts!, frameAncestors, environment: options.environment, manifestText: options.manifestText, page, dotnet, linux, aiRelay: options.forwardAi !== undefined, sourceRelay: options.fetchSource !== undefined, platformRelay: options.platformFetch !== undefined, labels: options.labels, plugins: pluginInfo,
      host: {
        overrides: { ingress: options.ingress, ingressAllowedHosts: options.ingressAllowedHosts, setup: options.setup, startPage: options.startPage, egress: options.egress, cdnPins: options.cdnPins },
        onSettings: (read) => void (settings = read),
        ...(staticSite ? { staticSiteUrl: `${hosts!.scheme}://${staticSite.key}.localhost:${hosts!.port}/` } : {}),
      },
    });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = hosts!.classify(req.headers.host);
    if (!origin) return sendText(req, res, 403, {}, 'Unknown host.');
    const url = requestUrl(req, origin.kind === 'page' ? hosts!.pageOrigin : `${scheme}://${req.headers.host}`);
    if (!url) return sendText(req, res, 400, {}, 'Bad request.');
    // Beyond loopback every request, every origin, proves the launch token first (lanAccess.ts).
    if (bind.lan && !enforceLanToken(req, res, url, token, scheme === 'https')) return;
    if (origin.kind === 'page') {
      return servePageOrigin(req, res, url, {
        hosts: hosts!,
        assets,
        token,
        watch,
        streams,
        labels,
        previewSecret,
        forwardAi: options.forwardAi,
        fetchSource: options.fetchSource,
        platformFetch: options.platformFetch,
        workforceStateApplicationId: options.workforceStateApplicationId,
        report: sink,
        containers: { registry, linuxDir: linux.dir, download, egress: () => settings?.egress ?? [] },
        environment,
        plugins: pluginFiles,
        launchInfo: buildInfo,
        files: async (first, only) => {
          const log = (line: string): void => (options.onLog ?? console.error)(line);
          const { roots, plan } = await filesRequestFor(
            { root, projectDir: options.projectDir, launchInfo: buildInfo, labels, excluded, ignore, onWarning: (message) => log(`[bfwc-launch] ${message}`) },
            first,
          );
          scope = only ? createReadScope(roots) : undefined;
          return streamProjectTree(root, options.limits, excluded, roots, ignore, scope, plan, { onLog: log, cache: selections });
        },
        inScope: (path) => changeInScope(path, scope, manifestRel),
      });
    }
    return servePreviewOrigin(req, res, url, req.headers.host!.toLowerCase(), {
      hosts: hosts!, frameAncestors: frameAncestors!, assets, dotnetDir: dotnet.dir, reportToken: options.reportToken, labels, previewSecret,
      egress: () => settings?.egress ?? [],
      appRoutes: { proxies: () => settings?.proxies ?? [], ...(staticSite ? { staticSite } : {}) },
    });
  }

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[bfwc-launch] ${req.method} ${req.url}: ${message}`);
      void sink.fail(error);
      if (!res.headersSent) sendText(req, res, 500, {}, 'The launcher failed to answer.');
      else res.destroy();
    });
  };
  let server: ReturnType<typeof createHttpServer> | ReturnType<typeof createHttpsServer>;
  if (ca) {
    // A leaf per host on first use; a name the Host allowlist refuses gets none. A client sends no SNI for an IP
    // literal, so the default certificate is the relay's (127.0.0.1).
    const leaves = createLeafCache(ca);
    const relay = leaves.issue('127.0.0.1');
    server = createHttpsServer({ key: relay.keyPem, cert: relay.certPem, SNICallback: createSniCallback(leaves, (name) => classifyHostname(name) !== null) }, handler);
  } else {
    server = createHttpServer(handler);
  }
  const port = await listen(server, options.port ?? 0, bind.host);
  hosts = launcherHosts(port, scheme, bind.lan ? { name: bind.publicHost && !/^[\d.]+$/.test(bind.publicHost) ? bind.publicHost : undefined } : undefined);
  frameAncestors = resolveFrameAncestors(hosts.pageOrigin, extraFrameAncestors);
  if (bind.lan) warnings.push(lanWarning(bind, port));
  if (options.staticFallback !== false) staticSite = createStaticSite(root, projectId, excluded, () => settings?.startPage);
  // Read the manifest's host settings once now, so ingress and egress are in force before the first request; a failure is reported, not fatal.
  await buildInfo().catch((error: unknown) => sink.fail(error));
  for (const warning of warnings) options.onLog?.(warning);

  let closing: Promise<void> | undefined;
  return {
    url: `${hosts.pageOrigin}/#${LAUNCH_TOKEN_PARAM}=${token}`,
    lanUrl: bind.lan && bind.publicHost ? `${scheme}://${bind.publicHost.includes(':') ? `[${bind.publicHost}]` : bind.publicHost}:${port}/?${LAN_TOKEN_QUERY}=${token}#${LAUNCH_TOKEN_PARAM}=${token}` : null,
    warnings,
    port,
    projectId,
    caCertPath: ca?.certPath ?? null,
    ca,
    environment: environment.control,
    close() {
      closing ??= new Promise<void>((resolve) => {
        stopInvalidating();
        environment.close();
        watch.close();
        for (const stream of [...streams]) stream.end();
        streams.clear();
        server.close(() => resolve());
        server.closeAllConnections();
      });
      return closing;
    },
  };
}
