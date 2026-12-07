/**
 * The project's changes, for `/__bf/changes`: ONE recursive `fs.watch` of the
 * project (with the tree's exclusions), debounced, each burst read back through
 * `readProjectChange` (the same caps and containment as `/__bf/files`) and handed
 * to every subscriber. The watch starts with the first subscriber and stops with
 * the last.
 */
import { watch, type FSWatcher } from 'node:fs';
import type { ProjectChange } from '../protocol.js';
import { isExcludedPath, readProjectChange, toProjectPath, type ProjectLimits } from './projectFiles.js';
import { withoutDefaultDist } from './packageDist.js';
import type { ProjectIgnore } from './projectIgnore.js';

export interface ProjectWatchListener {
  changes(changes: ProjectChange[]): void;
  /** The watch failed (or reading a change did): reported, never swallowed. */
  error(message: string): void;
}

export interface ProjectWatch {
  subscribe(listener: ProjectWatchListener): () => void;
  close(): void;
}

export interface ProjectWatchOptions {
  debounceMs?: number;
  limits?: ProjectLimits;
  /** Directory names never watched (default: the built-in exclusions). */
  excluded?: ReadonlySet<string>;
  /** The project's `.gitignore` rules: an ignored path is never reported, and a changed `.gitignore` refreshes its directory's rules. */
  ignore?: ProjectIgnore;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Watch `root` (the project's real path). */
export function createProjectWatch(root: string, options: ProjectWatchOptions = {}): ProjectWatch {
  const debounceMs = options.debounceMs ?? 120;
  const listeners = new Set<ProjectWatchListener>();
  const pending = new Set<string>();
  let watcher: FSWatcher | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const broadcastError = (message: string) => {
    for (const listener of [...listeners]) listener.error(message);
  };

  /** `.gitignore` rule refreshes started by changes, settled before the burst is read back. */
  const refreshes: Promise<void>[] = [];

  async function flush(): Promise<void> {
    timer = undefined;
    const paths = [...pending];
    pending.clear();
    const changes: ProjectChange[] = [];
    await Promise.all(refreshes.splice(0));
    for (const path of paths) {
      try {
        await options.ignore?.ensureLoaded(path); // the rules of a directory no walk has listed yet
        const change = await readProjectChange(root, path, options.limits, options.excluded, options.ignore);
        if (change) changes.push(change);
      } catch (error) {
        broadcastError(`Reading ${path} failed: ${errorMessage(error)}`);
      }
    }
    if (changes.length === 0 || closed) return;
    for (const listener of [...listeners]) listener.changes(changes);
  }

  function start(): void {
    try {
      watcher = watch(root, { recursive: true, persistent: false }, (_event, filename) => {
        if (!filename) return;
        const path = toProjectPath(String(filename));
        // Only the hard exclusions filter here. The `.gitignore` rules are applied at flush, after the
        // burst's own `.gitignore` edits are read, so events of one burst are judged by the NEW rules.
        // A rule change reaches events from then on; files the page already holds stay until it
        // relaunches (the change protocol has no "resync" message, and none is invented here).
        // A default-excluded `dist` passes: whether it is a package's own is decided at flush (packageDist.ts), where a read is allowed.
        if (!path || isExcludedPath(path, withoutDefaultDist(options.excluded))) return;
        if (options.ignore && (path === '.gitignore' || path.endsWith('/.gitignore'))) {
          const dir = path.slice(0, Math.max(0, path.length - '/.gitignore'.length));
          refreshes.push(options.ignore.refresh(dir).catch((error: unknown) => broadcastError(`Reading ${path} failed: ${errorMessage(error)}`)));
        }
        pending.add(path);
        if (timer === undefined) timer = setTimeout(() => void flush(), debounceMs);
      });
      watcher.on('error', (error) => broadcastError(`Watching the project failed: ${errorMessage(error)}`));
    } catch (error) {
      watcher = undefined;
      broadcastError(`Watching the project failed: ${errorMessage(error)}`);
    }
  }

  function stop(): void {
    watcher?.close();
    watcher = undefined;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending.clear();
  }

  return {
    subscribe(listener) {
      if (closed) {
        listener.error('The launcher has stopped.');
        return () => undefined;
      }
      listeners.add(listener);
      if (!watcher) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
    close() {
      closed = true;
      listeners.clear();
      stop();
    },
  };
}
