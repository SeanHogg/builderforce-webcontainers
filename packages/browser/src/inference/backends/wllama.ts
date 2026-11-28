/**
 * Phase 1 — Local CPU Inference Engine: Wllama (llama.cpp WASM) backend.
 *
 * Registered as an alternative CPU backend. Like the ONNX adapter, it wraps
 * an injected `WllamaModule` so this package carries no llama.cpp/wllama
 * dependency; a host that prefers GGUF models provides the module. Kept as
 * the secondary path pending the Phase 1 decision recorded in
 * `DONE.md` (phase 1).
 *
 * The port below is NOT wllama's own API. Real `@wllama/wllama` exposes a
 * `Wllama` class (`loadModel(blobs)`, `createCompletion(prompt, { onNewToken })`,
 * `tokenize`, `exit`), and `inference/bridges/wllama.ts` converts that class
 * into this port; `engineRegistry.ts` applies the bridge to a host-named URL.
 *
 * KV reuse: when the loaded model exposes `tokenize`, `kvSave` and `kvLoad`
 * this adapter exposes a `kv` port (`withPrefixCache` can then restore a
 * stored prefix). Stock wllama builds without session save/restore leave `kv`
 * undefined, so the decorator passes straight through; llama.cpp's own
 * in-context prefix reuse (`useCache`) still applies inside one session.
 */

import type {
  BackendContext,
  BackendInfo,
  ChatMessage,
  GenerateOptions,
  InferenceBackend,
  InferenceToken,
  KvState,
  KvStatePort,
  ModelRef,
} from '../types.js';
import { renderChatPrompt } from './onnx.js';
import { detectBackendEnv } from '@seanhogg/builderforce-memory-engine/device';
import { weightsFingerprint } from '../weightsFingerprint.js';

export interface WllamaModule {
  init(config: { simd: boolean }): Promise<void>;
  loadModel(weights: ArrayBuffer, modelId: string): Promise<WllamaModel>;
}

export interface WllamaModel {
  generate(prompt: string, options: { maxTokens: number; temperature: number; signal?: AbortSignal }): AsyncIterable<string>;
  release(): Promise<void>;
  /** Optional: token ids of `text` with the model's tokenizer. */
  tokenize?(text: string): Promise<number[]>;
  /** Optional: serialise the KV state after truncating it to the first `upTo` tokens. */
  kvSave?(upTo: number): Promise<Uint8Array>;
  /** Optional: restore a state written by `kvSave`. */
  kvLoad?(data: Uint8Array): Promise<void>;
}

export interface WllamaBackendOptions {
  loadModule(): Promise<WllamaModule>;
}

export function createWllamaBackend(options: WllamaBackendOptions): InferenceBackend {
  let module: WllamaModule | undefined;
  let model: WllamaModel | undefined;
  let loadedRef: ModelRef | undefined;
  let weightsHash = '';
  let lastTokens: number[] = [];

  const kvPort = (m: WllamaModel & Required<Pick<WllamaModel, 'tokenize' | 'kvSave' | 'kvLoad'>>): KvStatePort => ({
    compatibility: () => ({
      modelId: loadedRef?.id ?? '',
      weightsHash,
      tokenizerId: `wllama:${loadedRef?.id ?? ''}`,
      positionalConfig: 'model-default',
      attentionConfig: 'model-default',
    }),
    async tokenize(messages: ChatMessage[]) {
      lastTokens = await m.tokenize(renderChatPrompt(messages));
      return lastTokens;
    },
    async snapshot(upTo: number): Promise<KvState> {
      const data = await m.kvSave(upTo);
      return { tokens: lastTokens.slice(0, upTo), data, bytes: data.byteLength };
    },
    restore: (state: KvState) => m.kvLoad(state.data as Uint8Array),
  });

  return {
    kind: 'wllama',

    async probe(): Promise<BackendInfo> {
      const env = detectBackendEnv();
      return {
        kind: 'wllama',
        available: env.wasm,
        reason: env.wasm ? undefined : 'WebAssembly not available',
        wasmSimd: env.wasmSimd,
        webgpu: false,
      };
    },

    get kv(): KvStatePort | undefined {
      return model?.tokenize && model.kvSave && model.kvLoad
        ? kvPort(model as WllamaModel & Required<Pick<WllamaModel, 'tokenize' | 'kvSave' | 'kvLoad'>>)
        : undefined;
    },

    async load(modelRef: ModelRef, weights: ArrayBuffer, context: BackendContext): Promise<void> {
      module ??= await options.loadModule();
      await module.init({ simd: context.wasmSimd });
      weightsHash = weightsFingerprint(weights); // before loadModel: the bytes may be transferred away
      model = await module.loadModel(weights, modelRef.id);
      loadedRef = modelRef;
      context.log(`wllama: loaded ${modelRef.id}`);
    },

    async *generate(messages: ChatMessage[], options?: GenerateOptions): AsyncIterable<InferenceToken> {
      if (!model) throw new Error('wllama: generate called before load');
      let index = 0;
      for await (const token of model.generate(renderChatPrompt(messages), {
        maxTokens: options?.maxTokens ?? 256,
        temperature: options?.temperature ?? 0.7,
        signal: options?.signal,
      })) {
        yield { token, index: index++ };
      }
    },

    async dispose(): Promise<void> {
      await model?.release();
      model = undefined;
      loadedRef = undefined;
      lastTokens = [];
    },
  };
}
