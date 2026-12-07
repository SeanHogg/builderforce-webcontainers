/**
 * Asks the browser to keep this origin's storage. IndexedDB is "best-effort" by
 * default: under disk pressure the browser may evict it, and with it every
 * durable database, object store and saved workspace state. `persist()` moves
 * the origin to "persistent" storage, which is evicted only by the user.
 *
 * Browsers decide on their own: Chromium grants it from site engagement (an
 * installed or bookmarked app), Firefox may prompt, Safari grants it to apps on
 * the Home Screen. A refusal is not an error: state is still saved, only less
 * protected from eviction. Never throws.
 */
export type StoragePersistence = 'persisted' | 'best-effort' | 'unavailable';

export type StorageManagerLike = Pick<StorageManager, 'persist' | 'persisted'>;

export async function requestPersistentStorage(storage: StorageManagerLike | undefined = globalThis.navigator?.storage): Promise<StoragePersistence> {
  if (!storage?.persist) return 'unavailable';
  try {
    if (await storage.persisted?.()) return 'persisted';
    return (await storage.persist()) ? 'persisted' : 'best-effort';
  } catch {
    return 'unavailable';
  }
}
