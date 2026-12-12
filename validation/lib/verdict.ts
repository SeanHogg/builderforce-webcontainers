// The pass/fail rule for one launched scenario, from the environment view. Pure: no browser, no launcher.
import type { EnvironmentViewLike } from './localLauncher';

export interface ServiceVerdict {
  id: string;
  state: string;
  reason?: string;
}

export interface Verdict {
  ok: boolean;
  /** Every service is in a state that will not change by itself (up, finished, failed or stopped). */
  settled: boolean;
  services: ServiceVerdict[];
  /** One line per problem, for the failure message. */
  problems: string[];
}

const UP = new Set(['ready', 'running']);

type ServiceViewLike = EnvironmentViewLike['services'][number];

/** Up, or a one-off that finished. */
const isUp = (s: ServiceViewLike) => UP.has(s.state) || (s.state === 'stopped' && s.finished === true);
/** Up, finished, failed, or stopped: nothing more will happen without a command. A failure the supervisor will retry is not final. */
const isTerminal = (s: ServiceViewLike) => isUp(s) || (s.state === 'failed' && s.lastError?.willRestart !== true) || s.state === 'stopped';

const reasonOf = (s: ServiceViewLike): string | undefined => (s.lastError ? `${s.lastError.phase}: ${s.lastError.message}` : s.exitCode !== undefined ? `exit code ${s.exitCode}` : undefined);

type Expected = { services?: readonly string[] };

const missingExpected = (view: EnvironmentViewLike, expected?: Expected): string[] => {
  const ids = new Set(view.services.map((s) => s.id));
  return (expected?.services ?? []).filter((id) => !ids.has(id));
};

/** True once a view exists with at least one service, every expected service present, and every service terminal. */
export const isSettled = (view: EnvironmentViewLike | null, expected?: Expected): boolean =>
  view !== null && view.services.length > 0 && missingExpected(view, expected).length === 0 && view.services.every(isTerminal);

/**
 * The verdict for `view`. `timedOut` says the wait is over: a service still starting is then a failure, and a missing view is
 * "no frame from the page". Before the timeout an unsettled view is simply not ok and not settled.
 */
export function verdictOf(view: EnvironmentViewLike | null, expected?: Expected, timedOut = false): Verdict {
  if (view === null) return { ok: false, settled: false, services: [], problems: [timedOut ? 'no frame from the page' : 'waiting for the first frame from the page'] };
  const problems: string[] = [];
  const services = view.services.map((s): ServiceVerdict => {
    const reason = reasonOf(s);
    if (!isUp(s)) {
      if (s.state === 'failed') problems.push(`${s.id}: failed${reason ? ` (${reason})` : ''}`);
      else if (s.state === 'stopped') problems.push(`${s.id}: stopped${reason ? ` (${reason})` : ''}`);
      else if (timedOut) problems.push(`${s.id}: still ${s.state} at the timeout`);
    }
    return { id: s.id, state: s.state, ...(!isUp(s) && reason ? { reason } : {}) };
  });
  if (view.services.length === 0 && timedOut) problems.push('no services in the environment');
  for (const id of missingExpected(view, expected)) problems.push(`${id}: expected service is missing from the environment`);
  const settled = isSettled(view, expected);
  return { ok: settled && problems.length === 0, settled, services, problems };
}
