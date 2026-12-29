/**
 * The host page's origin (`localhost:<port>`): the launcher page and its files,
 * the process Worker database Workers start from (always on the host origin, never
 * a preview origin), and the `/__bf/*` API — every endpoint of which needs the
 * per-launch token in {@link LAUNCH_TOKEN_HEADER}.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FilesLine } from '../filesStream.js';
import type { LauncherLabels } from '../labels.js';
import { serveContainerApi, type ContainerRouteContext } from './containerRoutes.js';
import { CONTAINER_WORKER_PATH, FILES_FIRST_PARAM, FILES_ONLY_PARAM, LAUNCH_PATHS, LAUNCH_TOKEN_HEADER, PAGE_ASSET_PREFIX, PREVIEW_PAGE_PATH, PREVIEW_PROBE_PATH, PREVIEW_SCRIPT_PREFIX, type LaunchInfo, type ProjectChange } from '../protocol.js';
import { serveFilesStream } from './filesRoute.js';
import type { LauncherHosts } from './hosts.js';
import { serveAiRelay, type LauncherForwardAi } from './aiRelay.js';
import { serveSourceRelay, type LauncherFetchSource } from './sourceRelay.js';
import { servePlatformRelay, type LauncherPlatformFetch } from './platformRelay.js';
import { send, sendText, tokenMatches } from './httpResponses.js';
import { PAGE_FILES, type LauncherAssets } from './launcherAssets.js';
import { LAUNCHER_PLUGIN_FILE_TYPES, LAUNCHER_PLUGIN_PREFIX } from '../plugin.js';
import { serveReport, type ReportSink } from './reportRoute.js';
import type { EnvironmentChannel } from './environmentChannel.js';
import { openEventStream } from './eventStream.js';
import { ENVIRONMENT_PAGE_PARAM } from '../environmentProtocol.js';
import { apiHeaders, pageHeaders, workerScriptHeaders } from './previewHeaders.js';
import { previewPageAllowed, previewPageHtml, previewPageTarget } from './previewPage.js';
import { parseFirstRoots } from './projectFiles.js';
import type { ProjectWatch } from './projectWatch.js';

export interface PageRouteContext {
  hosts: LauncherHosts;
  assets: LauncherAssets;
  token: string;
  launchInfo(): Promise<LaunchInfo>;
  /** The project tree as the files stream's lines (filesStream.ts), the `first` folders read before the rest; with `only`, nothing but what some process's view can open. */
  files(first: readonly string[], only: boolean): Promise<AsyncIterable<FilesLine>>;
  watch: ProjectWatch;
  /** Whether a changed project path is one the last files request read the scope of (always, without `only`): the change stream sends no other. */
  inScope(path: string): boolean;
  /** Every open `/__bf/changes` stream, so `close()` can end them. */
  streams: Set<ServerResponse>;
  /** The `/preview` page's text. */
  labels: LauncherLabels;
  /** Checks the preview origin's redirect ticket. */
  previewSecret: Uint8Array;
  /** The host's model relay; absent, `/__bf/ai` is a 404. */
  forwardAi?: LauncherForwardAi;
  /** The host's live-source read; absent, `/__bf/source` is a 404. */
  fetchSource?: LauncherFetchSource;
  /** The host's platform API call; absent, `/__bf/platform` is a 404. */
  platformFetch?: LauncherPlatformFetch;
  workforceStateApplicationId?: string;
  /** Where `POST /__bf/report` goes (`reportRoute.ts`); absent, it is a 404. */
  report?: ReportSink;
  /** The container API (`containerRoutes.ts`). */
  containers: ContainerRouteContext;
  /** The environment channel (`GET /__bf/commands`, `POST /__bf/environment`); absent, both are 404s. */
  environment?: EnvironmentChannel;
  /** The host's page plugins' files by name (`<id>.js`, `<id>.css`; `plugin.ts`), served under `/launcher/plugins/`. */
  plugins?: ReadonlyMap<string, string | (() => Promise<string>)>;
}

function serveChanges(req: IncomingMessage, res: ServerResponse, context: PageRouteContext): void {
  let unsubscribe = () => {};
  const stream = openEventStream(req, res, context.streams, () => unsubscribe());
  unsubscribe = context.watch.subscribe({
    changes: (changes: ProjectChange[]) => {
      for (const change of changes) if (context.inScope(change.path)) stream.send(change);
    },
    error: (message) => stream.send({ message }, 'error'),
  });
}

async function serveApi(req: IncomingMessage, res: ServerResponse, url: URL, context: PageRouteContext): Promise<void> {
  if (!tokenMatches(req.headers[LAUNCH_TOKEN_HEADER], context.token)) {
    sendText(req, res, 403, apiHeaders('text/plain; charset=utf-8'), 'The launch token is missing or wrong.');
    return;
  }
  if (await serveContainerApi(req, res, url, context.containers)) return;
  if (url.pathname === LAUNCH_PATHS.ai) {
    return context.forwardAi ? serveAiRelay(req, res, context.forwardAi) : sendText(req, res, 404, apiHeaders('text/plain; charset=utf-8'), 'Not found.');
  }
  if (url.pathname === LAUNCH_PATHS.source) {
    return context.fetchSource ? serveSourceRelay(req, res, context.fetchSource) : sendText(req, res, 404, apiHeaders('text/plain; charset=utf-8'), 'Not found.');
  }
  if (url.pathname === LAUNCH_PATHS.platform) {
    return context.platformFetch ? servePlatformRelay(req, res, context.platformFetch, context.workforceStateApplicationId) : sendText(req, res, 404, apiHeaders('text/plain; charset=utf-8'), 'Not found.');
  }
  if (url.pathname === LAUNCH_PATHS.report) {
    return context.report ? serveReport(req, res, context.report) : sendText(req, res, 404, apiHeaders('text/plain; charset=utf-8'), 'Not found.');
  }
  if (url.pathname === LAUNCH_PATHS.environment) {
    return context.environment ? context.environment.serveEnvironment(req, res) : sendText(req, res, 404, apiHeaders('text/plain; charset=utf-8'), 'Not found.');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(req, res, 405, { ...apiHeaders('text/plain; charset=utf-8'), Allow: 'GET, HEAD' }, 'Method not allowed.');
    return;
  }
  switch (url.pathname) {
    case LAUNCH_PATHS.launch:
      return send(req, res, 200, apiHeaders('application/json; charset=utf-8'), JSON.stringify(await context.launchInfo()));
    case LAUNCH_PATHS.files: {
      const first = parseFirstRoots(url.searchParams.getAll(FILES_FIRST_PARAM));
      if (!first) return sendText(req, res, 400, apiHeaders('text/plain; charset=utf-8'), 'Bad files request.');
      const only = url.searchParams.get(FILES_ONLY_PARAM) === '1';
      return serveFilesStream(req, res, await context.files(first, only), (error) => void context.report?.fail(error));
    }
    case LAUNCH_PATHS.changes:
      return serveChanges(req, res, context);
    case LAUNCH_PATHS.commands:
      return context.environment ? context.environment.serveCommands(req, res, url.searchParams.get(ENVIRONMENT_PAGE_PARAM)) : sendText(req, res, 404, apiHeaders('text/plain; charset=utf-8'), 'Not found.');
    default:
      return sendText(req, res, 404, apiHeaders('text/plain; charset=utf-8'), 'Not found.');
  }
}

export async function servePageOrigin(req: IncomingMessage, res: ServerResponse, url: URL, context: PageRouteContext): Promise<void> {
  if (url.pathname.startsWith('/__bf/')) return serveApi(req, res, url, context);
  const { hosts, assets } = context;
  const appOrigins = hosts.appOriginTemplate.replace('{key}', '*');
  const probes = [`${hosts.relayOrigin}${PREVIEW_PROBE_PATH}`, `${appOrigins}${PREVIEW_PROBE_PATH}`];
  const headersFor = (contentType: string) => pageHeaders(contentType, hosts.relayOrigin, appOrigins, probes);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(req, res, 405, { ...headersFor('text/plain; charset=utf-8'), Allow: 'GET, HEAD' }, 'Method not allowed.');
    return;
  }
  // No script on the host origin may become a service worker.
  if (req.headers['service-worker'] !== undefined) return sendText(req, res, 403, headersFor('text/plain; charset=utf-8'), 'Not a service worker.');
  if (url.pathname === '/' || url.pathname === '/index.html') return send(req, res, 200, headersFor(PAGE_FILES['index.html']!.type), assets.page['index.html']);
  // A preview in its own tab, framed under this origin so the relay's service worker serves it (previewPage.ts).
  if (url.pathname === PREVIEW_PAGE_PATH) {
    const src = previewPageTarget(url, hosts);
    if (!src) return sendText(req, res, 400, headersFor('text/plain; charset=utf-8'), context.labels.previewInvalid);
    // Only the user or the launcher page opens it; another site's link gets nothing framed (previewPage.ts).
    if (!previewPageAllowed(url, req.headers['sec-fetch-site'], context.previewSecret, src)) {
      return sendText(req, res, 403, headersFor('text/plain; charset=utf-8'), context.labels.previewInvalid);
    }
    return send(req, res, 200, headersFor('text/html; charset=utf-8'), previewPageHtml(src, context.labels));
  }
  if (url.pathname.startsWith(LAUNCHER_PLUGIN_PREFIX)) {
    // Static assets like page.js and the page's stylesheet (its own script-src and style-src admit them); a plugin's config travels only on the token-gated launch.json.
    const name = url.pathname.slice(LAUNCHER_PLUGIN_PREFIX.length);
    const type = LAUNCHER_PLUGIN_FILE_TYPES[name.slice(name.lastIndexOf('.'))];
    const file = type ? context.plugins?.get(name) : undefined;
    const body = typeof file === 'function' ? await file() : file;
    if (type && body !== undefined) return send(req, res, 200, headersFor(type), body);
  }
  if (url.pathname.startsWith(PAGE_ASSET_PREFIX)) {
    const name = url.pathname.slice(PAGE_ASSET_PREFIX.length);
    const key = name.startsWith('chunks/') && Object.hasOwn(assets.page, name) ? 'page.js' : name;
    const file = Object.hasOwn(PAGE_FILES, key) ? PAGE_FILES[key] : undefined;
    if (file && name !== 'index.html' && assets.page[name] !== undefined) return send(req, res, 200, headersFor(file.type), assets.page[name]);
  }
  if (url.pathname === `${PREVIEW_SCRIPT_PREFIX}process-worker.js`) return send(req, res, 200, workerScriptHeaders(), assets.scripts['process-worker.js']);
  if (url.pathname === CONTAINER_WORKER_PATH && assets.containerWorker !== undefined) return send(req, res, 200, workerScriptHeaders(), assets.containerWorker);
  sendText(req, res, 404, headersFor('text/plain; charset=utf-8'), 'Not found.');
}
