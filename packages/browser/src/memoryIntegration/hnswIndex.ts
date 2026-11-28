/**
 * Pure-TypeScript HNSW (Hierarchical Navigable Small World) behind the
 * `VectorIndex` port. Same approach and defaults as builderforce-memory's
 * `retrieval/hnsw.ts` (M 16, efConstruction 200, efSearch 50, cosine), but this
 * package must not depend on it, so it is a separate implementation.
 *
 * - Metric: dot product of unit vectors (= cosine); "nearer" is a larger score.
 * - Determinism: node levels come from a seeded mulberry32 RNG, every ordering
 *   breaks score ties by node index, so a build depends only on the seed and the
 *   insertion order.
 * - Delete: tombstone. A tombstoned node still routes searches (it keeps the
 *   graph connected) but is never returned. When tombstones exceed `compactRatio`
 *   of all nodes the graph is rebuilt from the live nodes (`compact()`).
 * - Filter: applied while collecting results, so a selective filter still yields
 *   up to `k` hits. The search keeps exploring until `ef` accepted results exist,
 *   so an extremely selective filter degrades towards a full traversal.
 */

import { BinaryHeap } from './binaryHeap.js';
import { compareHits, toUnit } from './text.js';
import {
  assertVector,
  dot,
  type SerializedHnswIndex,
  type VectorFilter,
  type VectorHit,
  type VectorIndex,
} from './vectorIndex.js';

export interface HnswOptions {
  /** Max neighbours per node on layers above 0 (layer 0 keeps 2M). Default 16. */
  M?: number;
  /** Candidate-list size while building. Default 200. */
  efConstruction?: number;
  /** Minimum candidate-list size while searching (raised to `k` when larger). Default 50. */
  efSearch?: number;
  /** RNG seed for node levels. Default 1. */
  seed?: number;
  /** Rebuild once tombstones exceed this fraction of nodes. Default 0.3; above 1 disables. */
  compactRatio?: number;
}

export const HNSW_DEFAULTS = { M: 16, efConstruction: 200, efSearch: 50, seed: 1, compactRatio: 0.3 } as const;

const MAX_LEVEL = 16;

export interface HnswVectorIndex extends VectorIndex {
  readonly kind: 'hnsw';
  /** Tombstoned nodes still occupying the graph. */
  readonly tombstones: number;
  /** Rebuild the graph from live nodes, dropping tombstones. */
  compact(): void;
}

interface Cand {
  node: number;
  score: number;
}
const better = (a: Cand, b: Cand) => a.score > b.score || (a.score === b.score && a.node < b.node);
const worse = (a: Cand, b: Cand) => better(b, a);
const byBest = (a: Cand, b: Cand) => (better(a, b) ? -1 : 1);

export function hnswIndex(dimensions: number, options: HnswOptions = {}, restore?: SerializedHnswIndex): HnswVectorIndex {
  const M = restore?.M ?? options.M ?? HNSW_DEFAULTS.M;
  const efConstruction = restore?.efConstruction ?? options.efConstruction ?? HNSW_DEFAULTS.efConstruction;
  const efSearch = options.efSearch ?? restore?.efSearch ?? HNSW_DEFAULTS.efSearch;
  const seed = restore?.seed ?? options.seed ?? HNSW_DEFAULTS.seed;
  const compactRatio = options.compactRatio ?? HNSW_DEFAULTS.compactRatio;
  const levelScale = 1 / Math.log(Math.max(M, 2));

  let ids: string[] = [];
  let vecs: Float32Array[] = [];
  let links: number[][][] = [];
  let deleted = new Set<number>();
  let byId = new Map<string, number>();
  let entry = -1;
  let maxLayer = 0;
  let rngState = (restore?.rngState ?? seed) >>> 0;

  if (restore) {
    if (restore.dimensions !== dimensions || restore.vectors.length !== restore.ids.length * dimensions) {
      throw new Error('Serialized HNSW index does not match the requested dimensions');
    }
    ids = restore.ids.slice();
    vecs = ids.map((_, i) => restore.vectors.slice(i * dimensions, (i + 1) * dimensions));
    links = restore.neighbours.map((layers) => layers.map((l) => l.slice()));
    deleted = new Set(restore.deleted);
    ids.forEach((id, i) => {
      if (!deleted.has(i)) byId.set(id, i);
    });
    entry = restore.entry;
    maxLayer = restore.maxLayer;
  }

  const nextRandom = (): number => {
    rngState = (rngState + 0x6d2b79f5) >>> 0;
    let t = rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randomLevel = () => Math.min(MAX_LEVEL, Math.floor(-Math.log(1 - nextRandom()) * levelScale));
  const capOf = (layer: number) => (layer === 0 ? 2 * M : M);

  function searchLayer(q: Float32Array, eps: number[], ef: number, layer: number, accept?: (node: number) => boolean): Cand[] {
    const visited = new Set<number>(eps);
    const frontier = new BinaryHeap<Cand>(better);
    const results = new BinaryHeap<Cand>(worse);
    for (const node of eps) {
      const c = { node, score: dot(vecs[node]!, q) };
      frontier.push(c);
      if (!accept || accept(node)) results.push(c);
    }
    while (frontier.size > 0) {
      const c = frontier.pop()!;
      const worst = results.peek();
      if (worst && results.size >= ef && better(worst, c)) break;
      for (const n of links[c.node]![layer] ?? []) {
        if (visited.has(n)) continue;
        visited.add(n);
        const s = { node: n, score: dot(vecs[n]!, q) };
        const bar = results.peek();
        if (results.size < ef || !bar || better(s, bar)) {
          frontier.push(s);
          if (!accept || accept(n)) {
            results.push(s);
            if (results.size > ef) results.pop();
          }
        }
      }
    }
    return results.toArray().sort(byBest);
  }

  function descend(q: Float32Array, toLayer: number): number {
    let ep = entry;
    for (let l = maxLayer; l > toLayer; l--) ep = searchLayer(q, [ep], 1, l)[0]!.node;
    return ep;
  }

  function prune(node: number, layer: number): void {
    const own = vecs[node]!;
    const scored = links[node]![layer]!.map((n) => ({ node: n, score: dot(vecs[n]!, own) })).sort(byBest);
    links[node]![layer] = scored.slice(0, capOf(layer)).map((c) => c.node);
  }

  function insert(id: string, vector: Float32Array): void {
    const node = ids.length;
    const level = randomLevel();
    ids.push(id);
    vecs.push(vector);
    links.push(Array.from({ length: level + 1 }, () => [] as number[]));
    byId.set(id, node);
    if (entry < 0) {
      entry = node;
      maxLayer = level;
      return;
    }
    let eps = [descend(vector, level)];
    for (let l = Math.min(level, maxLayer); l >= 0; l--) {
      const found = searchLayer(vector, eps, efConstruction, l);
      const chosen = found.slice(0, M);
      links[node]![l] = chosen.map((c) => c.node);
      for (const c of chosen) {
        const list = links[c.node]![l]!;
        list.push(node);
        if (list.length > capOf(l)) prune(c.node, l);
      }
      eps = found.map((c) => c.node);
    }
    if (level > maxLayer) {
      entry = node;
      maxLayer = level;
    }
  }

  function reset(): void {
    ids = [];
    vecs = [];
    links = [];
    deleted = new Set();
    byId = new Map();
    entry = -1;
    maxLayer = 0;
  }

  function compact(): void {
    if (deleted.size === 0) return;
    const live: Array<[string, Float32Array]> = [];
    ids.forEach((id, i) => {
      if (!deleted.has(i)) live.push([id, vecs[i]!]);
    });
    reset();
    for (const [id, v] of live) insert(id, v);
  }

  function removeId(id: string): boolean {
    const node = byId.get(id);
    if (node === undefined) return false;
    byId.delete(id);
    deleted.add(node);
    if (byId.size === 0) reset();
    else if (deleted.size > compactRatio * ids.length) compact();
    return true;
  }

  return {
    kind: 'hnsw',
    dimensions,
    get size() {
      return byId.size;
    },
    get tombstones() {
      return deleted.size;
    },
    add(id, vector) {
      assertVector(vector, dimensions);
      const unit = toUnit(vector);
      removeId(id);
      insert(id, unit);
    },
    remove: removeId,
    search(query, k, filter?: VectorFilter): VectorHit[] {
      if (k <= 0 || byId.size === 0) return [];
      assertVector(query, dimensions);
      const q = toUnit(query);
      const ep = descend(q, 0);
      const found = searchLayer(q, [ep], Math.max(efSearch, k), 0, (n) => !deleted.has(n) && (!filter || filter(ids[n]!)));
      const hits = found.map((c) => ({ id: ids[c.node]!, score: c.score }));
      hits.sort(compareHits);
      return hits.slice(0, k);
    },
    compact,
    serialize(): SerializedHnswIndex {
      const flat = new Float32Array(ids.length * dimensions);
      vecs.forEach((v, i) => flat.set(v, i * dimensions));
      return {
        kind: 'hnsw',
        version: 1,
        dimensions,
        M,
        efConstruction,
        efSearch,
        seed,
        rngState,
        ids: ids.slice(),
        vectors: flat,
        levels: links.map((layers) => layers.length - 1),
        neighbours: links.map((layers) => layers.map((l) => l.slice())),
        deleted: [...deleted],
        entry,
        maxLayer,
      };
    },
  };
}

export function deserializeHnswIndex(data: SerializedHnswIndex, options: HnswOptions = {}): HnswVectorIndex {
  return hnswIndex(data.dimensions, options, data);
}
