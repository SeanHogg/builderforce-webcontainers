/**
 * What the loading panel's centre lists once the files are read: the services of the headline step, each
 * with its state, how long it has been under way, and its latest output line. Pure — the tracker feeds it
 * the manifest's services, the runtime's snapshots and the times it noted; no DOM, no clock of its own.
 */
import type { ServiceState } from '@seanhogg/builderforce-webcontainers-core/app';
import type { ServiceSnapshot } from '../../app/types.js';
import type { LaunchStepId, PlannedService } from './launchProgress.js';

export interface ServiceStepRow {
  id: string;
  /** The runtime's state for it (`discovered` before it reports). */
  state: ServiceState;
  /** Runs to completion (an install, a migration) rather than staying up. */
  oneShot: boolean;
  /** Restarts in a row. */
  restarts: number;
  exitCode?: number;
  /** Time under way: since this attempt started, frozen at its finish / ready / failed time. Absent before it starts. */
  elapsedMs?: number;
  /** Its last non-empty output line. */
  lastLine?: string;
}

export interface ServiceStepRowsInput {
  planned: readonly PlannedService[];
  snapshots: readonly ServiceSnapshot[];
  /** When each service's current attempt was first seen under way (ms, the tracker's clock). */
  firstSeenAt: ReadonlyMap<string, number>;
  /** When each service last settled (see {@link isSettledState}). */
  settledAt: ReadonlyMap<string, number>;
  lastLines: ReadonlyMap<string, string>;
  now: number;
}

/** Whether `step` lists a service: `tasks` the one-shot ones, `build` and `start` the long-running ones, `files` none. */
export function stepListsService(step: LaunchStepId, oneShot: boolean): boolean {
  return step !== 'files' && oneShot === (step === 'tasks');
}

/** The ONE definition of settled: a one-shot that stopped, a long-running service that is up, or any service that failed. */
export function isSettledState(oneShot: boolean, state: ServiceState): boolean {
  if (state === 'failed') return true;
  return oneShot ? state === 'stopped' : state === 'running' || state === 'ready';
}

/** The rows of `step`, in manifest order. */
export function serviceStepRowsOf(step: LaunchStepId, input: ServiceStepRowsInput): ServiceStepRow[] {
  return input.planned
    .filter((service) => stepListsService(step, service.oneShot))
    .map((service) => {
      const snapshot = input.snapshots.find((entry) => entry.id === service.id);
      const first = input.firstSeenAt.get(service.id);
      const settled = input.settledAt.get(service.id);
      const lastLine = input.lastLines.get(service.id);
      return {
        id: service.id,
        state: snapshot?.state ?? 'discovered',
        oneShot: service.oneShot,
        restarts: snapshot?.restarts ?? 0,
        ...(snapshot?.exitCode !== undefined ? { exitCode: snapshot.exitCode } : {}),
        ...(first !== undefined ? { elapsedMs: Math.max(0, (settled ?? input.now) - first) } : {}),
        ...(lastLine !== undefined ? { lastLine } : {}),
      };
    });
}

const PAST_PREPARING: ReadonlySet<ServiceState> = new Set(['starting', 'ready', 'running', 'stopped', 'failed']);

/** The bar's 0-100 for a step's rows: `build` is the share past `preparing`, the others the share settled. */
export function stepPercent(step: LaunchStepId, rows: readonly ServiceStepRow[]): number {
  if (rows.length === 0) return 0;
  const done = rows.filter((row) => (step === 'build' ? PAST_PREPARING.has(row.state) : isSettledState(row.oneShot, row.state))).length;
  return Math.floor((done / rows.length) * 100);
}
