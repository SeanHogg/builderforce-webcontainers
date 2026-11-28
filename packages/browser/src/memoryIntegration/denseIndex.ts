/**
 * Choosing the dense index for a knowledge collection.
 *
 * `'auto'` (the default) starts as the exact scan, which is simplest and exact at
 * small sizes, and switches to HNSW once the collection grows past `threshold`
 * chunks. The switch replays the live vectors into a fresh HNSW graph exactly
 * once and is invisible to callers; the index never switches back (hysteresis, so
 * a collection hovering at the threshold does not rebuild repeatedly).
 */

import { deserializeExactIndex, exactIndex, type ExactVectorIndex } from './exactIndex.js';
import { deserializeHnswIndex, hnswIndex, type HnswOptions } from './hnswIndex.js';
import type { SerializedVectorIndex, VectorIndex } from './vectorIndex.js';

export const AUTO_INDEX_THRESHOLD = 20_000;

export type DenseIndexChoice = 'auto' | 'exact' | 'hnsw' | VectorIndex;

export interface DenseIndexOptions {
  /**
   * `'exact'` scan, `'hnsw'` graph, a custom `VectorIndex`, or `'auto'` (default):
   * exact until `indexThreshold` chunks, then one switch to HNSW. The index is
   * derived state, rebuilt on `load()` (never persisted), so a fingerprint change
   * cannot let stale vectors in.
   */
  index?: DenseIndexChoice | undefined;
  /** `'auto'` switch point in chunks. Default {@link AUTO_INDEX_THRESHOLD}. */
  indexThreshold?: number | undefined;
  hnsw?: HnswOptions | undefined;
}

export function createDenseIndex(dimensions: number, options: DenseIndexOptions = {}): VectorIndex {
  const choice = options.index ?? 'auto';
  if (typeof choice === 'object') return choice;
  if (choice === 'exact') return exactIndex(dimensions);
  if (choice === 'hnsw') return hnswIndex(dimensions, options.hnsw);
  return autoIndex(dimensions, options.indexThreshold ??AUTO_INDEX_THRESHOLD, options.hnsw);
}

export function autoIndex(dimensions: number, threshold: number, hnsw?: HnswOptions): VectorIndex {
  let current: VectorIndex = exactIndex(dimensions);
  return {
    get kind() {
      return current.kind;
    },
    dimensions,
    get size() {
      return current.size;
    },
    add(id, vector) {
      current.add(id, vector);
      if (current.kind === 'exact' && current.size > threshold) {
        const next = hnswIndex(dimensions, hnsw);
        for (const [key, v] of (current as ExactVectorIndex).entries()) next.add(key, v);
        current = next;
      }
    },
    remove: (id) => current.remove(id),
    search: (query, k, filter) => current.search(query, k, filter),
    serialize: () => current.serialize(),
  };
}

/** Restore any serialized index (exact or HNSW). */
export function deserializeVectorIndex(data: SerializedVectorIndex, hnsw?: HnswOptions): VectorIndex {
  if (data.kind === 'exact') return deserializeExactIndex(data);
  if (data.kind === 'hnsw') return deserializeHnswIndex(data, hnsw);
  throw new Error(`Unknown vector index kind: ${(data as { kind?: string }).kind}`);
}
