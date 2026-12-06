/**
 * The launcher server went away (bfwc-launch stopped, the network dropped). ONE place says so: the header's error
 * state, the issues panel's summary and the loading panel, all through the controls they already have.
 */
import type { LauncherLabels } from '../labels.js';
import type { LoadingController } from './loadingController.js';
import type { LauncherView } from './view/launcherView.js';

/** True for a request that never got an answer: `fetch` rejects with a TypeError for a network failure (an HTTP error status is an answered request, not this). */
export function isConnectionLost(error: unknown): boolean {
  return error instanceof TypeError;
}

/** Say the connection is lost, and end the loading panel (no spinner for a launch that cannot go on). Safe to call again. */
export function showConnectionLost(view: LauncherView, labels: LauncherLabels, loading?: LoadingController): void {
  loading?.stop('lost');
  view.problems.setSummary(labels.connectionLost);
  view.header.setStatus(labels.connectionLost, 'error');
}
