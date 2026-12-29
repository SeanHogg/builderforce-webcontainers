# Benchmark Suite — Phase 0 Baseline

Reproducible benchmark harness for `@seanhogg/builderforce-webcontainers`.
It exists so the Phase 0 measurements (tests, typecheck, build, dist size,
environment) can be **rerun and diffed** — every later phase of the
Adaptive Local AI Inference + Intelligent Memory Runtime program must be
measured against the baseline captured here, and Phase 8 reruns this exact
suite to prove no regression.

## How to run

From the **repo root** (`builderforce-webcontainers/`):

```sh
node scripts/benchmark/run-baseline.mjs
```

- Dependency-free: plain Node ESM (Node >= 18), no npm installs.
- Windows-compatible: commands spawn through a shell so `pnpm` `.cmd`
  shims resolve.
- A second run **overwrites** `results/baseline-result.json` cleanly.

Exit code is `0` only when every measured command (test, typecheck, build)
exits `0` — use it as a regression gate in CI later.

## What it measures

| Measurement | Command | Recorded |
| --- | --- | --- |
| Core tests | `pnpm test` in `packages/core` | wall-clock ms, vitest passed/failed/skipped counts for test files and tests (parsed from the summary lines) |
| Browser tests | `pnpm test` in `packages/browser` | same |
| Core typecheck | `pnpm typecheck` in `packages/core` | wall-clock ms, exit code |
| Browser typecheck | `pnpm typecheck` in `packages/browser` | wall-clock ms, exit code |
| Build | `pnpm build` from repo root | wall-clock ms, exit code |
| Dist sizes | `packages/{core,browser}/dist` | recursive file count + total bytes |
| Environment | — | platform, arch, node version, pnpm version, typescript version (from `packages/browser/node_modules/typescript/package.json` when installed) |

The run prints a human-readable summary as it goes, then the full JSON.

## Output

`results/baseline-result.json`:

```jsonc
{
  "schemaVersion": 1,          // bump when the result shape changes
  "generatedAt": "...",        // ISO timestamp
  "repoRoot": "...",
  "environment": { "node": "...", "platform": "...", "arch": "...", "pnpm": "...", "typescript": "..." },
  "suiteDurationMs": 0,        // wall-clock for the whole suite
  "packages": [
    {
      "name": "core", "dir": "packages/core",
      "test":       { "command": "pnpm test", "cwd": "...", "exitCode": 0, "durationMs": 0,
                       "files": { "passed": 0, "failed": 0, "skipped": 0, "total": 0 },
                       "tests": { "passed": 0, "failed": 0, "skipped": 0, "total": 0 } },
      "typecheck":  { "command": "pnpm typecheck", "cwd": "...", "exitCode": 0, "durationMs": 0 }
    }
    // ... same for "browser"
  ],
  "build": { "command": "pnpm build", "cwd": ".", "exitCode": 0, "durationMs": 0 },
  "dist": {
    "core":    { "path": "packages/core/dist",    "fileCount": 0, "totalBytes": 0 },
    "browser": { "path": "packages/browser/dist", "fileCount": 0, "totalBytes": 0 }
  }
}
```

`results/*.json` is gitignored (see `results/.gitignore`) — results are
local artifacts, not committed. Commit only the harness.

## Process start-up and virtual network benchmarks (PRD 31 §W9 phase 0)

Four scripts in `packages/browser/scripts/` measure the runtime itself rather
than the build. They print a table and assert nothing, and they sit outside the
vitest glob, so `pnpm test` never runs them. Each drives the real `ProcessHost`
through its public API with an in-thread Worker double that clones messages as a
browser does (shared code in `scripts/lib/benchHarness.ts`), and reports the
median of 7 runs in milliseconds. The double leaves out real thread start-up, so
read the numbers as the runtime's own cost (message hops, kernel, node shims),
not a browser's wall-clock.

Run them from `packages/browser`, with the same vite-node invocation for every
script (`<vite-node>` is the `vite-node` package directory your install
provides, for example `node_modules/vite-node` under the workspace root):

```sh
cd packages/browser
node <vite-node>/vite-node.mjs scripts/spawn-bench.ts        # spawn cost vs project size
node <vite-node>/vite-node.mjs scripts/http-bench.ts         # virtual HTTP latency
node <vite-node>/vite-node.mjs scripts/ws-bench.ts           # WebSocket latency
node <vite-node>/vite-node.mjs scripts/concurrency-bench.ts  # N Node processes at once
```

| Script | Measures |
| --- | --- |
| `spawn-bench.ts` | Spawn cost for 100 / 1,000 / 10,000 files: first spawn, repeat spawn, spawn after one edit |
| `http-bench.ts` | Page → virtual server (2 B and 1 MB responses, 1 MB request body), process → process loopback (2 B and 1 MB), and the time to the first chunk of a streaming response |
| `ws-bench.ts` | WebSocket connect time through the upgrade path, and echo round trip for a 16 B text and a 64 KB binary message |
| `concurrency-bench.ts` | For N = 1, 4 and 16 Node processes started together, each answering one request: total wall time, per-process start time (median and slowest), and the time from listening to the response |

Set `BENCH_WARM=0` to turn off the primed spare Worker, so every spawn is cold
(on by default, as in production). Compare runs only on the same machine and
Node version: the output starts with the Node version and the warm-spare setting.
Do not commit raw result files. Record dated values and the machine in DONE.md,
then update the Performance tables in the root and browser READMEs from that record.

## Chromium worker startup and snapshot memory

Run `pnpm build` in each checkout first. The benchmark uses the workspace's
Playwright Chromium installation. Run from the repo root.

```sh
node scripts/benchmark/browser-startup.mjs
# Optional second checkout with dependencies installed and both packages built
node scripts/benchmark/browser-startup.mjs ../baseline-checkout > scripts/benchmark/results/startup.json
```

The script discards one warmup per case and records 15 samples. With a
baseline checkout it alternates the two versions in one browser. Pair the
samples by index when comparing. The JSON includes the Chromium version,
individual samples and medians.

- Each worker starts from a fresh Blob URL. Timing ends when the bundled
  script finishes initialization. Network transfer, the TypeScript compiler
  download and project execution are outside this interval. The Node and
  checker workers are timed. The script also reports raw and locally gzipped
  sizes for the launcher, relay, service worker and other runtime workers.
  `launcherInitialJs` includes the entry and all statically imported modules,
  counting shared chunks once and excluding on-demand imports.
- The snapshot uses the browser's Blob store and a UTF-8-backed project
  containing 10,000 text files. File creation happens before the timer.
  `cachedBytes` is the VFS decoded cache's accounting at two bytes per UTF-16
  code unit. Check that the index and Blob sizes match across runs.
- In five additional fresh pages, the benchmark keeps the file system and
  snapshot owner alive and measures the change in Chromium's JavaScript
  heap and backing storage after garbage collection. These counters exclude
  browser process overhead and do not measure peak memory or total RSS.

## What is NOT measured here

Time-to-first-token (TTFT), tokens/sec and WebGPU / WASM-SIMD capability
probes need a real browser harness and cannot run headless. Until that
harness exists (ROADMAP item 30) those numbers are **pending browser
harness**. Do not invent them.

## How Phase 8 compares runs

**Do not rerun the bare command once `results/baseline-result.json` exists.**
A bare `node scripts/benchmark/run-baseline.mjs` overwrites that Phase 0
file. Phase 8 writes a separate candidate and compares it:

```sh
node scripts/benchmark/run-baseline.mjs --out scripts/benchmark/results/phase8-result.json
node scripts/benchmark/compare-baseline.mjs
```

`--out` is resolved from the current working directory. Omit it only when
you intentionally want to regenerate the Phase 0 baseline.
`compare-baseline.mjs` defaults to `results/baseline-result.json` and
`results/phase8-result.json` (resolved from the script directory) and
accepts `--baseline` / `--candidate`. It writes
`results/phase8-comparison.json` (gitignored, like every other result) and
exits `1` when the gate fails.

Gate:

- every candidate test, typecheck, and build `exitCode` is `0`;
- `tests.failed` and `files.failed` are no higher than baseline;
- `tests.skipped` is no higher than baseline (a new skip is a regression);
- `tests.passed` may rise — added phase tests are coverage, not a regression.

`durationMs` is informational. A ratio above 2× is printed as an
investigate warning and does not fail the gate. A different
node/pnpm/typescript marks the timing comparison invalid. The comparator
never calls a timing "improved" unless the candidate is under half the
baseline **and** the environment matches; otherwise the delta is
measurement noise and no improvement is claimed. Dist byte growth is
reported (absolute and percent) and is not a gate failure.

## Throughput and complexity

Run `node scripts/benchmark/throughput.mjs` from the repository root after
installing dependencies. It compares the working tree with release commit
`3702d4c`. To compare with a different trusted revision, pass its SHA as
the first argument. The script loads the two versions of each measured
module with the same supporting code. It checks equality of the outputs
and counts operations separately from the timing runs.

### Results on Windows with Node 26.13.0

| Workload | Baseline | Optimized |
| --- | ---: | ---: |
| Prefetch, 3,000 outgoing edges | 9,003,000 edge visits | 3,000 |
| 100 project searches over 10,000 sorted paths | 1,000,000 path visits | 11,436 |
| 100 simultaneous diagnostics entries, one existing folder | 100 appends | 1 |
| Directory and file metadata calls for those entries | 700 | 5 |
| 32 parameterized statements inside a transaction | 32 statement exchanges | 1 |

The first two measurements exercise the graph traversal and TypeScript
file selection alone. The diagnostics benchmark uses a counting filesystem
and checks every JSON line in order. The wire test in
`packages/browser/tests/neonHttpGateway.test.ts` counts exchanges between
BEGIN and COMMIT. Its companion integration tests cover PostgreSQL parameter
binding, result ordering and transaction rollback with PGlite.

### Run Delta review

The default performance and scaling rules from Builderforce.ai commit
`8fa278fe7` ran on the same 711 tracked production TypeScript files on both
sides. Each run treated the files as additions, in Git path order, 30 files
per fixture. No rule overrides or finding suppressions were applied.

| Rule | Baseline | Optimized |
| --- | ---: | ---: |
| io-in-loop | 10 | 0 |
| regex-redos | 17 | 0 |
| nested-iteration | 70 | 18 |
| sync-io | 58 | 50 |
| unbounded-query | 1 | 0 |
| bundle-weight | 1 | 1 |
| superlinear-in-loop | 0 | 0 |

The I/O rule detects recognized calls awaited directly in loops. Bounded
directory discovery and registry lookups still require successive batches
when earlier results determine which paths or packages exist. Directory
creation checks each parent before creating a child to preserve containment.

The remaining findings are visible in the raw counts.

* **50 synchronous calls and declarations.** Core's virtual Node filesystem
  accounts for 31 across `fs/index.ts`, `fs/streams.ts` and `fs/sync.ts`.
  Parcel watcher uses that filesystem in five places. WASI has 12 synchronous
  virtual filesystem operations in `files.ts` and `vfsWasi.ts`. Two are
  synchronous child process API definitions in `syncChild.ts`. Guest code
  invoking these APIs can block its worker. The launcher no longer performs
  synchronous disk reads for workspace discovery, runtime version or .NET
  bundle checks.
* **18 nested scans.** Eleven parse successive spans in
  `unparseableModules.ts` (3), `importSpecifier.ts` (1), `esm.ts` (2),
  `expand.ts` (1), `tokenize.ts` (2) and `cssModules.ts` (2). The cursor
  advances past the scanned span or the parser ends. Five process a project's
  own inputs in `dotnetProjectFile.ts`, `buildPages.ts`, `angular.ts` and
  `projects.ts` (2). Overlapping projects can still cover the same files.
  `applyPatch.ts` finds the first differing line only on failure.
  `util.ts` constructs the unmatched set once. Deep equality of distinct
  objects in unordered sets can still require pairwise comparisons.
* **One bundle warning.** `nodeBundler.ts` loads the optional server-side
  esbuild peer on demand for package transformation.
