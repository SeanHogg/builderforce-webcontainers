/**
 * The launcher page's shell labels: header, services panel, logs, preview, issues and the manifest / launch
 * messages. Composed with the loading-panel labels in `../labels.ts`; import from there.
 */
import { PREVIEW_NOT_RUNNING } from '../../shared/notRunningText.js';

export interface ShellLabels {
  title: string;
  loading: string;
  loadingFiles: string;
  bootingRuntime: string;
  startingServices: string;
  /** `{step}` and `{total}`: the setup step that is running. */
  runningSetup: string;
  /** `{command}`, `{reason}`: a setup step stopped the launch. */
  setupFailed: string;
  /** No manifest: the project is shown as a static site. */
  staticSiteShown: string;
  running: string;
  notStarted: string;
  startFailed: string;
  environment: string;
  target: string;
  /** `{version}`: the header chip naming the builderforce-webcontainers build that serves the launch. */
  runtimeVersion: string;
  tierProduction: string;
  tierNonProduction: string;
  services: string;
  noServices: string;
  /** The services filter's group name. */
  servicesFilter: string;
  /** The filter showing services that are up, on their way, or failed (the default). */
  servicesFilterRunning: string;
  /** The filter showing every service. `{count}` is how many there are. */
  servicesFilterAll: string;
  /** Under the Running filter: how many finished or stopped services are hidden. `{count}`. */
  servicesHidden: string;
  /** The button beside `servicesHidden` that switches to the All filter. */
  servicesShowAll: string;
  /** The Running filter with nothing to show (every service finished or stopped). */
  noRunningServices: string;
  /** The affordance on a service card that shows it in the preview. */
  previewAction: string;
  /** The mark on the card the preview shows. */
  previewing: string;
  /** A previewable card's tooltip. `{service}`. */
  previewService: string;
  /** The chosen service stopped or failed for good, or is gone; the preview went back to the default. `{service}`. */
  previewSelectionLost: string;
  /** The chosen service is not serving right now (restarting); the default shows until it is. `{service}`. */
  previewSelectionWaiting: string;
  port: string;
  restarts: string;
  /** The image a container runs. `{image}`. */
  image: string;
  /** A service's CPU as a share of one core. `{percent}`. */
  cpu: string;
  /** The same, when the runtime can only estimate it. `{percent}`. */
  cpuEstimated: string;
  /** Between a service's first and second CPU reading. */
  cpuMeasuring: string;
  /** `{reason}`. */
  cpuUnavailable: string;
  /** `{used}` (formatted by `formatBytes`, unit included). */
  memory: string;
  /** A container's memory. `{used}`, `{limit}` (both formatted by `formatBytes`). */
  memoryOfLimit: string;
  /** `{reason}`. */
  memoryUnavailable: string;
  restart: string;
  /** The card action that stops one service (and what depends on it). */
  stop: string;
  /** The card action that starts one stopped, failed or never-started service (after what it depends on). */
  start: string;
  showLogs: string;
  logs: string;
  logsAll: string;
  /** The log source select: every source, then the service's own output, then the runtime's lines about it. */
  logsAllSources: string;
  logsSourceOutput: string;
  logsSourceRuntime: string;
  logsSourceLabel: string;
  logsServiceLabel: string;
  logsSearch: string;
  /** Shown when lines exist but the filter hides them all. */
  logsNoMatch: string;
  logsDropped: string;
  noLogs: string;
  copyDiagnostics: string;
  copyDiagnosticsDone: string;
  copyDiagnosticsFailed: string;
  /** The tab of the application's preview and logs, beside a host plugin's panels. */
  appPanel: string;
  /** A host plugin failed to load or start; the launch goes on without it: `{plugin}`, `{message}`. */
  pluginFailed: string;
  /** A plugin's (or the page's) tab-change listener threw; the subject is the tab switched to: `{plugin}`, `{message}`. */
  tabListenerFailed: string;
  /** One info line for the other environments' findings (shown only when launching a different one): `{environments}`, `{count}`. */
  promotionNeeds: string;
  preview: string;
  openInNewTab: string;
  /** The preview title when a backend shows its health page: `{service}`, `{path}`. */
  previewHealth: string;
  /** The preview's empty state while the intended site is not running: `{service}`. */
  previewWaitingStarting: string;
  previewWaitingRestarting: string;
  previewWaitingStopped: string;
  noPreview: string;
  /** A preview tab or frame no service worker serves yet (the preview origin's bootstrap page). */
  previewStarting: string;
  /** The bootstrap gave up: no launcher tab runs this preview. */
  previewNotRunning: string;
  /** `/preview?src=` named something that is not one of this launcher's previews. */
  previewInvalid: string;
  problems: string;
  noProblems: string;
  declined: string;
  severityError: string;
  severityWarning: string;
  severityInfo: string;
  noManifest: string;
  legacyManifest: string;
  /** A root manifest from an older version: read, with this notice. `{path}` is where it is. */
  legacyManifestLocation: string;
  /** The manifest resolves outside the project and was not read. `{path}` is where it is. */
  manifestOutsideProject: string;
  /** A manifest is there but could not be read. `{path}`, `{reason}`. */
  manifestUnreadable: string;
  invalidManifest: string;
  declinedServices: string;
  dotnetDeclined: string;
  skippedFile: string;
  /** The project-wide cap was reached. `{count}`, `{maxFiles}`, `{maxSize}` (formatted by `formatBytes`, unit included). */
  projectCapped: string;
  liveSyncStopped: string;
  missingToken: string;
  /** The launcher answered 403: it was restarted, so this tab's stored token is stale. */
  launchEnded: string;
  insecureLauncher: string;
  originsUnreachable: string;
}

export const SHELL_LABELS: Readonly<ShellLabels> = {
  title: 'Builderforce launcher',
  loading: 'Loading the project…',
  loadingFiles: 'Reading the project files…',
  bootingRuntime: 'Starting the in-browser runtime…',
  startingServices: 'Starting services…',
  runningSetup: 'Running setup step {step} of {total}…',
  setupFailed: 'Setup stopped the launch: "{command}" failed. {reason}',
  staticSiteShown: 'No builderforce.json: showing the project as a static site.',
  running: 'Running',
  notStarted: 'Not started',
  startFailed: 'Could not start: {message}',
  environment: 'Environment',
  target: 'Target',
  runtimeVersion: 'WebContainers {version}',
  tierProduction: 'Production',
  tierNonProduction: 'Non-production',
  services: 'Services',
  noServices: 'No services.',
  servicesFilter: 'Show services',
  servicesFilterRunning: 'Running',
  servicesFilterAll: 'All ({count})',
  servicesHidden: '{count} hidden: finished setup steps or stopped services.',
  servicesShowAll: 'Show all',
  noRunningServices: 'No service is running.',
  previewAction: 'Preview',
  previewing: 'In preview',
  previewService: 'Show {service} in the preview',
  previewSelectionLost: '{service} is no longer serving, so the preview went back to the default service.',
  previewSelectionWaiting: '{service} is not serving right now; the preview returns to it when it is.',
  port: 'Port {port}',
  restarts: 'Restarts: {count}',
  image: 'Image {image}',
  cpu: 'CPU {percent}%',
  cpuEstimated: 'CPU about {percent}%',
  cpuMeasuring: 'CPU: measuring',
  cpuUnavailable: 'CPU not measured: {reason}',
  memory: 'Memory {used}',
  memoryOfLimit: 'Memory {used} / {limit}',
  memoryUnavailable: 'Memory not measured: {reason}',
  restart: 'Restart',
  stop: 'Stop',
  start: 'Start',
  showLogs: 'Logs',
  logs: 'Logs',
  logsAll: 'All services',
  logsAllSources: 'All sources',
  logsSourceOutput: 'Output',
  logsSourceRuntime: 'Runtime',
  logsSourceLabel: 'Log source',
  logsServiceLabel: 'Log service',
  logsSearch: 'Search logs',
  logsNoMatch: 'No lines match the filter.',
  logsDropped: '{count} earlier lines dropped',
  noLogs: 'No output yet.',
  copyDiagnostics: 'Copy diagnostics',
  copyDiagnosticsDone: 'Copied',
  copyDiagnosticsFailed: 'Copy failed',
  appPanel: 'App',
  pluginFailed: '{plugin} could not start: {message}',
  tabListenerFailed: '{plugin} failed while the tab changed: {message}',
  promotionNeeds: 'Promoting to {environments} will need attention ({count} to review).',
  preview: 'Preview',
  openInNewTab: 'Open in new tab',
  previewHealth: '{service} · health ({path})',
  previewWaitingStarting: '{service} is starting…',
  previewWaitingRestarting: '{service} is restarting…',
  previewWaitingStopped: '{service} stopped: see its Logs',
  noPreview: 'No service serves a page yet.',
  previewStarting: 'Starting the preview…',
  previewNotRunning: `${PREVIEW_NOT_RUNNING}. Keep the launcher tab open, or start the project again with bfwc-launch.`,
  previewInvalid: 'That address is not a preview of this launcher.',
  problems: 'Issues and declines',
  noProblems: 'No issues.',
  declined: 'Declined',
  severityError: 'Error',
  severityWarning: 'Warning',
  severityInfo: 'Info',
  noManifest: 'This project has no builderforce.json. Run /manifest init to create one.',
  legacyManifest: 'This builderforce.json is an older format; run /manifest init.',
  legacyManifestLocation: 'The manifest at {path} is in the old location. Move it to .builderforce/builderforce.json (/manifest move); the root file is still read for now, never written.',
  manifestOutsideProject: 'The manifest at {path} resolves outside the project (a link), so it was not read.',
  manifestUnreadable: 'The manifest at {path} could not be read: {reason}',
  invalidManifest: 'builderforce.json has errors, so nothing was started.',
  declinedServices: 'Some services cannot run in the browser, so nothing was started.',
  dotnetDeclined: 'The .NET runtime bundle is not available: {reason}',
  skippedFile: 'Not loaded (over a size cap, or outside the project): {path}',
  projectCapped: '{count} more files not loaded: the project is over the launcher limit of {maxFiles} files or {maxSize}. Launch the app folder itself rather than a parent folder.',
  liveSyncStopped: 'Live sync stopped: {message}',
  missingToken: 'This launch link has no token. Open the exact link the launcher printed.',
  launchEnded: 'This launch has ended: the launcher was restarted. Open the new link bfwc-launch printed.',
  insecureLauncher: 'This launcher serves plain http, and the runtime runs applications only on https preview origins. Start the launcher with https (the default).',
  originsUnreachable:
    'The preview origin {origin} could not be reached ({detail}). Trust the launcher’s local CA (bfwc-launch --trust prints the step) and use Chromium or Firefox: Safari may not resolve *.localhost names.',
};
