/**
 * The launcher page's loading-panel labels: launch steps, file progress, the services table, service states and
 * types, and the launch log lines. Composed with the shell labels in `../labels.ts`; import from there.
 */
export interface ProgressLabels {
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
  /** Facts line. `{done}` and `{total}` are sizes already formatted by core's `formatBytes` (`12.4 MB`), shown bold. */
  factSize: string;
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
  /** After the files step: the one line left of the read. `{files}`, `{size}` (formatted by `formatBytes`, unit included). */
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
  /** Launch log lines (the Logs panel, `[launcher]`). `{files}`, `{size}` (formatted, unit included), `{folders}`. */
  launchLogPlan: string;
  /** `{pct}`, `{done}`, `{total}`, `{size}` (formatted, unit included), `{folder}`. */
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

export const PROGRESS_LABELS: Readonly<ProgressLabels> = {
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
  factSize: '{done} of {total}',
  factFrom: 'from {root}',
  foldersTable: 'Files by folder',
  folderColumn: 'Folder',
  usedByColumn: 'Used by',
  filesColumn: 'Files',
  folderRoot: '(project root)',
  folderCount: '{done} / {total}',
  filesReadSummary: '{files} files · {size} read',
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
  launchLogPlan: 'plan: {files} files, {size} in {folders} folders',
  launchLogRead: 'read {pct}% · {done} / {total} files · {size} · now {folder}',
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
};
