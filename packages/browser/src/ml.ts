/**
 * `@seanhogg/builderforce-webcontainers/ml` — the in-browser model cache, memory
 * residency and prefetch. Kept off the package root so dev-runtime consumers never
 * load it. Inference engines, the KV prefix cache, the adaptive CPU/GPU controller
 * and the online learner live in `@seanhogg/builderforce-brain-embedded`
 * (`pageEngines/`, `execution/`).
 */
export { createModelCache, createMemoryModelCache } from './inference/modelCache.js';
export type { ModelCache, ModelCacheEntry, ModelCacheOptions, ModelCacheValueFormat } from './inference/modelCache.js';
export { createMemoryManager } from './residency/manager.js';
export type { AdmitResult, MemoryManager, MemoryManagerOptions } from './residency/manager.js';
export { arcStrategy, costAwareStrategy, lfuStrategy, lruStrategy, retentionValue, strategyByName } from './residency/eviction.js';
export { bytesPerParam, estimateReloadCostMs, estimateReuseProbability, estimateWeightBytes } from './residency/estimates.js';
export type { ReloadCostInput, ReuseObservation } from './residency/estimates.js';
export { detectPressure, planWorkspace } from './residency/pressure.js';
export type { PressureInput, WorkspaceBounds, WorkspaceDecision } from './residency/pressure.js';
export { createMemorySink, createModelCacheSink } from './residency/storageSink.js';
export type { SpilledRecord, StorageSink, StorageSinkOptions } from './residency/storageSink.js';
export type {
  AdmitOptions,
  EvictionStrategy,
  LookupResult,
  MemoryManagerConfig,
  MemoryPressure,
  Quota,
  ResidencyEvent,
  ResidencyEventKind,
  ResidencyStats,
  ResidencyTier,
  ResidentEntry,
  TrackedEntry,
} from './residency/types.js';
export { createPrefetcher } from './prefetch/prefetcher.js';
export {
  mergePredictions,
  predictFromContext,
  predictFromGraph,
  predictFromHistory,
  PREFETCH_STRATEGIES,
} from './prefetch/predictor.js';
export {
  createDoubleBuffer,
  createPrefillStream,
  probeSupport,
  pumpDoubleBuffer,
} from './prefetch/streaming.js';
export type {
  DoubleBuffer,
  PrefillStream,
  PrefillStreamBackend,
  PrefillStreamOptions,
  PrefillStreamResult,
  PrefillToken,
  StreamChunk,
} from './prefetch/streaming.js';
export type {
  PrefetchConfig,
  PrefetchContext,
  PrefetchEvent,
  PrefetchGraph,
  PrefetchEdge,
  Prefetcher,
  PrefetchOutcome,
  PrefetchPrediction,
  PrefetchReason,
  PrefetchRequestResult,
  PrefetchSkipReason,
  PrefetchStats,
  PrefetchStrategy,
  PrefetchTarget,
  PrefetchTuningConfig,
  ShouldThrottle,
} from './prefetch/types.js';
