/**
 * Which launch is THIS tab running? The launch token arrives once, in the URL fragment, and leaves the address bar (and
 * the history entry) as soon as it is read. A reload would then have nothing to start from, so the tab keeps the token
 * in its own `sessionStorage`: same origin as the launcher, gone when the tab closes, never sent anywhere. That lets a
 * reload restart the launch (the runtime lives in the tab) with a "page reloaded" note. It is the tab's own record of
 * what it is running, not a remembered preference.
 */
import { LAUNCH_TOKEN_PARAM } from '../protocol.js';
import { isLaunchToken, readLaunchToken } from './launchConfig.js';

export const LAUNCH_TOKEN_KEY = 'bfwc.launcher.token';

export type SessionStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface ResumedLaunch {
  token: string;
  /** This tab already ran this launch: the page was reloaded, so the launch restarts. */
  reloaded: boolean;
}

/**
 * The launch this tab runs: the token in `hash` (stored for the next reload), else, when the hash names no token at
 * all, the one stored by an earlier load of this tab, else null. A malformed token in the hash is null, never a
 * fallback. Blocked or throwing storage behaves as a first launch with no fallback.
 */
export function resumeLaunch(hash: string, storage: () => SessionStorageLike | undefined): ResumedLaunch | null {
  const fromHash = readLaunchToken(hash);
  const named = new URLSearchParams(hash.replace(/^#/, '')).has(LAUNCH_TOKEN_PARAM);
  if (!fromHash && named) return null;
  let target: SessionStorageLike | undefined;
  let stored: string | null = null;
  try {
    target = storage();
    stored = target?.getItem(LAUNCH_TOKEN_KEY) ?? null;
  } catch {
    // Storage blocked (private window, site data off): a launch it cannot recognise is a first one, with nothing to fall back on.
    return fromHash ? { token: fromHash, reloaded: false } : null;
  }
  const reloaded = stored === fromHash;
  if (fromHash) {
    try {
      target?.setItem(LAUNCH_TOKEN_KEY, fromHash);
    } catch {
      // Not stored, but what was read still says whether this is the same launch.
    }
    return { token: fromHash, reloaded };
  }
  return isLaunchToken(stored) ? { token: stored, reloaded: true } : null;
}

/** This tab's launch is over (the launcher refused its token): forget it, so a reload does not retry it. */
export function forgetLaunch(storage: () => SessionStorageLike | undefined): void {
  try {
    storage()?.removeItem(LAUNCH_TOKEN_KEY);
  } catch {
    // Storage blocked: nothing was remembered.
  }
}
