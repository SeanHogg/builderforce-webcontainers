/**
 * The {@link ScheduleHost} of a page (a browser tab, the VS Code launcher page): the application's ONE schedule lock is
 * a Web Lock (`claimRuntimeLease`, fenced in IndexedDB: of every tab that opens the application, one fires), and each
 * trigger's last fire is kept in `localStorage`. A cloud host supplies its own (`ScheduleHost`) instead.
 */
import { claimRuntimeLease, type ClaimedRuntimeLease, type LockManagerLike } from '../shared/runtimeLease.js';
import type { ScheduledTrigger } from './jobScheduler.js';
import type { ScheduleCursors, ScheduleHost, ScheduleSkipReason } from './manifestScheduler.js';

/** The lock's key prefix (the name the web Studio's job scheduler has always held, so tabs of either release exclude each other). */
export const SCHEDULE_LOCK_PREFIX = 'manifest-jobs:';

/** `Storage` (or a test double) as cursors: a value that is not a number reads as absent; a refused write is `false`. */
export function storageCursors(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined): ScheduleCursors {
  return {
    read(key) {
      try {
        const value = storage?.getItem(key);
        const ms = value === null || value === undefined ? NaN : Number(JSON.parse(value));
        return Number.isFinite(ms) ? ms : undefined;
      } catch {
        return undefined;
      }
    },
    write(key, ms) {
      if (!storage) return false;
      try {
        storage.setItem(key, JSON.stringify(ms));
        return true;
      } catch {
        return false;
      }
    },
  };
}

export interface BrowserScheduleHostOptions {
  /** The application's schedule identity (the project and environment). One lock per scope. */
  scope: string;
  onError(error: unknown, trigger: ScheduledTrigger, at: Date): void;
  onSkip?(trigger: ScheduledTrigger, at: Date, reason: ScheduleSkipReason): void;
  /** Default `navigator.locks`. */
  locks?: LockManagerLike;
  /** Default `localStorage`. */
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}

export interface BrowserScheduleHost extends ScheduleHost {
  lease: ClaimedRuntimeLease;
  /** Give up the lock (or the place in line for it). */
  release(): Promise<void>;
}

/** Claim the application's schedule lock (or join the line for it) and keep cursors in `localStorage`. Rejects without Web Locks. */
export async function browserScheduleHost(options: BrowserScheduleHostOptions): Promise<BrowserScheduleHost> {
  const locks = options.locks ?? (globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks;
  const lease = await claimRuntimeLease(locks, SCHEDULE_LOCK_PREFIX + options.scope);
  const storage = options.storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
  return {
    lease,
    cursors: storageCursors(storage),
    onError: options.onError,
    ...(options.onSkip ? { onSkip: options.onSkip } : {}),
    release: () => lease.release(),
  };
}
