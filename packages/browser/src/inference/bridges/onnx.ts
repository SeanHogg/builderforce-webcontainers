/**
 * Bridge: the module a host names as `engines.onnx` -> our `OrtWasmModule` port.
 *
 * `onnxruntime-web` itself exposes `InferenceSession.create(bytes)` and
 * `session.run(feeds)`: a tensor-in/tensor-out API with NO text generation (no
 * tokenizer, no sampling loop, no KV handling). A raw `import('onnxruntime-web')`
 * therefore cannot drive `OrtSession.run(prompt)`. This bridge refuses it with
 * a clear reason (surfaced through the backend's `probe()`) instead of
 * pretending. A host points `engines.onnx` at its own ESM wrapper that owns the
 * tokenizer and decode loop around `InferenceSession` and exports the
 * `OrtWasmModule` shape: `initRuntime(wasmSimd)` and `createSession(weights,
 * modelId)` returning `{ run(prompt, opts): AsyncIterable<string>, release() }`
 * (as named exports or as `default`).
 */

import type { OrtWasmModule } from '../backends/onnx.js';

const isPort = (m: unknown): m is OrtWasmModule =>
  !!m &&
  typeof (m as OrtWasmModule).initRuntime === 'function' &&
  typeof (m as OrtWasmModule).createSession === 'function';

export function bridgeOnnx(namespace: unknown): OrtWasmModule {
  const ns = namespace as { default?: unknown } | null;
  if (isPort(namespace)) return namespace;
  if (isPort(ns?.default)) return ns.default;
  const raw = !!(namespace as { InferenceSession?: unknown } | null)?.InferenceSession;
  throw new Error(
    raw
      ? 'raw onnxruntime-web cannot generate text (no tokenizer or decode loop): point engines.onnx at a wrapper module exporting initRuntime/createSession'
      : 'onnx module does not export initRuntime/createSession',
  );
}
