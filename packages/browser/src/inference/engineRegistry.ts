/**
 * Host-configured engine loading: `EngineModules` (engine -> module URL) ->
 * `InferenceBackend[]` in preference order, with the mock backend last.
 *
 * Each configured engine becomes the existing adapter whose `loadModule` is a
 * dynamic `import(url)` run through that engine's bridge (`bridges/*`). The
 * import is memoised and ALSO attempted by `probe()`, so a module that fails
 * to import (404, CORS, syntax, wrong shape) shows up as
 * `{ available: false, reason }` and the worker's backend selection falls
 * through to the next engine; it can never crash the worker. A failed import
 * is not cached, so a later probe retries. Pure and unit-testable: the import
 * function is injectable.
 */

import type { EngineKind, EngineModules, EngineSpec } from './protocol.js';
import type { BackendInfo, InferenceBackend } from './types.js';
import { createMockBackend } from './backends/mock.js';
import { createOnnxBackend } from './backends/onnx.js';
import { createWebLlmBackend } from './backends/webllm.js';
import { createWllamaBackend } from './backends/wllama.js';
import { bridgeOnnx } from './bridges/onnx.js';
import { bridgeWebLlm } from './bridges/webllm.js';
import { bridgeWllama } from './bridges/wllama.js';

export type ImportModule = (url: string) => Promise<unknown>;

export interface EngineRegistryOptions {
  /** Default: a dynamic `import()` of the URL. Injected by tests. */
  importModule?: ImportModule;
  /** The always-available tail of the list. Default: the deterministic mock. */
  fallback?: InferenceBackend;
}

const ENGINE_KINDS: readonly EngineKind[] = ['onnx', 'wllama', 'webllm'];

const defaultImportModule: ImportModule = (url) => import(/* @vite-ignore */ url);

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function memoizeUntilFailure<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    if (!pending) {
      const attempt = load();
      pending = attempt;
      attempt.catch(() => {
        if (pending === attempt) pending = undefined; // allow a retry after a failure
      });
    }
    return pending;
  };
}

/**
 * `probe()` additionally requires the engine module to import and bridge.
 * `Object.create` keeps every other member (including the optional `kv`
 * getter and `countPromptTokens`) delegating to the real adapter.
 */
function guardProbe(inner: InferenceBackend, loadModule: () => Promise<unknown>): InferenceBackend {
  return Object.create(inner, {
    probe: {
      value: async (): Promise<BackendInfo> => {
        const info = await inner.probe();
        if (!info.available) return info;
        try {
          await loadModule();
          return info;
        } catch (error) {
          return { ...info, available: false, reason: `${inner.kind} engine module failed to load: ${errorMessage(error)}` };
        }
      },
    },
  }) as InferenceBackend;
}

function engineBackend(kind: EngineKind, spec: EngineSpec, importModule: ImportModule): InferenceBackend {
  const { url, wasmPaths } = typeof spec === 'string' ? { url: spec, wasmPaths: undefined } : spec;
  const bridged = <T>(bridge: (ns: unknown) => T) => memoizeUntilFailure(async () => bridge(await importModule(url)));
  switch (kind) {
    case 'onnx': {
      const load = bridged(bridgeOnnx);
      return guardProbe(createOnnxBackend({ loadModule: load }), load);
    }
    case 'wllama': {
      const load = bridged((ns) => bridgeWllama(ns, { wasmPaths }));
      return guardProbe(createWllamaBackend({ loadModule: load }), load);
    }
    case 'webllm': {
      const load = bridged(bridgeWebLlm);
      return guardProbe(createWebLlmBackend({ loadModule: load }), load);
    }
  }
}

/** Backends in the order the host listed its engines, then the fallback. Unknown keys are ignored. */
export function buildEngineBackends(engines: EngineModules = {}, options: EngineRegistryOptions = {}): InferenceBackend[] {
  const importModule = options.importModule ?? defaultImportModule;
  const list: InferenceBackend[] = [];
  for (const key of Object.keys(engines)) {
    const kind = ENGINE_KINDS.find((k) => k === key);
    const spec = kind ? engines[kind] : undefined;
    if (kind && spec) list.push(engineBackend(kind, spec, importModule));
  }
  list.push(options.fallback ?? createMockBackend());
  return list;
}
