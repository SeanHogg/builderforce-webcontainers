/**
 * Phase 1 — Local CPU Inference Engine: deterministic mock backend.
 *
 * Fixture-backed stand-in for a real 1B Q4 model. It generates a fixed token
 * stream from a small embedded "vocabulary", sleeps `msPerToken` between
 * tokens to simulate decode, and is used to validate the worker comms,
 * caching, and offline paths without downloading a real model — this
 * environment has no headless browser and no model host. The mock is a
 * first-class backend in the abstraction so the runtime is testable end to
 * end; real backends plug into the same interface.
 */

import type {
  BackendContext,
  BackendInfo,
  ChatMessage,
  GenerateOptions,
  InferenceBackend,
  InferenceToken,
  KvStatePort,
  ModelRef,
} from '../types.js';
import { exactPrefixLength } from '../../kvcache/compatibility.js';
import { weightsFingerprint } from '../weightsFingerprint.js';
import { renderChatPrompt } from './onnx.js';

/** Tiny deterministic vocabulary the mock decodes from. */
export const MOCK_VOCAB = [
  'the', 'quick', 'brown', 'fox', 'jumps', 'over', 'lazy', 'dog', 'and', 'runs',
  'through', 'forest', 'while', 'birds', 'sing', 'softly', 'in', 'morning', 'light', '.',
];

export interface MockBackendOptions {
  /** Simulated decode latency per token (ms). Default 50 → 20 tok/s. */
  msPerToken?: number;
  /** Deterministic seed offset so repeated runs give the same stream. */
  seed?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Simulated prefill latency per prompt token not covered by a restored KV state. Default 0. */
  prefillMsPerToken?: number;
  /** Bytes one token of KV state occupies in a snapshot. Default 16. */
  kvBytesPerToken?: number;
}

/** The mock plus counters the tests read to prove how much prefill really ran. */
export interface MockBackend extends InferenceBackend {
  /** Prompt tokens prefilled so far (those restored from a KV state are not counted). */
  readonly prefilledTokens: number;
  readonly kv: KvStatePort;
}

export function createMockBackend(options: MockBackendOptions = {}): MockBackend {
  const msPerToken = options.msPerToken ?? 50;
  const prefillMsPerToken = options.prefillMsPerToken ?? 0;
  const kvBytesPerToken = options.kvBytesPerToken ?? 16;
  const seed = options.seed ?? 0;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let loaded: ModelRef | undefined;
  let weightsHash = '';
  let prefilled = 0;
  /** Tokens of the most recent prompt (what `snapshot` slices). */
  let lastPrompt: readonly number[] = [];
  /** Set by `restore`, consumed by the next generate (a restore applies once). */
  let restored: readonly number[] = [];

  /** One token per code point of the rendered prompt: exact-prefix consistent. */
  const tokenize = (messages: ChatMessage[]): number[] =>
    Array.from(renderChatPrompt(messages), (ch) => ch.codePointAt(0) ?? 0);

  const kv: KvStatePort = {
    compatibility: () => {
      if (!loaded) throw new Error('mock: compatibility read before load');
      return {
        modelId: loaded.id,
        weightsHash,
        tokenizerId: 'mock-codepoint',
        positionalConfig: 'none',
        attentionConfig: 'none',
      };
    },
    tokenize: (messages) => {
      lastPrompt = tokenize(messages);
      return lastPrompt;
    },
    async snapshot(upTo) {
      const tokens = lastPrompt.slice(0, upTo);
      return { tokens, data: tokens, bytes: tokens.length * kvBytesPerToken };
    },
    async restore(state) {
      restored = state.tokens;
    },
  };

  return {
    kind: 'mock',
    kv,
    get prefilledTokens() {
      return prefilled;
    },

    async probe(): Promise<BackendInfo> {
      return { kind: 'mock', available: true, wasmSimd: false, webgpu: false };
    },

    async load(model, weights, context: BackendContext): Promise<void> {
      loaded = model;
      weightsHash = weightsFingerprint(weights);
      context.log(`mock: loaded ${model.id}`);
    },

    async *generate(messages: ChatMessage[], genOptions?: GenerateOptions): AsyncIterable<InferenceToken> {
      if (!loaded) throw new Error('mock: generate called before load');
      const maxTokens = genOptions?.maxTokens ?? 32;
      const prompt = renderChatPrompt(messages);
      // Simulated prefill: a restored KV prefix is skipped, but the final prompt
      // token is always re-evaluated (the KvStatePort contract). The restore
      // applies to this generate only. The decode below hashes the FULL prompt,
      // so the output never depends on how much was prefilled.
      const promptTokens = tokenize(messages);
      lastPrompt = promptTokens;
      const reused = Math.min(exactPrefixLength(restored, promptTokens), Math.max(0, promptTokens.length - 1));
      restored = [];
      prefilled += promptTokens.length - reused;
      if (prefillMsPerToken > 0) await sleep(prefillMsPerToken * (promptTokens.length - reused));
      // Deterministic token stream: hash the prompt so different prompts
      // give different (but stable) output.
      let hash = seed;
      for (let i = 0; i < prompt.length; i++) hash = (hash * 31 + prompt.charCodeAt(i)) | 0;
      for (let index = 0; index < maxTokens; index++) {
        if (genOptions?.signal?.aborted) return;
        await sleep(msPerToken);
        hash = (hash * 1103515245 + 12345) | 0;
        yield { token: MOCK_VOCAB[Math.abs(hash) % MOCK_VOCAB.length] ?? 'the', index };
      }
    },

    async dispose(): Promise<void> {
      loaded = undefined;
      restored = [];
      lastPrompt = [];
    },
  };
}
