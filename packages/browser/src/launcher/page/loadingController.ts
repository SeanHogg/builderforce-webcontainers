/**
 * Drives the loading panel, the header status and the planned-services list from what a launch
 * reports: the files plan and progress, the end of the read, and the runtime's service snapshots.
 * It owns no layout (`view/loadingPanel.ts`) and no step rules (`launchSteps.ts`); it only feeds
 * the one from the other and coalesces redraws (thousands of files arrive in a burst; the panel
 * draws once per frame, and once a second for its clock).
 */
import type { ServiceSnapshot } from '../../app/types.js';
import type { LauncherLabels } from '../labels.js';
import { launchStepsOf, type StepService } from './launchSteps.js';
import { createLaunchLog, LAUNCH_LOG_ID, type ScanReport, type ServiceReport } from './launchLog.js';
import type { FilesPlan, FilesProgress, LaunchStepId, PlannedService } from './launchProgress.js';
import { filesPercent, headlineStepOf, loadingStatusOf, type LoadingOutcome } from './loadingMath.js';
import { createServiceProgressTracker } from './serviceProgressTracker.js';
import { createLoadingPanel } from './view/loadingPanel.js';
import type { LauncherView } from './view/launcherView.js';

export interface LoadingControllerOptions {
  labels: LauncherLabels;
  view: LauncherView;
  /** The project's name, for the panel's heading. */
  title: string;
  /** The manifest's services: listed in the Services panel at once, and the steps' one-shot/long-running split. */
  planned: readonly PlannedService[];
  now?: () => number;
  /** Schedules a redraw (a frame by default). */
  schedule?: (draw: () => void) => void;
  /** This tab already started this launch (the page was reloaded): the panel and the log say the launch restarts. */
  reloaded?: boolean;
}

const nextFrame = (draw: () => void): void => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => draw());
  else setTimeout(draw, 16);
};

/** A runtime snapshot as the launch log reads it: its state, port and exit code, and whether the manifest plans it as a one-shot. */
function serviceReportOf(snapshot: ServiceSnapshot, planned: readonly PlannedService[]): ServiceReport {
  const { id, state, port, exitCode } = snapshot;
  return { id, state, oneShot: planned.find((entry) => entry.id === id)?.oneShot ?? false, ...(port !== undefined ? { port } : {}), ...(exitCode !== undefined ? { exitCode } : {}) };
}

export function createLoadingController(options: LoadingControllerOptions) {
  const { labels, view, planned } = options;
  const now = options.now ?? (() => Date.now());
  const schedule = options.schedule ?? nextFrame;
  const panel = createLoadingPanel(labels);
  const startedAt = now();
  // The launch's own lines go to the log the Logs panel and "Copy diagnostics" read.
  const log = createLaunchLog({ labels, now, write: (text) => view.logs.append({ serviceId: LAUNCH_LOG_ID, source: 'runtime', text }) });
  if (options.reloaded) log.info(labels.pageReloaded);
  let plan: FilesPlan | undefined;
  let progress: FilesProgress | undefined;
  let filesDone = false;
  let snapshots: readonly ServiceSnapshot[] = [];
  let finished = false;
  let queued = false;
  let stoppedAt: number | undefined;
  // The services table's times and output lines.
  const tracker = createServiceProgressTracker({ now, planned });
  let headlineId: LaunchStepId | undefined;

  const stepServices = (): StepService[] =>
    planned.map((entry) => ({ id: entry.id, oneShot: entry.oneShot, state: snapshots.find((snapshot) => snapshot.id === entry.id)?.state ?? 'discovered' }));

  /**
   * Redraw the panel; `withStatus` also writes the header, but only while the files step is the active one: after that
   * `main.ts` owns the header (it says what it is doing: booting, setup N of M, starting services).
   */
  function draw(withStatus = true, outcome?: LoadingOutcome): void {
    queued = false;
    if (finished) return;
    const steps = launchStepsOf({ ...(plan ? { plan } : {}), ...(progress ? { progress } : {}), filesDone, services: stepServices(), labels });
    log.steps(steps);
    const headlineStep = headlineStepOf(steps);
    headlineId = headlineStep?.id;
    const serviceRows = headlineStep ? tracker.rowsFor(headlineStep.id, stoppedAt ?? now()) : [];
    panel.update({
      serviceRows,
      title: options.title,
      elapsedMs: (stoppedAt ?? now()) - startedAt,
      steps,
      filesDone,
      ...(options.reloaded ? { notice: labels.pageReloaded } : {}),
      ...(outcome ? { outcome } : {}),
      ...(plan ? { plan } : {}),
      ...(progress ? { progress } : {}),
    });
    const status = loadingStatusOf(labels, steps, plan ? filesPercent(plan, progress) : undefined);
    const filesActive = steps.some((step) => step.id === 'files' && step.state === 'active');
    if (status && withStatus && filesActive) view.header.setStatus(status);
  }

  function request(): void {
    if (queued || finished) return;
    queued = true;
    schedule(() => draw());
  }

  view.preview.showLoading(panel.root);
  view.services.setPlanned(planned, true);
  draw();
  const clock = setInterval(() => {
    if (finished) clearInterval(clock);
    else draw(false);
  }, 1000);

  return {
    onPlan(next: FilesPlan): void {
      plan = next;
      log.plan(next);
      request();
    },
    onProgress(next: FilesProgress): void {
      progress = next;
      log.progress(plan, next);
      request();
    },
    /** The scan of the project (before the plan): a "scanning" log line, at most every 5 s. */
    scan(report: ScanReport): void {
      log.scan(report);
    },
    /** What "Copy diagnostics" prints under "Launch timings". */
    timings: () => log.timings(),
    /** The snapshot has arrived: the files step is done, and the unblocked planned services stop waiting for files. */
    filesRead(): void {
      filesDone = true;
      log.filesRead();
      view.services.setPlanned(planned, false);
      request();
    },
    /** The runtime's services changed: the steps follow them; the panel goes away once the intended site is running. Service ready/finished lines keep being logged after that. */
    observe(list: readonly ServiceSnapshot[]): void {
      snapshots = list;
      tracker.observe(list);
      // The log keeps recording each service's first ready / finished after the panel is gone.
      log.services(list.map((snapshot) => serviceReportOf(snapshot, planned)));
      request();
    },
    /** A service wrote output: its last non-empty line (ANSI stripped) shows in the step's services table. A no-op once the panel ended. */
    serviceOutput(entry: { serviceId: string; text: string }): void {
      if (finished) return;
      // The line is always kept; a redraw is asked for only when the table on show lists that service.
      if (tracker.output(entry) && headlineId !== undefined && tracker.lists(headlineId, entry.serviceId)) request();
    },
    /** The preview started framing a service (the view's one resolver decided, or the user picked one): the panel ends and its clock stops. Once. */
    pageShown(): void {
      if (finished) return;
      draw(false);
      log.end('page');
      finished = true;
      clearInterval(clock);
    },
    /**
     * The launch ended with no page served (`failed`, or services up and none serving): the panel says so, the clock stops
     * with its time frozen, and the planned services stop waiting for files. The header is `main.ts`'s. A no-op once a page was served.
     */
    stop(outcome: LoadingOutcome): void {
      if (finished) return;
      stoppedAt = now();
      draw(false, outcome);
      log.end(outcome);
      view.services.setPlanned(planned, false);
      finished = true;
      clearInterval(clock);
    },
  };
}

export type LoadingController = ReturnType<typeof createLoadingController>;
