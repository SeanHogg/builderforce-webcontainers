/**
 * Phase 1 — Local CPU Inference Engine: model and capability types.
 *
 * The runtime abstraction lives in `types.ts`; this file holds the shared
 * shapes that cross the worker boundary and the capability probe results.
 */

import type { CompatibilityParts } from '../kvcache/types.js';

/** Quantization formats a backend may support. */
export type Quantization = 'q4' | 'q5' | 'q8';

/** A reference to a local model asset. */
export interface ModelRef {
  /** Unique model identifier, e.g. `builderforce/tiny-instruct-q4`. */
  id: string;
  /** Parameter count (billions), used for tier recommendations. */
  paramsB: number;
  quantization: Quantization;
  /** Number of weights in the model (informational). */
  numWeights?: number;
  /** Where the model bytes live. `url` is fetched once at provisioning time. */
  source?: { kind: 'url'; url: string; bytes?: number };
}

/** Runtime/backend kinds the abstraction can host. */
export type BackendKind = 'onnx' | 'wllama' | 'webllm' | 'mock';

/** Backend + capability metadata returned by `probeCapabilities()`. */
export interface BackendInfo {
  kind: BackendKind;
  available: boolean;
  /** Human-readable reason when unavailable (e.g. "WebGPU not present"). */
  reason?: string;
  /** WASM SIMD usable by this backend (best-effort probe). */
  wasmSimd: boolean;
  /** WebGPU usable by this backend. */
  webgpu: boolean;
}

/** Everything the runtime could detect about the environment. */
export interface RuntimeCapabilities {
  wasm: boolean;
  wasmSimd: boolean;
  webgpu: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  backends: BackendInfo[];
}

/** A generated token, streamed back to the caller. */
export interface InferenceToken {
  token: string;
  /** Cumulative tokens generated so far in this request. */
  index: number;
}

/** Final stats for one `generate()` call. */
export interface GenerationStats {
  /** Prompt length in tokens: the backend's tokenizer count, or the ~4 chars/token estimate (see `promptTokensEstimated`). */
  promptTokens: number;
  /** True when `promptTokens` is the heuristic estimate because the backend reports no count. */
  promptTokensEstimated: boolean;
  generatedTokens: number;
  /** Wall-clock ms from generate() call to first token. */
  ttftMs: number;
  /** Wall-clock ms from first token to stream end. */
  decodeMs: number;
  tokensPerSecond: number;
  /**
   * Prompt tokens whose KV state was restored from the prefix cache instead of
   * being prefilled. Present only when the backend ran behind `withPrefixCache`
   * and exposed a `kv` port; 0 means a cache miss.
   */
  prefixTokensReused?: number;
}

/** One message in a chat-style prompt. */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Options accepted by `generate()`. */
export interface GenerateOptions {
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

/** Public API of a loaded, ready-to-generate model instance. */
export interface InferenceModel {
  readonly ref: ModelRef;
  generate(messages: ChatMessage[], options?: GenerateOptions): AsyncIterable<InferenceToken>;
  /** Release backend resources; the instance is unusable after. */
  dispose(): Promise<void>;
}

/**
 * A backend plugin: it can report availability, load a model from cached
 * bytes, and generate tokens. The worker loop in `inference/worker.ts`
 * drives a single backend at a time; the host-side `InferenceClient`
 * (`inference/client.ts`) is what callers use.
 */
export interface InferenceBackend {
  readonly kind: BackendKind;
  probe(): Promise<BackendInfo>;
  load(model: ModelRef, weights: ArrayBuffer, context: BackendContext): Promise<void>;
  generate(messages: ChatMessage[], options?: GenerateOptions): AsyncIterable<InferenceToken>;
  /** Exact prompt token count from the loaded model's tokenizer, when the backend has one. */
  countPromptTokens?(messages: ChatMessage[]): number;
  /**
   * OPTIONAL KV-state capability. A backend that can snapshot and restore the
   * KV state of a prompt prefix exposes it here (it may be a getter that is
   * `undefined` until a model is loaded, or when the loaded model lacks it).
   * `withPrefixCache` (`kvcache/backendCache.ts`) uses it; backends without it
   * work unchanged.
   */
  readonly kv?: KvStatePort;
  /**
   * OPTIONAL: one-shot stats a decorator attaches to the generation that just
   * finished (read once by the worker when it builds the done reply).
   */
  takeGenerationExtras?(): { prefixTokensReused?: number };
  dispose(): Promise<void>;
}

/** An opaque, byte-sized snapshot of the KV state covering an exact token prefix. */
export interface KvState {
  /** The exact token ids the state covers (the prompt prefix it was computed from). */
  tokens: readonly number[];
  /** Backend-private payload. Only the backend that produced it can restore it. */
  data: unknown;
  /** Resident size of `data`, charged against the prefix store's byte bound. */
  bytes: number;
}

/**
 * KV snapshot/restore port a backend may expose (`InferenceBackend.kv`).
 *
 * Contract: after `restore(state)` the NEXT `generate()` whose prompt tokens
 * start with `state.tokens` must prefill only the remaining tokens, and must
 * always re-evaluate at least the final prompt token (so a fully matching
 * prompt still yields logits). A failed `restore` must leave the backend clean
 * (as if never restored).
 */
export interface KvStatePort {
  /** The five parts that must ALL match before a state may be restored. */
  compatibility(): CompatibilityParts;
  /** Token ids of the rendered prompt, using the loaded model's tokenizer. */
  tokenize(messages: ChatMessage[]): number[] | Promise<number[]>;
  /**
   * State covering the first `upTo` tokens of the most recently tokenized /
   * generated prompt. Called after a generation completes.
   */
  snapshot(upTo: number): Promise<KvState>;
  restore(state: KvState): Promise<void>;
}

/** What a backend needs from its host environment. */
export interface BackendContext {
  /** Log lines go to the host as worker log messages (debugging only). */
  log(message: string): void;
  /** True when the host supports the SharedArrayBuffer fast path. */
  sharedArrayBuffer: boolean;
  wasmSimd: boolean;
  webgpu: boolean;
}
