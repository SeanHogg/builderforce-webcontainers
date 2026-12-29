/**
 * `/__bf/launch.json`: who the project is (a stable id from its directory), its
 * manifest as text (read fresh on every request, so an edit shows on reload), and
 * where the page's runtime finds its relay, preview origins, host worker and .NET
 * bundle. The page interprets the manifest itself (core's `parseManifest`): the
 * server never judges it.
 */
import { createHash } from 'node:crypto';
import { locateManifest, MANIFEST_FILE, manifestRelativeOnDisk, manifestWritePath } from '../../manifest/locate.js';
import type { LauncherLabels } from '../labels.js';
import type { LaunchPluginInfo } from '../plugin.js';
import { DOTNET_BUNDLE_PREFIX, PREVIEW_SCRIPT_PREFIX, type LaunchInfo } from '../protocol.js';
import type { DotnetBundleSource } from './dotnetBundle.js';
import type { LinuxBundleSource } from './linuxBundle.js';
import type { LauncherHosts } from './hosts.js';
import { readHostSettings, type HostSettings, type HostSettingsOverrides } from './hostSettings.js';
import { readRuntimeVersion } from './runtimeVersion.js';

export { MANIFEST_FILE };

/**
 * A stable project id for `projectDir` (its real path): `p` + 24 hex of SHA-256. It is
 * the runtime's `id`, so each application keeps its preview origin — and storage — across
 * launches. Windows paths are compared case-insensitively.
 */
export function projectIdOf(realProjectDir: string): string {
  const key = process.platform === 'win32' ? realProjectDir.toLowerCase() : realProjectDir;
  return `p${createHash('sha256').update(`bfwc-launcher\u0000${key}`).digest('hex').slice(0, 24)}`;
}

export interface LaunchInfoInput {
  root: string;
  projectId: string;
  hosts: LauncherHosts;
  /** The launcher's resolved frame ancestors (`resolveFrameAncestors`), carried to the page as `previewFrameAncestors`. */
  frameAncestors?: readonly string[];
  environment?: string;
  manifestText?: string;
  /** The validated page (`validateLaunchPage`), when one was asked for. */
  page?: string;
  dotnet: DotnetBundleSource;
  linux?: LinuxBundleSource;
  /** Whether the host supplied a model relay (`LocalLauncherOptions.forwardAi`). */
  aiRelay: boolean;
  /** Whether the host supplied a live-source read (`LocalLauncherOptions.fetchSource`). */
  sourceRelay?: boolean;
  /** Whether the host supplied a platform API call (`LocalLauncherOptions.platformFetch`). */
  platformRelay?: boolean;
  labels?: Partial<LauncherLabels>;
  /** The host's page plugins as `launch.json` lists them; absent or empty: none. */
  plugins?: readonly LaunchPluginInfo[];
  /** What the launcher acts on beside the manifest (hostSettings.ts); absent: launch.json carries none of it. */
  host?: {
    overrides?: HostSettingsOverrides;
    /** Told the settings read for this answer, so the routes (proxies, egress, diagnostics folder) follow the manifest's edits. */
    onSettings(settings: HostSettings): void;
    /** The static site's URL, served when the project has no manifest; absent: none is served. */
    staticSiteUrl?: string;
  };
}

export async function buildLaunchInfo(input: LaunchInfoInput): Promise<LaunchInfo> {
  const located = input.manifestText === undefined ? await locateManifest(input.root) : null;
  const { hosts } = input;
  const manifestText = input.manifestText ?? located?.text ?? null;
  const settings = input.host ? await readHostSettings(input.root, manifestText, input.host.overrides, hosts.port) : null;
  if (settings) input.host!.onSettings(settings);
  const page = input.page ?? settings?.startPage;
  const noProject = manifestText === null && !located?.outside && located?.unreadable === undefined;
  return {
    projectId: input.projectId,
    projectDir: input.root,
    runtimeVersion: await readRuntimeVersion(),
    environment: input.environment ?? null,
    ...(page !== undefined ? { page } : {}),
    ...(settings && settings.setup.length > 0 ? { setup: settings.setup } : {}),
    ...(settings && settings.egress.length > 0 ? { egress: settings.egress } : {}),
    ...(settings && Object.keys(settings.cdnPins).length > 0 ? { cdnPins: settings.cdnPins } : {}),
    ...(settings && settings.issues.length > 0 ? { hostIssues: settings.issues } : {}),
    ...(settings && noProject && input.host?.staticSiteUrl ? { staticSite: { url: input.host.staticSiteUrl } } : {}),
    manifestText,
    manifestPath: located?.path ?? manifestWritePath(input.root),
    manifestRel: await manifestRelativeOnDisk(input.root, located?.path ?? manifestWritePath(input.root)),
    manifestSource: input.manifestText !== undefined ? 'override' : located?.source ?? 'missing',
    ...(located?.deprecation ? { deprecation: located.deprecation } : {}),
    ...(located?.outside ? { manifestOutside: true as const } : {}),
    ...(located?.unreadable ? { manifestUnreadable: located.unreadable } : {}),
    relayUrl: `${hosts.relayOrigin}${PREVIEW_SCRIPT_PREFIX}relay.html`,
    previewOriginTemplate: hosts.appOriginTemplate,
    hostWorkerUrl: `${hosts.pageOrigin}${PREVIEW_SCRIPT_PREFIX}process-worker.js`,
    ...(input.frameAncestors && input.frameAncestors.length > 0 ? { frameAncestors: [...input.frameAncestors] } : {}),
    dotnet: input.dotnet.dir !== null ? { bundleUrl: `${hosts.relayOrigin}${DOTNET_BUNDLE_PREFIX}` } : { bundleUrl: null, reason: input.dotnet.reason },
    ...(input.linux ? { containers: input.linux.dir !== null ? { available: true as const } : { available: false as const, reason: input.linux.reason } } : {}),
    aiRelay: input.aiRelay,
    ...(input.sourceRelay ? { sourceRelay: true } : {}),
    ...(input.platformRelay ? { platformRelay: true } : {}),
    ...(input.labels ? { labels: input.labels } : {}),
    ...(input.plugins && input.plugins.length > 0 ? { plugins: input.plugins.map((plugin) => ({ ...plugin })) } : {}),
  };
}
