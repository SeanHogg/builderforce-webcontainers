/**
 * The local launcher's wire contract (make.md › PRD 31 §4 W11, "Local launch from
 * the VSIX"): what the Node server (`./launcher/server`) answers and what the
 * launcher page (`dist/launcher/page.js`) reads. Pure types and constants, shared
 * by both sides, so neither spells a path or a header twice.
 */
import type { ImageConfig, ImageDescriptor } from '@seanhogg/builderforce-webcontainers-core/containers';
import type { ManifestIssue } from '@seanhogg/builderforce-webcontainers-core/manifest';
import { PREVIEW_ID } from '../protocol.js';
import type { LaunchPluginInfo } from './plugin.js';
import type { LauncherLabels } from './labels.js';

/** The header the page forwards the per-launch token in. Every `/__bf/*` endpoint answers 403 without it. */
export const LAUNCH_TOKEN_HEADER = 'x-bfwc-launch-token';

/** The launch URL's fragment parameter carrying the token (a fragment never reaches a server log or a `Referer`). */
export const LAUNCH_TOKEN_PARAM = 'token';

/** The files request's query parameter naming a folder to read first; repeated, one per folder. */
export const FILES_FIRST_PARAM = 'first';

/** The files request's flag (`only=1`): read only what some process's view can open (server/readScope.ts), not the rest of the project. */
export const FILES_ONLY_PARAM = 'only';

/** The launcher's API paths, on the host page's origin only. */
export const LAUNCH_PATHS = {
  launch: '/__bf/launch.json',
  files: '/__bf/files',
  changes: '/__bf/changes',
  ai: '/__bf/ai',
  source: '/__bf/source',
  /** `POST`: one call to the platform API, made by the host with the signed-in session (`platformRelay.ts`). */
  platform: '/__bf/platform',
  report: '/__bf/report',
  /** `POST`: the page's environment frames and its command acks (environmentProtocol.ts). */
  environment: '/__bf/environment',
  /** `GET` (server-sent events): the host's commands to the page (environmentProtocol.ts). */
  commands: '/__bf/commands',
} as const;

/** The container API's paths (server/containerRoutes.ts), behind the same token. */
export const CONTAINER_PATHS = {
  /** `GET ?ref=`: a {@link ResolvedImage}. */
  resolve: '/__bf/images/resolve',
  /** `GET ?ref=&digest=`: one compressed layer. */
  layer: '/__bf/images/blob',
  /** `GET ?file=`: one of {@link CONTAINER_BOOT_FILES}. */
  boot: '/__bf/images/boot',
  /** `POST` a {@link ContainerEgressRequest}: one `GET` a container makes on port 80. */
  egress: '/__bf/container-egress',
} as const;

/** The files a container's virtual machine starts from, named as the Linux image package names them. */
export const CONTAINER_BOOT_FILES = ['vmlinuz', 'initramfs.gz', 'seabios.bin', 'vgabios.bin', 'v86.wasm'] as const;
export type ContainerBootFile = (typeof CONTAINER_BOOT_FILES)[number];

/** A pulled image's settings and layers, lowest first. */
export interface ResolvedImage {
  /** The digest of its `linux/386` manifest. */
  digest: string;
  config: ImageConfig;
  layers: ImageDescriptor[];
}

export interface ContainerEgressRequest {
  url: string;
  headers?: Record<string, string>;
}

/** Whether this launch can run containers, or why not. */
export type LaunchContainers = { available: true } | { available: false; reason: string };

/** The largest `/__bf/report` body the launcher reads. */
export const MAX_REPORT_BYTES = 1024 * 1024;

/** What a page reports to its launcher (`POST /__bf/report`): written under the diagnostics folder and handed to the host's callbacks. */
export interface LauncherReport {
  /** `setup`: one setup step's outcome; `log`: application log lines; `error`: a failure the page hit; `diagnostics`: a free-form report. */
  kind: 'setup' | 'log' | 'error' | 'diagnostics';
  /** ISO time; the launcher stamps one when absent. */
  at?: string;
  /** What it is about: a service id, a setup command. */
  subject?: string;
  /** A message or the whole report text. */
  text?: string;
  /** Log or output lines. */
  lines?: string[];
  /** A setup step's exit code. */
  exitCode?: number;
}

/** The largest `/__bf/ai` request body the launcher reads (matches the file API's total cap's order, never more). */
export const MAX_AI_REQUEST_BYTES = 32 * 1024 * 1024;

/** The largest `/__bf/platform` request body the launcher reads (one fact of an agent's memory). */
export const MAX_PLATFORM_REQUEST_BYTES = 64 * 1024;

/** The largest `/__bf/source` request body the launcher reads (a URL and a few headers). */
export const MAX_SOURCE_REQUEST_BYTES = 64 * 1024;

/** The default cap on one `/__bf/source` answer's body, and its timeout; a host may set tighter ones. */
export { SOURCE_FETCH_DEFAULTS } from '../sourceGuard.js';

/** `POST /__bf/ai`: the page gateway's request, the process body base64 so the envelope is JSON. Headers never cross. */
export interface AiRelayEnvelope {
  resourceId: string;
  models?: string[];
  stream: boolean;
  /** Base64 of the process's request body. */
  body: string;
}

/** Where the runtime's files are served on every preview origin (the relay's and each application's). */
export const PREVIEW_SCRIPT_PREFIX = '/__bfwc/';

/** Where the page starts a container's Worker from: the host page's own origin, never a preview's. */
export const CONTAINER_WORKER_PATH = `${PREVIEW_SCRIPT_PREFIX}container-worker.js`;

/**
 * The probe every preview origin answers the host page (204, readable by the page's
 * origin only): fetched before booting, it proves the relay and the `*.localhost`
 * application origins resolve and that their certificates are trusted.
 */
export const PREVIEW_PROBE_PATH = '/__bfwc/probe';

/**
 * The preview page on the host page's origin: `/preview?src=<a preview URL>` frames
 * that preview full size. A preview opened in its own tab ("Open in new tab", the
 * `Local:` URL a dev server prints) lands here: framed under the host page's site, it
 * shares the storage partition — and so the service worker — the launcher's relay
 * registered. A top-level tab on the preview origin itself is a different partition
 * with no service worker in it, so the preview origin redirects such a navigation here.
 *
 * Only the user may open it, never another site: it is answered for a navigation the
 * user started (`Sec-Fetch-Site: none`), one from the launcher page itself
 * (`same-origin`), or one carrying a fresh {@link PREVIEW_PAGE_TICKET} the preview
 * origin's redirect minted (a redirect from another origin reads `cross-site`).
 */
export const PREVIEW_PAGE_PATH = '/preview';

/** The query parameter of {@link PREVIEW_PAGE_PATH} naming the preview URL to frame. */
export const PREVIEW_PAGE_PARAM = 'src';

/** The query parameter carrying the redirect's short-lived ticket for `src`. */
export const PREVIEW_PAGE_TICKET = 'ticket';

/** The host-origin-relative URL that shows `previewUrl` full size in its own tab (`ticket`: the redirect's). */
export function previewPageHref(previewUrl: string, ticket?: string): string {
  const href = `${PREVIEW_PAGE_PATH}?${PREVIEW_PAGE_PARAM}=${encodeURIComponent(previewUrl)}`;
  return ticket === undefined ? href : `${href}&${PREVIEW_PAGE_TICKET}=${encodeURIComponent(ticket)}`;
}

/** Whether `pathname` is a preview's path on a preview origin (`/__bfwc/<id>/…`), not a runtime file (`/__bfwc/sw.js`). */
export function isPreviewPath(pathname: string): boolean {
  if (!pathname.startsWith(PREVIEW_SCRIPT_PREFIX)) return false;
  const rest = pathname.slice(PREVIEW_SCRIPT_PREFIX.length);
  const slash = rest.indexOf('/');
  return slash > 0 && PREVIEW_ID.test(rest.slice(0, slash));
}

/** The application key the page probes `*.localhost` with (any 32-hex key resolves the same way). */
export const PROBE_KEY = '0'.repeat(32);

/** Where the .NET runtime bundle is served on the relay's origin, when one is resolvable. */
export const DOTNET_BUNDLE_PREFIX = '/dotnet/';

/** Where the launcher page's own files are served on the host page's origin. */
export const PAGE_ASSET_PREFIX = '/launcher/';

/** The project directory as the runtime's processes see it. */
export const LAUNCH_PROJECT_ROOT = '/home/project';

/** Where the `.NET` runtime bundle comes from, or why there is none. */
export type LaunchDotnet = { bundleUrl: string } | { bundleUrl: null; reason: string };

/** `/__bf/launch.json`. */
export interface LaunchInfo {
  /** Stable per project directory (a hash of its path): the runtime's `id`, so preview origins are the same on every launch. */
  projectId: string;
  /** The project directory on disk (its real path): the header names the project after it when the manifest has no `name`. */
  projectDir: string;
  /** The builderforce-webcontainers version serving this launch (its package.json): the header and diagnostics show it. */
  runtimeVersion: string;
  /** The environment asked for; null lets the page pick (the first `browser` environment, else the first). */
  environment: string | null;
  /** A project-relative HTML file (`/mockup.html`) the application shows at `/` instead of `index.html`; absent for a whole project. */
  page?: string;
  /** The manifest text (or the launcher's override); null when the project has none. */
  manifestText: string | null;
  /** Where the manifest was read, or the canonical `.builderforce/builderforce.json` when missing. */
  manifestPath: string;
  /** `manifestPath` relative to the project, `/`-separated: how the change stream names the manifest file (`/__bf/changes`). */
  manifestRel: string;
  /** Where `manifestText` came from. `legacy` is a root file from an older version — read, never written. */
  manifestSource: 'file' | 'legacy' | 'override' | 'missing';
  /** Set when `manifestSource` is `legacy`. */
  deprecation?: string;
  /** The manifest at `manifestPath` resolves outside the project (a symlinked `.builderforce`): refused, never read. */
  manifestOutside?: true;
  /** A manifest is at `manifestPath` but could not be read; the reason. */
  manifestUnreadable?: string;
  /** The relay page on the shared preview origin (`https://127.0.0.1:<port>/__bfwc/relay.html`). */
  relayUrl: string;
  /** Each application's preview origin, `{key}` replaced by `previewOriginKey` (`https://{key}.localhost:<port>`). */
  previewOriginTemplate: string;
  /** The process worker on the host page's own origin: what database Workers start from (they never run on a preview origin). */
  hostWorkerUrl: string;
  /**
   * The pages the launcher lets frame a preview (`resolveFrameAncestors`: the host page's origin first): exactly what its
   * `sw.js` gate vouches for, so the page passes it as the runtime's `previewFrameAncestors`. Absent: the runtime's default.
   */
  frameAncestors?: string[];
  dotnet: LaunchDotnet;
  /** Absent from a launcher older than containers. */
  containers?: LaunchContainers;
  /** The host supplies a model relay at {@link LAUNCH_PATHS.ai}: the page then runs `ai` resources through it. */
  aiRelay: boolean;
  /** The host supplies a live-source read at {@link LAUNCH_PATHS.source}; absent or false: the page's relay has no `fetchSource`, so a live source is unavailable (not failed). */
  sourceRelay?: boolean;
  /** The host supplies a platform API call at {@link LAUNCH_PATHS.platform}; absent or false: the page's relay has no `platformFetch`. */
  platformRelay?: boolean;
  /** Label overrides (English by default). */
  labels?: Partial<LauncherLabels>;
  /** The host's page plugins (`plugin.ts`), in the order the host gave them: the page activates each once the application is booted. */
  plugins?: LaunchPluginInfo[];
  /** Command lines to run, in order, before the services start (the manifest's `setup`, or the launcher option). */
  setup?: string[];
  /** The egress origins the launcher accepted (manifest `egress`, or the launcher option): previews may reach them. */
  egress?: string[];
  /** Package pins for the CDN, `name -> range` (manifest `cdnPins`, or the launcher option). */
  cdnPins?: Record<string, string>;
  /** No manifest: the project is served as a static site at this URL (an origin of its own); the page shows it instead of booting. */
  staticSite?: { url: string };
  /** Findings of the launcher's own checks (egress, ingress targets, start page): shown beside the manifest's. */
  hostIssues?: ManifestIssue[];
}

/** `/__bf/files`: the project tree, read-only and bounded. Paths are project-relative with `/` separators. */
export interface ProjectSnapshot {
  /** UTF-8 text files. */
  files: Record<string, string>;
  /** Every other file, base64. */
  binary: Record<string, string>;
  /** Paths left out: over the per-file cap, a link resolving outside the project, or changed while being read (never dropped silently). */
  skipped: string[];
  /** Files not read because the project's file-count or total-size cap was reached (listed as a count, not one by one). */
  capped: number;
}

/** One change `/__bf/changes` streams (a server-sent event's `data`, JSON). Exactly one of the payload fields is set. */
export interface ProjectChange {
  path: string;
  content?: string;
  base64?: string;
  deleted?: true;
  /** The file changed but is over a cap (or resolves outside the project): it was not sent. */
  skipped?: true;
}

/** The caps `/__bf/files` (and each change) read under. */
export const PROJECT_LIMITS = {
  maxFiles: 30_000,
  maxFileBytes: 8 * 1024 * 1024,
  maxTotalBytes: 200 * 1024 * 1024,
} as const;

/** Directory names never read or watched, wherever they sit in the tree. */
export const EXCLUDED_DIRECTORIES: readonly string[] = [
  'node_modules',
  '.git',
  'dist',
  '.next',
  'bin',
  'obj',
  'vendor',
  '__pycache__',
  '.venv',
  '.vscode-test', // VS Code test-host downloads: a whole editor install, never project source
  '.wrangler', // wrangler's local state: must never be shipped into the container's own wrangler
  '.turbo', // turborepo's local cache
  '.gradle', // gradle's local build cache
];
