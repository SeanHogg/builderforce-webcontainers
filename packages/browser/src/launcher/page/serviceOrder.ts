/**
 * The services list's order, and which finished tasks it can hide — pure, so each rule is tested without a browser.
 *
 * Order (ONE function, for the planned list and the runtime's snapshots alike): the one-shot tasks first (installs,
 * migrations), then the databases, then the long-running services; inside each group, the manifest's order.
 */
export interface Orderable {
  id: string;
  type: string;
}

const rankOf = (item: Orderable, oneShotIds: ReadonlySet<string>): number => (oneShotIds.has(item.id) ? 0 : item.type === 'database' ? 1 : 2);

/**
 * `items` ordered: tasks (`oneShotIds`), databases, the rest; ties by `manifestIds` (an id the manifest does not list
 * goes last), then as given. Never mutates `items`.
 */
export function orderServices<T extends Orderable>(items: readonly T[], oneShotIds: ReadonlySet<string>, manifestIds: readonly string[] = []): T[] {
  const position = (item: T) => {
    const index = manifestIds.indexOf(item.id);
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rankOf(a.item, oneShotIds) - rankOf(b.item, oneShotIds) || position(a.item) - position(b.item) || a.index - b.index)
    .map(({ item }) => item);
}

/** A one-shot task that completed: it stopped with exit code 0 (a failed one stays visible, so does one stopped by hand). */
export function isFinishedTask(service: { id: string; state: string; exitCode?: number }, oneShotIds: ReadonlySet<string>): boolean {
  return oneShotIds.has(service.id) && service.state === 'stopped' && service.exitCode === 0;
}
