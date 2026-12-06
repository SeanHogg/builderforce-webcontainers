/**
 * A service's state and type as words, through the labels: the ONE map the card, the switcher and the planned
 * list share. A value the map does not know (a newer runtime's) shows as it is.
 */
import type { LauncherLabels } from '../../labels.js';

function pick(words: Record<string, string>, key: string): string {
  return Object.hasOwn(words, key) ? words[key]! : key;
}

export function stateText(labels: LauncherLabels, state: string): string {
  return pick(
    {
      discovered: labels.stateDiscovered,
      preparing: labels.statePreparing,
      starting: labels.stateStarting,
      ready: labels.stateReady,
      running: labels.stateRunning,
      stopping: labels.stateStopping,
      stopped: labels.stateStopped,
      failed: labels.stateFailed,
    },
    state,
  );
}

export function typeText(labels: LauncherLabels, type: string): string {
  return pick({ application: labels.typeApplication, database: labels.typeDatabase, training: labels.typeTraining }, type);
}
