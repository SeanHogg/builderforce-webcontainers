/**
 * Every string the launcher page shows, in ONE object: English by default, each
 * one replaceable through `createLocalLauncher({ labels })` (served in
 * `launch.json`). `{name}` placeholders are filled by {@link formatLabel}.
 */
import { PREVIEW_NOT_RUNNING } from '../shared/notRunningText.js';

export interface LauncherLabels {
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
  restart: string;
  showLogs: string;
  logs: string;
  logsAll: string;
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
  /** The project-wide cap was reached. `{count}`, `{maxFiles}`, `{maxMegabytes}`. */
  projectCapped: string;
  liveSyncStopped: string;
  missingToken: string;
  /** The launcher answered 403: it was restarted, so this tab's stored token is stale. */
  launchEnded: string;
  insecureLauncher: string;
  originsUnreachable: string;
  /** The loading panel's heading. `{name}` is the project. */
  loadingTitle: string;
  /** Elapsed launch time under the heading. `{time}` is m:ss. */
  elapsed: string;
  /** The step strip's group name. */
  launchSteps: string;
  /** The step names, in the strip. */
  stepFiles: string;
  stepTasks: string;
  stepBuild: string;
  stepStart: string;
  /** The headline while a step runs. */
  stepFilesActive: string;
  stepTasksActive: string;
  stepBuildActive: string;
  stepStartActive: string;
  /** Header status while loading. `{step}`, `{total}`, `{name}`. */
  loadingStatus: string;
  /** Header status while files load. `{step}`, `{total}`, `{name}`, `{pct}`. */
  loadingStatusPct: string;
  /** `{minutes}`: the estimate from the bytes read so far. */
  timeLeft: string;
  /** The files progress bar's name. */
  filesRead: string;
  /** Facts line. `{done}` and `{total}` (numbers are shown bold). */
  factFiles: string;
  factMegabytes: string;
  /** `{root}`: the project directory. */
  factFrom: string;
  /** Folder table: group name, column heads, and the root's own files. */
  foldersTable: string;
  folderColumn: string;
  usedByColumn: string;
  filesColumn: string;
  folderRoot: string;
  /** Folder row count. `{done}`, `{total}`. */
  folderCount: string;
  /** After the files step: the one line left of the read. `{files}`, `{mb}`. */
  filesReadSummary: string;
  /** The services table the centre shows after the files step: its name and column heads. */
  serviceStepTable: string;
  serviceColumn: string;
  stateColumn: string;
  timeColumn: string;
  outputColumn: string;
  /** A one-shot service that exited 0 (every other state uses the plain `state*` labels). */
  serviceFinished: string;
  /** Restart count beside the state. `{count}`. */
  serviceRestarted: string;
  /** `{path}`: the file being read. */
  nowReading: string;
  /** `{names}` (the first few, comma separated). */
  notRead: string;
  /** `{names}`, `{count}`: the rest. */
  notReadMore: string;
  /** Inside the Not read disclosure: where the ignores come from. */
  notReadWhy: string;
  firstLaunchNote: string;
  /** A planned service not yet reported by the runtime. */
  waitingForFiles: string;
  queued: string;
  /** One-shot planned service kind. */
  plannedTask: string;
  /** `{services}`: what a planned service waits for. */
  plannedAfter: string;
  /** The default website's tag in the switcher. */
  defaultSite: string;
  /** The card marker for the website the preview shows. */
  shownInPreview: string;
  /** `{count}` websites in this project. */
  websitesCount: string;
  /** The switcher's group name. */
  websiteSwitcher: string;
  reloadPreview: string;
  /** The URL bar's name. */
  previewAddress: string;
  /** The loading panel's heading once the launch ended with no page served / failed. */
  loadingEndedNoPage: string;
  loadingFailed: string;
  /** The folder table's bar column (read by screen readers only). */
  progressColumn: string;
  /** A service's state, as shown on its card, in the switcher and in the planned list. */
  stateDiscovered: string;
  statePreparing: string;
  stateStarting: string;
  stateReady: string;
  stateRunning: string;
  stateStopping: string;
  stateStopped: string;
  stateFailed: string;
  /** Launch log lines (the Logs panel, `[launcher]`). `{files}`, `{mb}`, `{folders}`. */
  launchLogPlan: string;
  /** `{pct}`, `{done}`, `{total}`, `{mb}`, `{folder}`. */
  launchLogRead: string;
  /** `{time}`. */
  launchLogFilesRead: string;
  /** `{name}`. */
  launchLogStepStarted: string;
  /** `{name}`, `{time}`. */
  launchLogStepDone: string;
  /** `{files}`, `{folder}`. */
  launchLogScan: string;
  /** `{outcome}`: one of `launchLogPageServed`, `loadingFailed`, `loadingEndedNoPage`. */
  launchLogEnded: string;
  launchLogPageServed: string;
  /** `{service}`. */
  launchLogServiceReady: string;
  /** `{service}`, `{port}`. */
  launchLogServiceReadyPort: string;
  /** `{service}`. */
  launchLogServiceFinished: string;
  /** The start step's detail: `{ready}` of `{total}` long-running services are running. */
  startRunning: string;
  /** The same while some are not up: `{ids}` are still starting. */
  startRunningStarting: string;
  /** The launcher server cannot be reached (header, loading panel and issues). */
  connectionLost: string;
  /** Shown in the loading panel and logged when this tab already started this launch. */
  pageReloaded: string;
  /** The services panel's "Hide finished" toggle. `{count}`: finished tasks it hides. */
  hideFinished: string;
  /** A service's type. */
  typeApplication: string;
  typeDatabase: string;
  typeTraining: string;
}

export const DEFAULT_LAUNCHER_LABELS: Readonly<LauncherLabels> = Object.freeze({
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
  restart: 'Restart',
  showLogs: 'Logs',
  logs: 'Logs',
  logsAll: 'All services',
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
  projectCapped: '{count} more files not loaded: the project is over the launcher limit of {maxFiles} files or {maxMegabytes} MB. Launch the app folder itself rather than a parent folder.',
  liveSyncStopped: 'Live sync stopped: {message}',
  missingToken: 'This launch link has no token. Open the exact link the launcher printed.',
  launchEnded: 'This launch has ended: the launcher was restarted. Open the new link bfwc-launch printed.',
  insecureLauncher: 'This launcher serves plain http, and the runtime runs applications only on https preview origins. Start the launcher with https (the default).',
  originsUnreachable:
    'The preview origin {origin} could not be reached ({detail}). Trust the launcher’s local CA (bfwc-launch --trust prints the step) and use Chromium or Firefox: Safari may not resolve *.localhost names.',
  loadingTitle: 'Starting {name}',
  elapsed: '{time} elapsed',
  launchSteps: 'Launch steps',
  stepFiles: 'Read project files',
  stepTasks: 'Install and prepare',
  stepBuild: 'Build',
  stepStart: 'Start services',
  stepFilesActive: 'Reading project files',
  stepTasksActive: 'Installing and preparing',
  stepBuildActive: 'Building',
  stepStartActive: 'Starting services',
  loadingStatus: 'Step {step} of {total} · {name}',
  loadingStatusPct: 'Step {step} of {total} · {name} · {pct}%',
  timeLeft: 'about {minutes} min left',
  filesRead: 'Files read',
  factFiles: '{done} of {total} files',
  factMegabytes: '{done} of {total} MB',
  factFrom: 'from {root}',
  foldersTable: 'Files by folder',
  folderColumn: 'Folder',
  usedByColumn: 'Used by',
  filesColumn: 'Files',
  folderRoot: '(project root)',
  folderCount: '{done} / {total}',
  filesReadSummary: '{files} files · {mb} MB read',
  serviceStepTable: 'Services in this step',
  serviceColumn: 'Service',
  stateColumn: 'State',
  timeColumn: 'Time',
  outputColumn: 'Latest output',
  serviceFinished: 'finished',
  serviceRestarted: 'restarted {count}×',
  nowReading: 'Now',
  notRead: 'Not read: {names}',
  notReadMore: 'Not read: {names} and {count} more',
  notReadWhy: 'Directories skipped by .gitignore and the launcher’s ignore rules.',
  firstLaunchNote: 'A first launch can take several minutes. The next launch in this browser reuses its builds and database and is faster.',
  waitingForFiles: 'Waiting for files',
  queued: 'Queued',
  plannedTask: 'task',
  plannedAfter: 'after {services}',
  defaultSite: 'default',
  shownInPreview: 'Shown in preview',
  websitesCount: '{count} websites in this project',
  websiteSwitcher: 'Website shown in the preview',
  reloadPreview: 'Reload preview',
  previewAddress: 'Preview address',
  loadingEndedNoPage: 'The services are up, but none serves a page',
  loadingFailed: 'The launch stopped before a page was served',
  progressColumn: 'Progress',
  stateDiscovered: 'discovered',
  statePreparing: 'preparing',
  stateStarting: 'starting',
  stateReady: 'ready',
  stateRunning: 'running',
  stateStopping: 'stopping',
  stateStopped: 'stopped',
  stateFailed: 'failed',
  launchLogPlan: 'plan: {files} files, {mb} MB in {folders} folders',
  launchLogRead: 'read {pct}% · {done} / {total} files · {mb} MB · now {folder}',
  launchLogFilesRead: 'files read in {time}',
  launchLogStepStarted: 'step {name} started',
  launchLogStepDone: 'step {name} done in {time}',
  launchLogScan: 'scanning: {files} files found · now {folder}',
  launchLogEnded: 'launch ended: {outcome}',
  launchLogPageServed: 'a page is served',
  launchLogServiceReady: '{service} ready',
  launchLogServiceReadyPort: '{service} ready (port {port})',
  launchLogServiceFinished: '{service} finished',
  startRunning: '{ready} of {total} running',
  startRunningStarting: '{ready} of {total} running · starting: {ids}',
  connectionLost: 'Lost the connection to the launcher. Is bfwc-launch still running? If it was restarted, open its new link once it is running.',
  pageReloaded: 'Page reloaded: restarting the launch. Builds and the database are reused.',
  hideFinished: 'Hide finished ({count})',
  typeApplication: 'application',
  typeDatabase: 'database',
  typeTraining: 'training',
});

/** The defaults with `overrides` on top; anything that is not a string is ignored. */
export function resolveLabels(overrides: Partial<Record<keyof LauncherLabels, unknown>> | undefined): LauncherLabels {
  const labels: LauncherLabels = { ...DEFAULT_LAUNCHER_LABELS };
  if (!overrides || typeof overrides !== 'object') return labels;
  for (const key of Object.keys(DEFAULT_LAUNCHER_LABELS) as (keyof LauncherLabels)[]) {
    const value = overrides[key];
    if (typeof value === 'string') labels[key] = value;
  }
  return labels;
}

/** `template` with each `{name}` replaced by `values[name]` (unknown names stay as written). */
export function formatLabel(template: string, values: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : match));
}
