/**
 * Remembers the last tree selection (the walk, the probes and the choice of files: the slow part of a files request,
 * minutes on a large repository) so a page reload does not pay it again. Generic over what a selection is.
 *
 * - Keyed by what the selection depends on (`first` and `only`); one cache belongs to one project, limits and ignore rules.
 * - Two requests for the same key share ONE run, and a request that goes away never cancels it (a run is not tied to a request).
 * - {@link SelectionCache.invalidate} (any change the project watch reports) drops every entry, finished or still running;
 *   a run that was running is still answered to those already waiting on it, but is never stored.
 * - Only the candidate list and probes are cached: the read re-reads every file through `readContained`.
 */

/** A listener for what a run reports while it works (scan lines). */
type Listener<L> = (line: L) => void;

export interface SelectionRun<T, L> {
  /** What the run produced. */
  readonly promise: Promise<T>;
  /** True when this is a finished selection from an earlier request (nothing is walked). */
  readonly cached: boolean;
  /** Hear what the run reports from now on; returns the way to stop. */
  subscribe(listener: Listener<L>): () => void;
}

export interface SelectionCache<T, L> {
  /** The run for `key`: the stored or running one, else a new one from `start` (given the function that reports to subscribers). */
  run(key: string, start: (report: Listener<L>) => Promise<T>): SelectionRun<T, L>;
  /** Forget everything: the project changed. */
  invalidate(): void;
}

interface Entry<T, L> {
  promise: Promise<T>;
  listeners: Set<Listener<L>>;
  done: boolean;
}

export function createSelectionCache<T, L>(): SelectionCache<T, L> {
  const entries = new Map<string, Entry<T, L>>();
  const viewOf = (entry: Entry<T, L>, cached: boolean): SelectionRun<T, L> => ({
    promise: entry.promise,
    cached,
    subscribe(listener) {
      entry.listeners.add(listener);
      return () => void entry.listeners.delete(listener);
    },
  });
  return {
    run(key, start) {
      const hit = entries.get(key);
      if (hit) return viewOf(hit, hit.done);
      const listeners = new Set<Listener<L>>();
      const entry: Entry<T, L> = { promise: undefined as unknown as Promise<T>, listeners, done: false };
      entry.promise = start((line) => {
        for (const listener of [...listeners]) listener(line);
      });
      entries.set(key, entry);
      // Still the stored entry when it settles (no invalidation in between): keep a result, forget a failure so the next request walks again.
      entry.promise.then(
        () => void (entry.done = true),
        () => void (entries.get(key) === entry && entries.delete(key)),
      );
      return viewOf(entry, false);
    },
    invalidate() {
      entries.clear();
    },
  };
}
