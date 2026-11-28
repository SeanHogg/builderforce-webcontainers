/**
 * Phase 1 — Local CPU Inference Engine: worker entry.
 *
 * Bundled to `dist/inference/worker.bundle.js` (see `scripts/build-sw.mjs`;
 * exported as `@seanhogg/builderforce-webcontainers/ml/worker.js`).
 *
 * The package stays dependency-free, so real engines are host-configured: the
 * host names engine module URLs (`createInferenceClient({ engines: { wllama:
 * { url, wasmPaths }, webllm: url, onnx: url } })`) and the client sends them
 * as the worker's first message. `buildEngineBackends` (`engineRegistry.ts`)
 * turns them into backends in the host's order, each importing its module with
 * a dynamic `import(url)` through a bridge for the real library's API
 * (`bridges/*`). A module that fails to import makes that backend's `probe()`
 * report unavailable with a reason, so selection falls through to the next
 * engine and finally to the deterministic mock, which is ALWAYS last (what the
 * tests and offline/caching paths run when nothing is configured).
 * `prefixCache: true` in the same message wraps the chosen backend with
 * `withPrefixCache` (`kvcache/backendCache.ts`).
 */

import { runInferenceWorker } from './worker.js';
import { createMockBackend } from './backends/mock.js';
import { buildEngineBackends } from './engineRegistry.js';

runInferenceWorker([createMockBackend()], (config) => buildEngineBackends(config.engines));
