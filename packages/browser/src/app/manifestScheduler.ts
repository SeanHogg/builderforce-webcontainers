/**
 * The manifest's scheduler: every cron trigger of the manifest — its `jobs` AND its agents' `triggers.cron` — fired
 * in the runtime under ONE lock per application, whatever hosts it. A browser tab, the VS Code launcher page and a
 * cloud host (an alarm that wakes a headless container) differ only in the {@link ScheduleHost} they hand it: the
 * lock, where each trigger's last fire is kept, and the clock.
 *
 * Two ways to drive it, one implementation:
 *  - `start()`: timers arm and fire while this host holds the lock (a tab or the launcher page, open);
 *  - `runDue()`: fire, once, every trigger whose time came since its last fire, and settle when they have run — what a
 *    cloud alarm calls when it wakes the container (`nextFireAt()` says when to set the next alarm).
 *
 * Each trigger's last fire is kept in the host's cursors (keyed by the scope, the trigger and a digest of what it
 * runs), so a reload neither repeats a fire nor forgets one, and an edited job starts afresh. What a fire runs is the
 * caller's: a job through {@link ScheduleTargets.job} (`createJobRunner`), an agent through
 * {@link ScheduleTargets.agent} (the workforce's `fireAgentTrigger`), bound when the workforce starts.
 */
import { isValidTimeZone, nextFire, parseCron, type AppManifest, type JobSpec } from '@seanhogg/builderforce-webcontainers-core/manifest';
import type { RuntimeLease } from '../shared/runtimeLease.js';
import { collectTriggers, createJobScheduler, type InvalidTrigger, type JobScheduler, type ScheduledTrigger, type SkipReason } from './jobScheduler.js';

/** Where each trigger's last fire is kept (ms since the epoch). `write` answers whether it was kept. */
export interface ScheduleCursors {
  read(key: string): number | undefined;
  write(key: string, ms: number): boolean;
}

/** Why a fire did not run: the scheduler's own reasons, or `no-target` (nothing is bound to run it, e.g. no workforce yet). */
export type ScheduleSkipReason = SkipReason | 'no-target';

/**
 * The SCHEDULE HOST port: what a host hands the scheduler to drive it. `browserScheduleHost` is the tab's (a Web Lock
 * and `localStorage`); a cloud host supplies its own lock (it is the only owner of its container), cursors (its run
 * records) and clock.
 */
export interface ScheduleHost {
  /** ONE lock per application: only its owner fires. */
  lease: RuntimeLease;
  cursors: ScheduleCursors;
  now?(): Date;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  /** A fire that failed (its target threw, or its cursor could not be kept). */
  onError(error: unknown, trigger: ScheduledTrigger, at: Date): void;
  onSkip?(trigger: ScheduledTrigger, at: Date, reason: ScheduleSkipReason): void;
}

/** What a fire runs. A trigger with no target bound is skipped (`no-target`), never an error. */
export interface ScheduleTargets {
  job?(name: string, job: JobSpec, at: Date, signal: AbortSignal): Promise<void>;
  agent?(trigger: ScheduledTrigger, at: Date, signal: AbortSignal): Promise<void>;
}

export interface ManifestSchedulerOptions {
  manifest: Pick<AppManifest, 'jobs' | 'agents'>;
  host: ScheduleHost;
  /** What identifies this application's schedule across launches (the project and environment): the cursors' key prefix. */
  scope: string;
  targets?: ScheduleTargets;
}

export interface ManifestScheduler {
  /** Every cron trigger of the manifest (`job:<name>`, `agent:<id>:<index>`). */
  readonly triggers: readonly ScheduledTrigger[];
  /** Triggers never armed (a bad cron or time zone; the manifest already reports them). */
  readonly invalid: readonly InvalidTrigger[];
  /** Arm the timers; they fire while the host holds the lock. */
  start(): void;
  /** Disarm every timer; running fires keep running. */
  stop(): void;
  /** Bind (or replace) what fires run; returns the function that unbinds exactly these. */
  bind(targets: ScheduleTargets): () => void;
  /** The earliest instant any trigger fires next, after its last fire and now; undefined when none ever does. */
  nextFireAt(): Date | undefined;
  /** Fire, once each, every trigger due since its last fire (the latest due instant) and settle when they ran. The number fired. */
  runDue(): Promise<number>;
  /** Settles once no fire is running. */
  idle(): Promise<void>;
}

/** The cursor key prefix. */
export const SCHEDULE_CURSOR_PREFIX = 'bfwc.schedule.';
/** How many due instants `runDue` walks for one trigger before it settles for the latest found (a cursor years old). */
const RUN_DUE_WALK_LIMIT = 10_000;

/** A short, stable digest of what a trigger runs: an edited job or trigger keeps a cursor of its own. FNV-1a, 32-bit. */
function digest(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** The lease, shared: the claimed lease accepts one owner listener, and every trigger's timers must wake on a transfer. */
function sharedLease(lease: RuntimeLease): RuntimeLease & { close(): void } {
  const listeners = new Set<() => void>();
  let listening = false;
  return {
    get state() {
      return lease.state;
    },
    assertFence: (token) => lease.assertFence(token),
    onOwner(listener) {
      listeners.add(listener);
      if (listening) return;
      listening = true;
      lease.onOwner(() => listeners.forEach((wake) => wake()));
    },
    release: () => lease.release(),
    close: () => listeners.clear(),
  };
}

export function createManifestScheduler(options: ManifestSchedulerOptions): ManifestScheduler {
  const { host, manifest } = options;
  const now = () => host.now?.() ?? new Date();
  const lease = sharedLease(host.lease);
  const triggers = collectTriggers({ version: 1, ...manifest } as AppManifest);
  const bound: ScheduleTargets[] = options.targets ? [options.targets] : [];
  const running = new Set<Promise<unknown>>();

  /** The latest bound target of a kind. */
  const targetOf = <K extends keyof ScheduleTargets>(kind: K): ScheduleTargets[K] | undefined => [...bound].reverse().find((targets) => targets[kind])?.[kind];

  const keyOf = (trigger: ScheduledTrigger): string => {
    const runs = trigger.source === 'job' ? manifest.jobs?.[trigger.target] : trigger;
    return `${SCHEDULE_CURSOR_PREFIX}${JSON.stringify([options.scope, trigger.id, digest(JSON.stringify(runs ?? null))])}`;
  };

  /** One fire: kept in the cursor first (so no other start of this page repeats it), then run by its target. */
  async function fire(trigger: ScheduledTrigger, key: string, at: Date, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    const previous = host.cursors.read(key);
    if (previous !== undefined && at.getTime() <= previous) return;
    if (!host.cursors.write(key, at.getTime())) throw new Error(`Cannot keep the scheduled fire of ${trigger.id}.`);
    if (trigger.source === 'job') {
      const job = manifest.jobs?.[trigger.target];
      const run = targetOf('job');
      if (!job || !run) return host.onSkip?.(trigger, at, 'no-target');
      return run(trigger.target, job, at, signal);
    }
    const run = targetOf('agent');
    if (!run) return host.onSkip?.(trigger, at, 'no-target');
    return run(trigger, at, signal);
  }

  /** Track a running fire, for `idle`. */
  function tracked<T>(run: Promise<T>): Promise<T> {
    running.add(run);
    const done = () => running.delete(run);
    run.then(done, done);
    return run;
  }

  const invalid: InvalidTrigger[] = [];
  const schedulers: Array<{ trigger: ScheduledTrigger; key: string; scheduler: JobScheduler }> = [];
  for (const trigger of triggers) {
    const key = keyOf(trigger);
    const kept = host.cursors.read(key);
    const since = kept ?? now().getTime();
    // A first start is the cursor's origin: fires before it were never this schedule's.
    if (kept === undefined && lease.state.kind === 'owner') host.cursors.write(key, since);
    const scheduler = createJobScheduler({
      triggers: [trigger],
      since: new Date(since),
      lease,
      ...(host.now ? { now: () => host.now!() } : {}),
      ...(host.setTimer ? { setTimer: (fn: () => void, ms: number) => host.setTimer!(fn, ms) } : {}),
      ...(host.clearTimer ? { clearTimer: (handle: unknown) => host.clearTimer!(handle) } : {}),
      onFire: (fired, at, signal) => tracked(fire(fired, key, at, signal)),
      onError: (error, fired, at) => host.onError(error, fired, at),
      ...(host.onSkip ? { onSkip: (fired, at, reason) => host.onSkip!(fired, at, reason) } : {}),
    });
    invalid.push(...scheduler.invalid);
    if (scheduler.invalid.length === 0) schedulers.push({ trigger, key, scheduler });
  }

  /** The trigger's cron and zone, parsed (valid triggers only reach here). */
  const scheduleOf = (trigger: ScheduledTrigger) => {
    const parsed = parseCron(trigger.cron);
    const timeZone = trigger.timeZone ?? 'UTC';
    return parsed.ok && isValidTimeZone(timeZone) ? { schedule: parsed.schedule, timeZone } : undefined;
  };

  return {
    triggers,
    invalid,
    start: () => schedulers.forEach(({ scheduler }) => scheduler.start()),
    stop: () => schedulers.forEach(({ scheduler }) => scheduler.stop()),
    bind(targets) {
      bound.push(targets);
      return () => {
        const at = bound.indexOf(targets);
        if (at >= 0) bound.splice(at, 1);
      };
    },
    nextFireAt() {
      const from = now().getTime();
      let earliest: number | undefined;
      for (const { trigger, key } of schedulers) {
        const parsed = scheduleOf(trigger);
        if (!parsed) continue;
        const next = nextFire(parsed.schedule, new Date(Math.max(from, host.cursors.read(key) ?? from)), parsed.timeZone)?.getTime();
        if (next !== undefined && (earliest === undefined || next < earliest)) earliest = next;
      }
      return earliest === undefined ? undefined : new Date(earliest);
    },
    async runDue() {
      if (lease.state.kind !== 'owner') return 0;
      const nowMs = now().getTime();
      const fires: Promise<void>[] = [];
      for (const { trigger, key } of schedulers) {
        const parsed = scheduleOf(trigger);
        if (!parsed) continue;
        let cursor = host.cursors.read(key) ?? nowMs;
        let due: Date | undefined;
        for (let walked = 0; walked < RUN_DUE_WALK_LIMIT; walked++) {
          const next = nextFire(parsed.schedule, new Date(cursor), parsed.timeZone);
          if (!next || next.getTime() > nowMs) break;
          due = next;
          cursor = next.getTime();
        }
        if (!due) continue;
        const at = due;
        fires.push(tracked(fire(trigger, key, at, new AbortController().signal)).catch((error: unknown) => host.onError(error, trigger, at)));
      }
      await Promise.all(fires);
      return fires.length;
    },
    async idle() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
  };
}
