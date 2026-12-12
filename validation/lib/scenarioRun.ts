// Runs one scenario to a verdict: launch the project on the local build, open the launcher page, and wait on the
// environment channel (never the page's DOM) until every service is terminal or the timeout passes.
import { startLocalLauncher, type EnvironmentControl, type StartedLauncher } from './localLauncher';
import type { Scenario } from './scenarios';
import { verdictOf, type ServiceVerdict } from './verdict';

/** What the runner needs of a Playwright page. */
export interface PageLike {
  goto(url: string): Promise<unknown>;
}

export interface ScenarioResult {
  name: string;
  ok: boolean;
  durationMs: number;
  services: ServiceVerdict[];
  /** On failure: the last lines of each failing service (or of the whole run when none is attributable). */
  logTail: string[];
  problems: string[];
  reports: unknown[];
  errors: string[];
}

const TAIL = 40;

/**
 * Waits until `done()` holds after a change, or `timeoutMs`; `promise` resolves true when it held. A slow poll covers a
 * missed event. `cancel()` releases the timers and the subscription (resolving false), so an abandoned wait leaves nothing behind.
 */
function waitFor(environment: EnvironmentControl, done: () => boolean, timeoutMs: number): { promise: Promise<boolean>; cancel: () => void } {
  let cancel = () => {};
  const promise = new Promise<boolean>((resolve) => {
    let finished = false;
    const finish = (value: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(poll);
      off();
      resolve(value);
    };
    cancel = () => finish(false);
    const check = () => done() && finish(true);
    const off = environment.onChange(check);
    const timer = setTimeout(() => finish(false), timeoutMs);
    const poll = setInterval(check, 1000);
    check();
  });
  return { promise, cancel };
}

function failureLogTail(environment: EnvironmentControl, failing: readonly string[]): string[] {
  const lines = environment.logs?.() ?? [];
  const label = (l: { serviceId: string; text: string }) => `[${l.serviceId}] ${l.text}`;
  const own = failing.length > 0 ? lines.filter((l) => failing.includes(l.serviceId)) : [];
  return (own.length > 0 ? own : lines).slice(-TAIL).map(label);
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runScenario(args: {
  scenario: Scenario;
  page: PageLike;
  timeoutMs: number;
  generation?: number;
  /** Aborting cancels the wait and closes the launcher; the result is a failure saying so. */
  signal?: AbortSignal;
  /** Test seam. */
  deps?: { startLauncher?: typeof startLocalLauncher };
}): Promise<ScenarioResult> {
  const { scenario, page, timeoutMs, generation, signal } = args;
  const startLauncher = args.deps?.startLauncher ?? startLocalLauncher;
  const started = Date.now();
  let session: StartedLauncher | undefined;
  let cancelWait = () => {};
  const onAbort = () => cancelWait();
  signal?.addEventListener('abort', onAbort, { once: true });
  const abortedResult = (): ScenarioResult => ({ name: scenario.name, ok: false, durationMs: Date.now() - started, services: [], logTail: [], problems: ['aborted'], reports: session?.reports ?? [], errors: [] });
  try {
    if (signal?.aborted) return abortedResult();
    session = await startLauncher({ projectDir: scenario.dir, environment: scenario.environment, generation });
    if (signal?.aborted) return abortedResult();
    const { launcher } = session;
    // Subscribe (inside waitFor) before the page connects, so the first frame cannot be missed.
    const wait = waitFor(launcher.environment, () => verdictOf(launcher.environment.view(), scenario.expect).settled, timeoutMs);
    cancelWait = wait.cancel;
    if (signal?.aborted) return abortedResult();
    await page.goto(launcher.url);
    const reachedTerminal = await wait.promise;
    if (signal?.aborted) return abortedResult();
    const verdict = verdictOf(launcher.environment.view(), scenario.expect, !reachedTerminal);
    const failing = verdict.services.filter((s) => s.reason !== undefined || s.state === 'failed' || s.state === 'stopped').map((s) => s.id);
    return {
      name: scenario.name,
      ok: verdict.ok,
      durationMs: Date.now() - started,
      services: verdict.services,
      logTail: verdict.ok ? [] : failureLogTail(launcher.environment, failing),
      problems: verdict.problems,
      reports: session.reports,
      errors: session.errors.map(describe),
    };
  } catch (error) {
    return { name: scenario.name, ok: false, durationMs: Date.now() - started, services: [], logTail: [], problems: [`could not run: ${describe(error)}`], reports: session?.reports ?? [], errors: [describe(error)] };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    cancelWait();
    await session?.close().catch((error) => console.error(`[scenario ${scenario.name}] close failed: ${describe(error)}`));
  }
}

/** The message a failed result is reported with: each problem, then the log tail. */
export function failureMessage(result: ScenarioResult): string {
  const states = result.services.map((s) => `  ${s.id}: ${s.state}${s.reason ? ` - ${s.reason}` : ''}`);
  return [`Scenario "${result.name}" failed after ${Math.round(result.durationMs / 1000)}s`, ...result.problems.map((p) => `- ${p}`), ...(states.length ? ['Services:', ...states] : []), ...(result.logTail.length ? ['Log tail:', ...result.logTail.map((l) => `  ${l}`)] : []), ...(result.errors.length ? ['Launcher errors:', ...result.errors.map((e) => `  ${e}`)] : [])].join('\n');
}
