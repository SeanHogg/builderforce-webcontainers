/**
 * Bridge: the REAL `@wllama/wllama` package -> our `WllamaModule` port.
 *
 * Assumed public API of the library (wllama 2.x), nothing else is touched:
 *   - `export class Wllama { constructor(pathConfig: Record<string,string>) }`
 *     (`pathConfig` names the `single-thread/wllama.wasm` / `multi-thread/wllama.wasm` assets;
 *     the host supplies them as `engines.wllama.wasmPaths`).
 *   - `await wllama.loadModel(blobs: Blob[], config?)`.
 *   - `await wllama.createCompletion(prompt, { nPredict, sampling: { temp }, useCache,
 *        abortSignal?, onNewToken(token, piece: Uint8Array, currentText, { abortSignal() }) })`.
 *   - `await wllama.tokenize(text)` -> `number[]`, `await wllama.exit()`.
 * KV-state save/restore is OPTIONAL: it is mapped only when the loaded
 * instance really has `sessionSave`, `sessionLoad` and `kvRemove` (not every
 * wllama build exposes them). Without them the adapter has no `kv` port and
 * `useCache: true` (llama.cpp's own in-context prefix reuse) is all that applies.
 */

import type { WllamaModel, WllamaModule } from '../backends/wllama.js';
import { createPushStream } from './pushStream.js';

interface NewTokenOptionals {
  abortSignal?: () => void;
}

interface WllamaInstance {
  loadModel(blobs: Blob[], config?: Record<string, unknown>): Promise<void>;
  createCompletion(prompt: string, options: Record<string, unknown>): Promise<unknown>;
  tokenize?(text: string): Promise<number[]>;
  exit(): Promise<void>;
  sessionSave?(): Promise<Uint8Array>;
  sessionLoad?(data: Uint8Array): Promise<void>;
  kvRemove?(nKeep: number, nDiscard: number): Promise<void>;
}

type WllamaClass = new (paths: Record<string, string>) => WllamaInstance;

export interface WllamaBridgeSpec {
  wasmPaths?: Record<string, string>;
}

/** Turn the imported `@wllama/wllama` namespace into the adapter's module port. */
export function bridgeWllama(namespace: unknown, spec: WllamaBridgeSpec = {}): WllamaModule {
  const ns = namespace as { Wllama?: WllamaClass; default?: { Wllama?: WllamaClass } } | null;
  const Wllama = ns?.Wllama ?? ns?.default?.Wllama;
  if (typeof Wllama !== 'function') {
    throw new Error('wllama module does not export a `Wllama` class');
  }
  let instance: WllamaInstance | undefined;
  return {
    async init() {
      if (!spec.wasmPaths) {
        throw new Error('wllama needs engines.wllama = { url, wasmPaths } (its wasm asset URLs)');
      }
      instance = new Wllama(spec.wasmPaths);
    },
    async loadModel(weights): Promise<WllamaModel> {
      const wllama = instance;
      if (!wllama) throw new Error('wllama: init() was not called');
      await wllama.loadModel([new Blob([weights])]);
      return modelOf(wllama);
    },
  };
}

function modelOf(wllama: WllamaInstance): WllamaModel {
  const canSession = !!(wllama.sessionSave && wllama.sessionLoad && wllama.kvRemove);
  return {
    generate(prompt, options) {
      return (async function* () {
        const stream = createPushStream<string>();
        const decoder = new TextDecoder();
        let abort: (() => void) | undefined;
        void wllama
          .createCompletion(prompt, {
            nPredict: options.maxTokens,
            sampling: { temp: options.temperature },
            useCache: true,
            abortSignal: options.signal,
            onNewToken: (_token: number, piece: Uint8Array, _text: string, optionals?: NewTokenOptionals) => {
              abort = optionals?.abortSignal;
              if (options.signal?.aborted) abort?.();
              const text = decoder.decode(piece, { stream: true });
              if (text) stream.push(text);
            },
          })
          .then(() => stream.end(), (error: unknown) => stream.fail(error));
        yield* stream.iterate(() => abort?.());
      })();
    },
    ...(wllama.tokenize ? { tokenize: (text: string) => wllama.tokenize!(text) } : {}),
    ...(canSession
      ? {
          async kvSave(upTo: number) {
            await wllama.kvRemove!(upTo, -1); // keep only the first `upTo` tokens resident, then save
            return wllama.sessionSave!();
          },
          kvLoad: (data: Uint8Array) => wllama.sessionLoad!(data),
        }
      : {}),
    async release() {
      await wllama.exit();
    },
  };
}
