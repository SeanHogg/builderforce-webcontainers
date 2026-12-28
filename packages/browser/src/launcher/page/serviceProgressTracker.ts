/**
 * What the loading panel's services table needs beyond the runtime's snapshots: when each service's current
 * attempt started, when it settled, and its latest output line. Fed by the controller; owns no DOM and no
 * schedule.
 */
import { stripAnsi } from '@seanhogg/builderforce-webcontainers-core';
import type { ServiceSnapshot } from '../../app/types.js';
import { UNDER_WAY } from './launchSteps.js';
import type { LaunchStepId, PlannedService } from './launchProgress.js';
import { isSettledState, serviceStepRowsOf, stepListsService, type ServiceStepRow } from './serviceStepRows.js';

/** The longest output line kept; a longer one is cut with an ellipsis. */
export const MAX_LINE_CHARS = 200;
/** Of a very long single line only this much is looked at before the escapes are stripped. */
const LOOK_AT_CHARS = 4000;

/**
 * The last non-blank line of `text`, ANSI escapes stripped, capped at {@link MAX_LINE_CHARS}; undefined when there is none.
 * Scans from the end, so only the last line (not the chunk) is stripped.
 */
export function lastLineOf(text: string): string | undefined {
  let end = text.length;
  while (end > 0) {
    const cut = Math.max(text.lastIndexOf('\n', end - 1), text.lastIndexOf('\r', end - 1));
    const line = stripAnsi(text.slice(cut + 1, Math.min(end, cut + 1 + LOOK_AT_CHARS))).trim();
    if (line !== '') return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line;
    end = cut;
  }
  return undefined;
}

export interface ServiceProgressTrackerOptions {
  now: () => number;
  planned: readonly PlannedService[];
}

export function createServiceProgressTracker(options: ServiceProgressTrackerOptions) {
  const { now, planned } = options;
  const oneShotOf = new Map(planned.map((service) => [service.id, service.oneShot]));
  const firstSeenAt = new Map<string, number>();
  const settledAt = new Map<string, number>();
  const lastLines = new Map<string, string>();
  const snapshots = new Map<string, ServiceSnapshot>();

  return {
    /** The runtime's services changed: note first-under-way and settled times. A restart (settled, then under way again) counts afresh. */
    observe(list: readonly ServiceSnapshot[]): void {
      snapshots.clear();
      const at = now();
      for (const snapshot of list) {
        const { id, state } = snapshot;
        snapshots.set(id, snapshot);
        const oneShot = oneShotOf.get(id) ?? false;
        const settled = isSettledState(oneShot, state);
        const underWay = UNDER_WAY.has(state);
        if (underWay && !settled && settledAt.has(id)) firstSeenAt.set(id, at);
        else if (!firstSeenAt.has(id) && (underWay || settled)) firstSeenAt.set(id, at);
        if (!settled) settledAt.delete(id);
        else if (!settledAt.has(id)) settledAt.set(id, at);
      }
    },
    /** A service wrote output: keep its last line. True when that line is new. */
    output(entry: { serviceId: string; text: string }): boolean {
      const line = lastLineOf(entry.text);
      if (line === undefined || lastLines.get(entry.serviceId) === line) return false;
      lastLines.set(entry.serviceId, line);
      return true;
    },
    stateOf: (id: string) => snapshots.get(id)?.state,
    isOneShot: (id: string) => oneShotOf.get(id) ?? false,
    /** Whether `step` lists `serviceId`. */
    lists(step: LaunchStepId, serviceId: string): boolean {
      const oneShot = oneShotOf.get(serviceId);
      return oneShot !== undefined && stepListsService(step, oneShot);
    },
    rowsFor(step: LaunchStepId, at: number = now()): ServiceStepRow[] {
      return serviceStepRowsOf(step, { planned, snapshots, firstSeenAt, settledAt, lastLines, now: at });
    },
  };
}
