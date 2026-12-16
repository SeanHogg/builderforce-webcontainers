# Done

Finished work for `builderforce-webcontainers`. [ROADMAP.md](ROADMAP.md) tracks only
what is still open. Release-by-release notes are in [CHANGELOG.md](CHANGELOG.md).

This file consolidates the phase reports that used to live under `docs/phase-0` …
`docs/phase-8` and `docs/w9`. The numbers below were measured when each phase
closed; nothing was estimated.

---

## ✅ RESOLVED 2026-12-16: pnpm workspace installs and one byte format (2026.11.71)

The code is written and unit-tested in source. It has not been built, run or reviewed yet.

- **pnpm workspace installs.** `pnpm install` in a workspace installs each selected project from its importer block of the root lock (`installer/workspaceInstall.ts`), with projects found by `installer/pnpmWorkspace.ts`, `--filter` selectors from `installer/workspaceFilter.ts`, the frozen check from `installer/importerDrift.ts`, `workspace:`/`link:` dependencies from `installer/workspaceLinks.ts`, and `patchedDependencies` applied after unpacking (`installer/packagePatches.ts` reads the patches and keys patched copies by `patch_hash`; `installer/applyPatch.ts` parses and applies the unified diffs). The shell front end (`shell/pnpmArgs.ts`, `shell/pnpm.ts`) handles `--dir`/`-C`, repeatable `--filter`, `--frozen-lockfile`, `--ignore-scripts`, `--prod`, `run`, `exec` and the script shorthand, and names an unknown option. npm and `pnpm` share the install environment and report (`shell/installRun.ts`). A scoped service reads its copied workspace packages, the root `node_modules`, `pnpm-workspace.yaml` and the root lock without extra `reads`, and the directories of the workspace projects its `workspace:` dependencies name (`node/workspaceProjectLinks.ts`, `tests/fsScope-pnpmWorkspace.test.ts`). `install.ts` was split to stay small: local and workspace picks in `installer/localPicks.ts`, tarball unpacking in `installer/unpack.ts`.
- **One byte format.** Core `formatBytes` and `byteSize` replace `megabytesOf` and every private size formatter in the launcher, the Node hand-over, the blob pack and the build and benchmark scripts. The launcher's size labels take formatted sizes (`factSize`, `{size}`, `{maxSize}`).

## ✅ RESOLVED 2026-11-29: ROADMAP items 1, 2, 7–14, 17, 18, 29 and 34

The code is written and unit-tested in source. It has not yet been reviewed or released. Items 1 and 2 are not proven in a real browser yet.

- **1 Lint.** ESLint runs in the check worker with `createChecker({ lint: true })`. It is opt-in, and `check/lintLoader.ts` loads it.
- **2 Type-checking inside components.** `.vue` and `.svelte` scripts are checked, with Svelte through `svelte2tsx` (`check/componentProviders.ts`). Errors map back to the component's own line and column. Vue templates are not type-checked. `svelte2tsx@0.7.63` is now in `pnpm-lock.yaml`.
- **7 Multi-page builds.** Every page in Vite's `build.rollupOptions.input` is built, along with inline module scripts (`tests/multiPageBuild.test.ts`).
- **8 Svelte rune modules.** `.svelte.js` and `.svelte.ts` files compile with `compileModule`.
- **9 Offline package cache.** CDN responses are cached in Cache Storage by resolved version (`cdnModuleCache.ts`), so a reload makes no network requests.
- **10 Self-hosted package proxy.** `packageProxy/server` and the `bfwc-package-proxy` CLI serve npm packages, transformed to ESM, from your own infrastructure.
- **11 WebSocket clients in Node programs.** The `ws` client, the global `WebSocket` and `http.request` with `Upgrade` can all dial servers inside the runtime. The relay is `node/connectionRelay.ts`.
- **12 ES module live bindings.** Import cycles behave as in Node: each module evaluates once, a hoisted `function` export is callable by the other module before the exporter's body runs, and a `let`/`const`/`class` export read early throws a ReferenceError `export … from` re-exports resolve inside a cycle, and a module waiting on an import in top-level await runs once in one scope. One narrow case differs from Node: `import { a } from 'm'; export { a }` is not yet readable by a cycle member that runs while the module is still evaluating an earlier import of its own. (`tests/node/esmLiveBindings.test.ts`, `tests/node/esmCycles.test.ts`).
- **13 Synchronous child processes.** `execSync`, `execFileSync` and `spawnSync` work when the host page is already cross-origin isolated (`node/childRelay.ts`). Isolation is never required, and without it they throw as before.
- **14 Install scripts and native addons.**
  - Install scripts are opt-in: `npm install --no-ignore-scripts`, or `installPackages({ scripts: 'run' })` with an optional package allowlist.
  - Native-only packages are named, with a WebAssembly alternative (`installer/nativeAddons.ts`).
  - Requiring a `.node` file throws `nativeAddonErrorFor(filename)` (`ERR_DLOPEN_FAILED`), covered by a regression test in `tests/node/nativeAddonLoad.test.ts`.
- **17 Shell.** `fg`/`bg` (`shell/jobControl.ts`) and `$(( ))` arithmetic (`shell/arithmetic.ts`).
- **18 Process start-up: the remaining work.**
  - Pack release, the fully lazy cold mount and the 4 GiB guard test are written.
  - The benchmarks ran on 2026-11-29 on an AMD Ryzen 7 7735HS (62.8 GB RAM, Windows 11, Node 26.13). Values are the median of 7 runs, with the warm spare on / off:
    - Repeat spawn at 100, 1,000 and 10,000 files: 0.66 / 0.39 / 0.43 ms warm, against 3.05 / 19.32 / 198.85 ms with no warm spare. The first spawn takes 7.4 / 23.4 / 263.8 ms.
    - `http-bench`, page→server: a 2 B GET takes 0.84 / 0.19 ms, a 1 MB GET 2.60 / 2.57 ms, and the first chunk of a stream 0.32 / 0.36 ms. Process→process at 1 MB takes 6.37 / 4.69 ms.
    - `ws-bench`: connect 0.88 / 0.93 ms, a 16 B text round trip 0.18 / 0.23 ms, and a 64 KB binary round trip 5.67 / 3.19 ms.
    - `concurrency-bench`, 1 / 4 / 16 processes: 3.82 / 7.95 / 21.90 ms on, against 4.93 / 6.53 / 25.42 ms off.
  - The Next.js first-page measurement moved to item 30. It is the last W9 phase 1 exit condition.
- **34 Model store and weight-size estimate live in local-inference.**
  - `residency/storageSink` and the tests import `ModelStore` and `createIdbModelStore` from `@seanhogg/builderforce-local-inference/model-store` (`^2026.11.3`). `bytesPerParam` and `estimateWeightBytes` come from its root.
  - `packages/browser` keeps no weight store, size estimate or `modelCache` of its own.
- **29 `createLocalLauncher` for `/preview` hosts.**
  - It now handles the ingress proxy (a same-origin `/api` to a host service), manifest `setup[]`, `startPage`, the static fallback with no manifest, `egress[]` validation, CDN pins, and `POST /__bf/report` gated by the launch token, with `onReport`, `onLog` and `onError` callbacks.
  - The LAN option (`--lan` / `lan: true`) is off by default, and every request then needs the per-launch token.
  - These are documented in the README's "Launcher manifest" section.

Still open: item 15 (Nuxt, which needs SharedArrayBuffer because rolldown and oxc-parser ship only threaded WASI builds) and item 30 (perf in a real browser).

---

## ✅ RESOLVED 2026-11-16: Adaptive Local AI Inference and Intelligent Memory Runtime, phases 0–8

Every module lives in `packages/browser/src/<module>/` and is exported additively
from `packages/browser/src/index.ts`. No existing public API changed, and **no
runtime dependency was added**: the inference engines are injected modules, not
imports. Each module owns one concern and none of them imports another's
decisions. Inference knows *how* to run, the controller decides *where*,
residency owns memory, the prefetcher only reads pressure, and the learner only
suggests. CPU-only is the primary path. WebGPU, SharedArrayBuffer and
cross-origin isolation are probed facts, never requirements.

**Still open from this program** (see ROADMAP "Local AI inference: what is left"):
real-browser perf numbers (TTFT, tokens/s, start-up), a real engine wired into
`workerEntry.ts`, KV cache in front of real decode, and an ANN index for large
knowledge collections.

### Phase 0: baseline and regression gate (2026-11-14)

- Inventory: the service-worker layer (`sw.ts`, `swRouter.ts`), the process host
  and workers (`node/`), the typecheck worker (`check/`), snapshot and package
  caches, and the preview bridge. The only runtime dependency of the browser
  package is `esbuild-wasm`. There was **no local-inference code at all**, so
  phases 1–5 were greenfield.
- Memory-side primitives the later phases build on: `EvermindTextEmbedder` (CPU
  text embedding), `LimbicModel`/`LimbicTrainer`, and memory-mcp's persisted LRU
  vector cache.
- Gate: webcontainers **352 passed / 2 skipped / 0 failed** (core 299/301, browser
  53/53). The two skips are `tests/e2e/express.test.ts` and
  `tests/e2e/sveltekit.test.ts`, which need a browser. builderforce-memory:
  engine 36/36, memory 165/165, mcp 71/71. Typecheck and build were clean.
- Harness: `scripts/benchmark/run-baseline.mjs` writes
  `results/baseline-result.json`. Dist sizes: browser 111 files / 1,071,477 B, core
  540 files / 1,820,235 B.
- Known failures: the memory lint error (`knowledge/build.ts:294` prefer-const) was
  **fixed** after baseline. The ~15 memory and 3 memory-engine unused-var warnings
  and the missing root `typecheck` script are builderforce-memory items, not
  tracked here.

### Phase 1: local CPU inference engine (2026-11-15) — `src/inference/`

- `InferenceBackend` abstraction and the worker protocol. `startInferenceWorkerHost`
  runs inside a Worker. `createInferenceClient` provides `load` (fetch → IndexedDB
  cache → transfer), `generate` (an async-iterable token stream plus
  `GenerationStats.ttftMs`/`tokensPerSecond`), `probe`, `cancel` and `dispose`.
  The worker is bundled to `dist/inference/worker.js`.
- `createModelCache` (IndexedDB) and `createMemoryModelCache`. Cached bytes are
  copied on transfer, so a later load works fully offline.
- `probeRuntimeCapabilities` reports wasm, WASM SIMD, WebGPU, cross-origin
  isolation and SAB.
- Backends: **ONNX Runtime Web is primary** (CPU, WASM SIMD, single-threaded
  without SAB, injected). Wllama (GGUF Q4/Q5/Q8) is secondary. WebLLM is optional
  and WebGPU-only. A deterministic mock backend is used in tests. `ModelRef`
  carries `paramsB` and `quantization` (`q4`/`q5`/`q8`).
- Acceptance:
  - Generation runs off the main thread (worker), and nothing goes to the network
    after provisioning (tested with a throwing fetch).
  - A 1B Q4 model is supported structurally only: no real weights run here.
  - ≥ 5 tok/s and TTFT < 5 s are **pending a browser harness**.
- Gate: 371 passed / 2 skipped / 0 failed (+19 tests).

### Phase 2: Adaptive Heterogeneous Execution Controller (2026-11-16) — `src/adaptive/`

- `estimateExecutionCost` is a pure cost model covering CPU, GPU, transfer, sync,
  allocation and cache misses. `planExecution` partitions the layer graph between
  CPU and GPU (a DP over prefix/suffix splits with a sync penalty, HEFT-lite).
  `createAdaptiveController` probes, plans, routes local or remote, runs an
  injected executor, and logs a `reasoning[]` trail for every decision.
- CPU-only is the default. A heterogeneous plan is chosen only when it beats
  pure-CPU by `heterogeneityMargin` (5%) after transfer and sync. The controller
  records its own `overheadMs` next to `benefitMs` (`stats()`). Decisions are
  deterministic for the same inputs.
- Tests: `adaptive-controller.test.ts` and `adaptive-costmodel.test.ts`, 15 tests,
  green in the phase 8 run.

### Phase 3: hierarchical memory and residency (2026-11-16) — `src/residency/`

- `createMemoryManager` enforces a hard `byteBudget` (`usedBytes <= byteBudget`
  after every call), per-group and per-component quotas, and transactional
  eviction. Eviction is chosen before anything is dropped, so a live entry is
  never corrupted. Spill retention is bounded, and the manager reports
  `hitRate()`, `pressure()` and `stats()`.
- Strategies are injected: LRU, LFU, ARC, and `costAwareStrategy` (the default),
  whose retention value is (reuse probability × reload cost) ÷ footprint. The
  estimates are in `estimates.ts`, and workspace grow/shrink is in `pressure.ts`.
- Spill goes through `createModelCacheSink` over the phase 1 cache (no second
  database), capped by `storageBudgetBytes` (default 4 × the budget). VRAM is a
  hint only: `vramBudgetBytes: 0` forces RAM.
- Tests: `memory-residency.test.ts`, 18.

### Phase 4: predictive prefetching and streaming (2026-11-16) — `src/prefetch/`

- `createPrefetcher` uses three strategies merged by best confidence per target:
  `predictFromGraph` (the static dependency graph), `predictFromHistory` (an
  order-1 transition table) and `predictFromContext` (the workload profile).
- A prefetch never blocks a request. A request joins an in-flight load instead of
  starting a second one.
- Pressure is read through an injected `shouldThrottle()`, which is wired to
  residency `pressure().pressured`. Under pressure the prefetcher:
  - starts no new prefetch;
  - aborts in-flight loads;
  - releases unclaimed data;
  - trims the resident set to `residentBudgetBytes`.

  Concurrency is capped.
- The self-tuner compares the wait it saved against wasted speculative load time.
  It disables prefetching when the benefit is repeatedly negative and records
  why. The measure is cumulative, so a lucky hit cannot wash out waste.
- Streaming: `createDoubleBuffer`/`pumpDoubleBuffer`, and `createPrefillStream`,
  which streams decode only when the backend cannot stream prefill.
- Tests: `prefetch.test.ts`, 22. Two wall-clock assertions were made deterministic
  in phase 5; prefetcher behaviour did not change.

### Phase 5: model and KV cache optimization (2026-11-16) — `src/kvcache/`

- Compatibility key: model weights, tokenizer, positional config, attention
  config, plus an **exact** token prefix. A radix tree finds the longest exact
  prefix. Semantic or RAG similarity is never a KV match.
- The paged KV store has a radix index per compatibility key and its own
  byte-bounded LRU. Compatible sessions share pages, because the session id is
  not part of the key.
- Quantization plan from `q4`/`q5`/`q8`/`fp16`. No conversion happens unless
  `preconvertQuant` is set and the target format is strictly smaller.
- Speculative decoding, continuous batching and activation sparsity each need a
  flag **and** a capability or architecture check. Incompatible families take the
  plain path.
- `createKvCacheRuntime` runs a mock-backed generate path with A/B `setEnabled`
  toggles and an injectable quality scorer (tolerance 0.08).
- Acceptance, met in tests:
  - repeated-prompt speedup (`servedFromCache`, lower `simulatedMs`);
  - a mismatched key is never served;
  - quality stays within tolerance;
  - every optimization has an on/off comparison.
- Tests: `kvcache.test.ts` and `paged.test.ts`, 25.

### Phase 6: BuilderForce Memory integration (2026-11-16) — `src/memoryIntegration/`

- `createKnowledgeMemory` covers capture, normalise, chunk (memory `chunkText`
  semantics, 1000/200), embed, index, and hybrid retrieval: dense cosine plus BM25
  (k1 1.5, b 0.75), fused with RRF k=60. It also provides:
  - metadata and kind filters, half-life recency decay and a rerank hook;
  - context assembly (dedup, compression, a `tokenBudget` cap, numbered citations);
  - update, delete and `compact` (retention by age or count; `approved` documents
    are kept).
- The `TextEmbedder` seam matches memory-engine's `EvermindTextEmbedder`, and it
  is injected, so this package does not import builderforce-memory. A vector from
  a different embedder fingerprint is reported `stale` and never compared.
- Indexing is incremental. An unchanged document is skipped, and only chunks with
  a new hash are re-embedded. Persistence is in IndexedDB or in memory.
- Acceptance:
  - 10,000 chunks with p95 retrieval < 500 ms;
  - Recall@5 ≥ 85% (20 topics, 300 distractors);
  - injected tokens ≤ 50% of the full context;
  - every citation resolves;
  - stale detection survives a restart.
- Tests: `memory-integration.test.ts` and `knowledgeMemory.test.ts`, 19.

### Phase 7: online performance learning (2026-11-16) — `src/learning/`

- `createLearner` is epsilon-greedy by default. UCB1 (`contextualBandit`) is used
  only after baseline rows exist. Running statistics use Welford's method.
  `fingerprintWorkload` buckets params, quantization, prompt and decode.
- **Suggestions only:** `recommend()` returns a strategy id, config deltas and a
  reason, and the caller applies them. Only `validated: true` strategies can be
  registered. Runs that are incorrect or have a non-finite cost are ignored.
- Auto-revert happens when a strategy's mean is more than `underperformRatio`
  (15%) worse than the incumbent after `minSamples` (3). `rollback()` undoes the
  last change. Pressure-sensitive strategies are excluded while pressure is on or
  the thermal state is `hot`. `disabled: true` makes it a deterministic
  pass-through, and overhead is measured.
- Tests: `learning.test.ts`, 14.

### Phase 8: integrated benchmark and regression validation (2026-11-16)

- `run-baseline.mjs --out <path>` writes a candidate without touching the baseline.
  `compare-baseline.mjs` gates on test, typecheck and build exit codes, on failed
  counts no higher than baseline, and on **no new skips**. Timing and dist growth
  are informational only.
- Result: **GATE PASS**.
  - Core: 299 passed / 2 skipped, unchanged.
  - Browser: 187 passed, up from 53 (+134 phase tests).
  - Browser dist: 283 files / 1,574,611 B (+47%, all of it the new modules).
  - Timing ratios (4.6–6.5×) came from a loaded machine and are not a
    regression. A clean run showed 1.4–2.0×.

---

## ✅ RESOLVED 2026-11-17: PRD 31 §W9 phases 0–1 — flat-cost process start-up (ROADMAP item 18)

Each process Worker used to receive a structured clone of every file and write
them one by one, which was O(project) on every spawn. The runtime still never
needs SharedArrayBuffer, so the files must reach the worker before the program
runs. What changed is how they are packaged and when they are sent.

- **Change journal** (`core/src/vfs/journal.ts`, `VfsJournal`):
  - It records ordered `VfsOp`s (`write`/`remove`/`mkdir`; `protocol.ts` `FsOp`
    is an alias), and renames appear as the removes and writes they emit.
  - `watch(…, { promotions: true })` reports implicit→explicit directory
    promotions, which now travel live in both directions.
  - Changes made inside a watcher are queued (`VirtualFileSystem.emit`), so every
    listener sees one order.
  - The shared `changeToOp`/`applyOps` replaced two hand-written loops.
- **Snapshot pack** (`core/src/vfs/pack.ts`): the whole file system as one
  ArrayBuffer. Paths are UTF-16 and text is UTF-8. Lone surrogates and BOMs
  round-trip exactly. It throws `RangeError` past 4 GiB.
- **Per-version snapshots** (`core/src/vfs/snapshots.ts`, `VfsSnapshots`):
  - A cached pack is sent with the ops since it was built.
  - The journal starts at the first `snapshot()`. It is bounded to 1024 ops and
    max(1 MB, 25% of the pack), and it rebuilds when those bounds are exceeded.
  - Files written before any process has run pin 0 bytes.
- **Copy-on-read mount** (`VirtualFileSystem.seed`): a seeded file's contents are
  decoded on first read.
- **Warm spare Worker** (`browser/src/node/workerSupply.ts`, `WorkerSupply`):
  - A spare is primed with the snapshot after each spawn.
  - A spawn takes the spare only after its `primed` ack and sends it only the
    delta. A failed or overflowed spare is dropped, and that spawn starts cold.
  - Turn it off with `warmWorker: false`. In relay mode the spare is created on
    the preview origin.
- **`FsSync`** (`browser/src/node/fsSync.ts`) took the page↔process sync out of
  `ProcessHost`, which went from 384 to 359 lines.
- `normalizePath` returns already-normal paths after a single regex test.
- Public surface (core): `VfsSnapshots`, `mountSnapshot`, `applyOps`, `changeToOp`,
  `VfsOp`, `VfsSnapshot`, `VfsDelta` and `SnapshotOptions`.
- Alternatives ruled out:
  - lazy fetch from the host (needs `Atomics.wait`, which needs SAB);
  - OPFS (exclusive, async setup, I/O on every read);
  - transferring the pack (the host would lose its cache).
- **Benchmark** (`packages/browser/scripts/spawn-bench.ts`, median of 7 runs, ms;
  repeat spawn / after one edit):

  | files | before | after, warm spare | after, cold |
  |---|---|---|---|
  | 100 | 4.83 / 5.57 | 0.69 / 1.13 | 4.62 / 4.41 |
  | 1,000 | 47.79 / 38.81 | 0.36 / 0.39 | 11.36 / 12.22 |
  | 10,000 | 299.80 / 281.41 | 0.36 / 0.38 | 104.19 / 108.07 |

  **Exit criterion met: spawn cost is flat in project size.** The first spawn of
  each version still builds the pack, once per version.
- Behaviour kept identical: file-system semantics, versions and mtimes, watcher
  events (apart from the deliberate nested-change ordering), live propagation,
  and relay mode. Existing tests passed with unchanged assertions. New tests:
  `core/tests/vfs/{pack,journal,normalizePath}.test.ts` and
  `browser/tests/spawnSnapshot.test.ts`.
- Phases 2–4 (`./app`, virtual TCP, the PGlite wire gateway), 6a–6d (Python, PHP,
  .NET, Rust) and the phase 7 runtime side shipped in 2026.11.1–2026.11.5. See
  ROADMAP "Shipped" and Builderforce PRD 31 §W9.

**Still open from W9 phases 0–1:** see ROADMAP "Process start-up: what is left".
