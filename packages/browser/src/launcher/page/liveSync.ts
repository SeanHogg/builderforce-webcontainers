/**
 * Live sync: each change the launcher streams (`/__bf/changes`) is written into
 * the runtime's file system (rooted at the project), or removed from it, so dev
 * servers and watchers inside the runtime see edits made on disk. A change the
 * server could not send (over a cap) is reported, never dropped silently.
 */
import type { ProjectChange } from '../protocol.js';
import { decodeBase64 } from './bootApplication.js';
import type { LaunchClient } from './launchConfig.js';

/** The slice of the runtime's file system live sync writes to. */
export interface SyncedFileSystem {
  writeFile(path: string, contents: string | Uint8Array): void;
  /**
   * Remove a file, or a directory and everything under it (the runtime's
   * `VirtualFileSystem.rm`): a directory deleted on disk arrives as ONE `deleted`
   * change for its path, so its files must go with it.
   */
  rm(path: string): void;
  exists(path: string): boolean;
}

export interface LiveSyncHandlers {
  /** A change could not be applied: over a cap, or the path is not a plain project path. */
  skipped(path: string): void;
  /** The stream stopped, or the server reported a watch failure. */
  error(message: string): void;
  /** The server cannot be reached any more (the stream does not reconnect). */
  lost?(): void;
  /** Every change the stream delivers, as it arrives (before it is held or applied): the one tap other watchers share (`manifestWatch.ts`). It must not throw: its owner reports its own failures. */
  observed?(change: ProjectChange): void;
}

/** A project-relative path as a runtime path (`src/a.ts` → `/src/a.ts`); null for anything that is not a plain relative path. */
export function runtimePathOf(path: string): string | null {
  if (!path || path.startsWith('/') || path.includes('\\')) return null;
  const segments = path.split('/');
  return segments.some((segment) => segment === '' || segment === '.' || segment === '..') ? null : `/${path}`;
}

/** Apply one change. Returns whether it changed the file system. */
export function applyChange(fs: SyncedFileSystem, change: ProjectChange, handlers: Pick<LiveSyncHandlers, 'skipped'>): boolean {
  const path = runtimePathOf(change.path);
  if (!path || change.skipped) {
    handlers.skipped(change.path);
    return false;
  }
  if (change.deleted) {
    if (!fs.exists(path)) return false;
    fs.rm(path);
    return true;
  }
  if (typeof change.content === 'string') fs.writeFile(path, change.content);
  else if (typeof change.base64 === 'string') fs.writeFile(path, decodeBase64(change.base64));
  else return false;
  return true;
}

/** How long the project read waits for the change stream to open before it goes on (and reports that it did). */
export const CONNECT_TIMEOUT_MS = 10_000;

/** The change stream, followed from before the project is read; its changes go into a file system once one is attached. */
export interface LiveSync {
  /** Settles once the server is watching, or the stream failed or {@link CONNECT_TIMEOUT_MS} passed (`error` reports both): a read begun after it misses no change. */
  readonly connected: Promise<void>;
  /** Write every change into `fs`: first the last one held per path since the stream opened, then each as it comes. */
  attach(fs: SyncedFileSystem): void;
  stop(): void;
}

/**
 * Follow the change stream before reading the project: the read takes minutes for a large project, and a file edited
 * during it (after the read passed it) would otherwise never reach the runtime. Each held change carries the file as the
 * server read it after the edit, so applying it over the snapshot leaves the newer contents.
 */
export function followLiveSync(client: LaunchClient, handlers: LiveSyncHandlers): LiveSync {
  const abort = new AbortController();
  // Each change carries the whole state of its path, so only the LAST one per path is kept (bounded by the project's
  // paths, not by the edits made during the read). The key is deleted before it is set so a path moves to the end of
  // the Map's order: the held changes then apply in order of each path's final change, which keeps a parent directory's
  // delete and a later write under it (or the reverse) in the order they happened.
  const held = new Map<string, ProjectChange>();
  let target: SyncedFileSystem | undefined;
  let release!: () => void;
  const connected = new Promise<void>((resolve) => (release = resolve));
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    timer = undefined;
    handlers.error(`The change stream did not open within ${CONNECT_TIMEOUT_MS / 1000}s; edits made while the project is read may be missing.`);
    release();
  }, CONNECT_TIMEOUT_MS);
  const markConnected = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    release();
  };
  const apply = (fs: SyncedFileSystem, next: ProjectChange) => {
    try {
      applyChange(fs, next, handlers);
    } catch (error) {
      // One file that cannot be written must not end the stream: reported, and the next change still applies.
      handlers.error(`${next.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const change = (next: ProjectChange) => {
    handlers.observed?.(next);
    if (target) return apply(target, next);
    held.delete(next.path);
    held.set(next.path, next);
  };
  // A stream that fails or ends releases the read too (its `error` has reported why): the launch goes on without live sync.
  // `.then(ok, failed)` leaves no rejection unhandled: a rejected stream is reported, and the read is released.
  void client.followChanges({ change, error: handlers.error, connected: markConnected, ...(handlers.lost ? { lost: handlers.lost } : {}) }, abort.signal).then(markConnected, (error: unknown) => {
    handlers.error(error instanceof Error ? error.message : String(error));
    markConnected();
  });
  return {
    connected,
    attach(fs) {
      target = fs;
      const pending = [...held.values()];
      held.clear();
      for (const next of pending) apply(fs, next);
    },
    stop() {
      abort.abort();
      markConnected();
    },
  };
}
