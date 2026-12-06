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
import type { FilesPlan, FilesProgress, PlannedService } from './launchProgress.js';
import { filesPercent, loadingStatusOf } from './loadingMath.js';
import { defaultPreviewOf } from './previewTarget.js';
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
}

const nextFrame = (draw: () => void): void => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => draw());
  else setTimeout(draw, 16);
};

export function createLoadingController(options: LoadingControllerOptions) {
  const { labels, view, planned } = options;
  const now = options.now ?? (() => Date.now());
  const schedule = options.schedule ?? nextFrame;
  const panel = createLoadingPanel(labels);
  const startedAt = now();
  let plan: FilesPlan | undefined;
  let progress: FilesProgress | undefined;
  let filesDone = false;
  let snapshots: readonly ServiceSnapshot[] = [];
  let finished = false;
  let queued = false;

  const stepServices = (): StepService[] =>
    planned.map((entry) => ({ id: entry.id, oneShot: entry.oneShot, state: snapshots.find((snapshot) => snapshot.id === entry.id)?.state ?? 'discovered' }));

  /** Redraw the panel; `withStatus` also writes the header (the clock's tick does not: it would overwrite a message set since). */
  function draw(withStatus = true): void {
    queued = false;
    if (finished) return;
    const steps = launchStepsOf({ ...(plan ? { plan } : {}), ...(progress ? { progress } : {}), filesDone, services: stepServices() });
    panel.update({ title: options.title, elapsedMs: now() - startedAt, steps, ...(plan ? { plan } : {}), ...(progress ? { progress } : {}) });
    const status = loadingStatusOf(labels, steps, plan ? filesPercent(plan, progress) : undefined);
    if (status && withStatus) view.header.setStatus(status);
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
      request();
    },
    onProgress(next: FilesProgress): void {
      progress = next;
      request();
    },
    /** The snapshot has arrived: the files step is done, and the unblocked planned services stop waiting for files. */
    filesRead(): void {
      filesDone = true;
      view.services.setPlanned(planned, false);
      request();
    },
    /** The runtime's services changed: the steps follow them; the panel goes away once a page is served. */
    observe(list: readonly ServiceSnapshot[]): void {
      snapshots = list;
      if (defaultPreviewOf(list)) {
        finished = true;
        clearInterval(clock);
        return;
      }
      request();
    },
    /** The launch ended (a failure, or services up with no page): draw the panel a last time, leave the header alone, stop the clock. */
    stop(): void {
      draw(false);
      finished = true;
      clearInterval(clock);
    },
  };
}

export type LoadingController = ReturnType<typeof createLoadingController>;
