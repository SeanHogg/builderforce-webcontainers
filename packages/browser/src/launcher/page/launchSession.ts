/**
 * A launch-session marker: has THIS tab already started THIS launch? A reload restarts the launch (the runtime lives in
 * the tab), and the page says so. It is the tab's own record of what it did, not a remembered preference: it is kept in
 * `sessionStorage` (gone with the tab), as a hash of the launch token (the token itself is never stored).
 */
export const LAUNCH_MARKER_KEY = 'bfwc.launcher.launch';

type MarkerStorage = Pick<Storage, 'getItem' | 'setItem'>;

function hashOf(token: string): string {
  let hash = 5381;
  for (let i = 0; i < token.length; i++) hash = ((hash * 33) ^ token.charCodeAt(i)) >>> 0;
  return hash.toString(16);
}

/** Record that this tab started the launch `token`; true when it had already (the page was reloaded). */
export function markLaunchStarted(token: string, storage: () => MarkerStorage | undefined): boolean {
  const marker = hashOf(token);
  try {
    const target = storage();
    if (!target) return false;
    const reloaded = target.getItem(LAUNCH_MARKER_KEY) === marker;
    target.setItem(LAUNCH_MARKER_KEY, marker);
    return reloaded;
  } catch {
    // Storage blocked (private window, site data off): the note is a courtesy, so a launch it cannot recognise is treated as a first one.
    return false;
  }
}
