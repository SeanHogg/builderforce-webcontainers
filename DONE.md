# Done

Finished work for `builderforce-webcontainers`. [ROADMAP.md](ROADMAP.md) tracks only
what is still open. Release-by-release notes are in [CHANGELOG.md](CHANGELOG.md).

This file consolidates the phase reports that used to live under `docs/phase-0` …
`docs/phase-8` and `docs/w9`. The numbers below were measured when each phase
closed; nothing was estimated.

---

## ✅ RESOLVED 2026-12-17: ROADMAP items 30 and 15, W9 pointer

### 30. Browser perf measurements

Harness: Builderforce `qa-e2e` (`pnpm perf`; specs `webcontainer`, `inference`, `knowledge`).
Reference machine: Windows, 22 threads, 32 GB, headless Chromium 156. Each figure is the median of 3 runs.

**WebContainer** (`qa-e2e/perf-results/2026-12-17T18-13-52-711Z.json`, Next 14.2.15, local relay):

| Metric | Warm spare on | Warm spare off | 2026-11-30 |
|---|---|---|---|
| Boot, cold / warm | 1.5 s / 0.14 s | — | 2.1 s / 0.4 s |
| Preview ready, cold / warm | 1.5 s / 0.18 s | — | not measured |
| Next install | 6.0 s | 4.9 s | ~12 s |
| Next boot | 0.83 s | 0.78 s | 1.2 s / 2.2 s |
| Next first page | 6.2 s (5.9–7.6) | 5.9 s (5.8–8.2) | 27 s or 62 s (bimodal) |

The first page is no longer bimodal. Draining a replaced port (`swPortDrain`) and asking for
only one attach at a time removed the lost request and the 30 s preview timeout behind it.
The harness relay now vouches for its own frame-ancestor origin when serving `sw.js`
(Builderforce `qa-e2e/tests/perf/lib/localRelay.ts`). Before that fix, `sw.js` returned 403
and every WebContainer metric was skipped.

**Knowledge memory** (`qa-e2e/perf-results/2026-12-17T18-27-17-615Z.json`; embedder: synthetic
feature-hashing-256, not a neural model; 100 queries per run):

| Index @ chunks | Embed p50 / p95 | Retrieve p50 | Retrieve p95 |
|---|---|---|---|
| exact @ 1,000 | 0 / 0.1 ms | 2.15 ms | 2.91 ms |
| hnsw @ 1,000 | 0 / 0.1 ms | 1.1 ms | 1.5 ms |
| exact @ 10,000 | 0 / 0.1 ms | 10.25 ms | 14.9 ms |
| hnsw @ 10,000 | 0 / 0.1 ms | 4.15 ms | 6.8 ms |

**Inference** (`qa-e2e/perf-results/2026-12-17T18-39-51-544Z.json`; this machine's headless
Chromium has no WebGPU adapter, and headed Chrome is blocked here by an admin policy on remote debugging):

| Engine | Result |
|---|---|
| `bfi` on CPU, Bonsai 1.7B (1-bit, 248 MB) | Cold download 10.8 s; warm load 9.6 s; time to first token **498 s** (460–522 s); decode 1.79 tok/s; prefill 2.81 tok/s; peak main-thread JS heap 4.4 MB (workers excluded); prefix-KV reuse not reported by the engine |
| `bfi` on WebGPU | skipped: `webgpu_unavailable` |
| WebLLM | skipped: `webgpu_unavailable` |
| Built-in Prompt API model | skipped: not installed in this profile (its download needs a user gesture) |

The CPU path misses the ~1B targets (time to first token < 5 s, decode >= 5 tok/s) by about 100×
on time to first token. Builderforce owns that engine and those targets. The WebGPU engines still
need a machine with a GPU adapter (`BF_PERF_CHANNEL=chrome BF_PERF_HEADED=1`).

The `express` and `sveltekit` e2e tests are node vitest tests in `packages/core`, gated by
`BFWC_NETWORK=1`. Both pass, and the SvelteKit run no longer exits 1 on teardown: an async
SIGTERM handler's `ProcessExit` rejection is now settled in the event emitter and the loop.

### 15. Framework dev servers: Nuxt (declined by design)

Next.js and SvelteKit run (2026.10.9). SvelteKit's phantom start-up restarts were fixed in
2026.10.11: projects live at `/home/project` (`root`), not `/`, where chokidar recorded
`basename('/')` as a child and unwatched the project on every rescan.

Nuxt 3 does not run. It pins `oxc-parser ^0.143`, whose only WebAssembly build is the threaded
`wasm32-wasi` one (single-threaded `-wasm32-wasip1` bindings start at 0.152). That build needs
SharedArrayBuffer and therefore cross-origin isolation, which this runtime refuses to require.
Nuxt 4 fails for the same reason. Profiled 2026-11-29 (`frameworks-diag.ts nuxt-spin`): Nuxt
4.6.2 installs, then `nuxt dev` spins at 100% for 10 s inside one 12 MB WebAssembly module whose
stack bottoms out in `$wasi_thread_start` under emnapi's worker `onmessage`/`handleAfterLoad`.
That module is the threaded `@rolldown/binding-wasm32-wasi` (shared memory, wasi-threads), which
Vite 8 loads (Nuxt >= 4.5 depends on `vite ^8`, which is built on rolldown). The thread pool
waits on a futex that nothing wakes. rolldown publishes no single-threaded `wasm32-wasip1`
binding (`@rolldown/binding-wasm32-wasip1` returns 404), so there is nothing to fall back to.
Nuxt 4.0 to 4.3 (`vite ^7`, rollup and esbuild wasm) was tried too. It installs only the
threaded `oxc-parser` `-wasm32-wasi`, so it needs SharedArrayBuffer as well. The earlier leads
are not the cause: neither the Node version (20.18 vs 22) nor the top-level `oxc-parser` peer
affects the spin.

Closed under the principles "Never require cross-origin isolation" and "Decline what we cannot
run, with a reason". `nuxt` and `nuxi` are declined with `NUXT_DECLINED_REASON`
(`packages/browser/src/app/nodeProvider.ts`). Reopen only if rolldown, or the oxc-parser that
Nuxt pins, ships a single-threaded `wasm32-wasip1` build.

Next's first page took about 20–35 s before the flat-cost spawn work (W9 phase 1). It now
takes 6.2 s (item 30).

### W9, Builderforce side

This is not runtime work. It is tracked in Builderforce `docs/roadmap/GAP-REGISTER.md` (`HOST-G001`).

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

## ✅ SHIPPED 2026.10.0 – 2026.11.29 (moved from ROADMAP.md on 2026-12-17)

Release-by-release detail for later versions is in [CHANGELOG.md](CHANGELOG.md).

### Releases

- 2026.10.0: Virtual file system with versioned files and change events.
- Per-file dev server: TS/TSX/JSX via a pluggable compiler (esbuild-wasm default).
- Resolution: relative paths, extension and `index` probing, the `.js`→`.ts`
  convention, tsconfig `paths` aliases.
- Bare imports → esm.sh with version pinning and shared-dependency dedupe.
- CSS (with document-safe `url()`), JSON, `?raw`, `?url` and asset imports.
- `import.meta.env` / `.env` (`VITE_*`) and CRA `process.env.REACT_APP_*`.
- Vite, Create React App and static projects; unsupported frameworks declined with a reason.
- Service-worker transport with re-attach after worker restarts.
- Preview errors forwarded to the host page.
- 2026.10.1: documents opt into COEP (`credentialless`), so a cross-origin-isolated host can frame the preview.
- 2026.10.2: live reload — editing any file reloads every frame showing the preview (`liveReload: false` turns it off); relay mode serves the preview from its own origin, isolated from the host's session (`relayUrl`).
- 2026.10.6: the public API uses its own vocabulary, not another runtime's: `startPreviewRuntime`, `writeTree` (one `FileTree` shape: contents or a nested tree, flat paths allowed), `run()` returning a `RuntimeProcess` (`pid`, `combinedOutput`, `stdin`, `wait()`, `kill()`, `resizeTerminal()`), `onServerListening` / `onPortChange`, and the `bfsh` shell.
- 2026.10.7: `fs.rename`, `fs.entries` (with kinds), `fs.watch(…, { under })`; `exportZip` / `importZip` (download a project, or snapshot and restore it with `node_modules`); `writeTree(files, at)`; `reload()`; `onPreviewConsole` and `previewScripts` / `setPreviewScripts`; `listProcesses()`; `.npmrc` scoped registries and auth tokens.
- 2026.10.8: streaming HTTP — a virtual server's head leaves on `writeHead` and each `res.write()` reaches the preview (page → service worker `ReadableStream`) and loopback clients as its own chunk, so Server-Sent Events, long-polling and chunked progress arrive live, and a client hanging up is seen by the server; WebSockets — `upgrade` listeners get a socket over a raw connection, so `ws`/socket.io run their own framing, and preview pages get a `WebSocket` shim that tunnels virtual-server URLs over a MessageChannel to the host page; cookies from virtual servers — a per-port jar in the host stores `Set-Cookie` (Path, Max-Age/Expires, HttpOnly kept from script), sends it back on requests and handshakes, and mirrors `document.cookie` on pages those servers served.
- 2026.10.8 (also): shell control flow — `if`/`while`/`until`/`for`/`case`, functions with `local`/`return`, groups and subshells, here-documents, `test`/`[`, `read`, `shift`, `break`/`continue`, `jobs`/`wait`; `pnpm` and `yarn` front ends; `createSnapshotStore()` keeps `exportZip` snapshots in IndexedDB across reloads; `exportZip({ include })`; virtual-server pages get the same error/console bridge and host scripts as dev-server pages.
- 2026.10.9: hot updates — an edit swaps stylesheets in place and, in React apps, re-renders the changed components keeping their state (Fast Refresh through the official `react-refresh` runtime, with the module graph deciding what to re-run and when a reload is needed); Sass (`.scss`/`.sass`) and Less, in files, CSS Modules and component `<style lang>` blocks, with `@use`/`@import` resolved from the project, `node_modules` or the package CDN; real CSS Modules scoping in the dev server (`:global`, `composes`, keyframes); package stylesheets imported from JS in the preview; `child_process.fork` message channels and `worker_threads` Workers (each its own process Worker); framework dev servers as real Node processes — `next dev` serves Next.js (its WebAssembly SWC, chosen through `process.versions.webcontainer`), `vite dev` serves SvelteKit on real Vite (esbuild-wasm's Go service over binary pipes, Rollup's WebAssembly build), and `vite`/`react-scripts start` run the installed tool when the project needs its own server; installs swap native-only tools for WebAssembly twins (`esbuild-wasm`, `@rollup/wasm-node`, napi-rs `-wasm32-wasi` siblings); binary-safe pipes, per-stream `stdio` inherit, `fs.read(0)` on stdin, children killed with their parent unless `detached`, real `ref`/`unref`; `vm` contexts as the code's global; top-level await of dynamic imports; requests without a `Host` header get one.
- 2026.10.10: `node:wasi` (WASI preview1 over the process's file system and stdio — `WASI` with `getImportObject`, `start`, `initialize`, preopens, files, `proc_exit`); installs prefer a napi-rs package's single-threaded `-wasm32-wasip1` binding, falling back to `-wasm32-wasi` only when none is published at that version (also when the package lists `-wasm32-wasi` itself), so current oxc-parser releases load without shared memory.
- 2026.10.12: `process.hrtime`/`uptime`/`cpuUsage`, `console.time`, `os.uptime`, `perf_hooks` and WASI clocks read the host clock captured at load, so a program that replaces `globalThis.performance` with one built on `process.hrtime` (esbuild-wasm ≤ 0.21's Go loader, i.e. Vite 5 builds) no longer recurses until the stack overflows.
- 2026.11.0: **Angular 17–20** (standalone components, JIT) runs unmodified `ng new` projects in the instant preview and `build()`. Angular is a component-compiler registry entry chosen from the project's `@angular/core` range. Before esbuild, a source transform inlines `templateUrl`/`styleUrl(s)` (CSS, Sass, Less), adds `ctorParameters` so constructor DI works without decorator metadata (`@Inject`/`@Optional`/… honoured, `T | null` → `T`), and adds the JIT metadata for signal `input`/`model`/`output` and signal queries. Angular sources compile with legacy decorators and `useDefineForClassFields: false`, and async/await is lowered for zone.js apps. `angular.json` `browser`/`main`, `index`, `styles` (including package stylesheets), `assets` and `polyfills` map to the entry, page and static folders, while AOT/SSR options are ignored. `zone.js` (when used), global styles and `@angular/compiler` load before the entry, and `@angular/*`, `rxjs`, `tslib` and `zone.js` are pinned to one set of ranges on the CDN. In Angular apps, `console.error`'d errors and `NG0xxx` messages reach `onError` with `source` and `code`; every preview error now carries `source`. `/check` flags template arrow functions, `@angular/ssr` imports, CLI-only builders and SSR/i18n options. A tsconfig `target` is honoured but never lowered below the defaults. Production builds re-root `url()`s in inlined component styles. Analog projects are declined (they need the Vite pipeline). Tested against real Angular 20 in jsdom: render, click, DI, signal inputs/outputs, zoneless, and bootstrap errors.
- 2026.11.5: **Security Shield** (Builderforce PRD 31 §W10). **Breaking for embedders**: see the README's [Upgrading to 2026.11.5](README.md#upgrading-to-2026115). This release adds:
  - **A preview CSP by default.** The service worker stamps every response it serves, in both modes, with a Content-Security-Policy whose only external sources are the default package CDN (`https://esm.sh`, when `cdn` is unset) and `previewEgress`. Map tiles, web fonts, public APIs and any other third-party origin are blocked until listed there. The policy is added beside the app's own, never replacing it, with `X-Content-Type-Options: nosniff`, `Origin-Agent-Cluster: ?1`, and `Set-Cookie` `Domain=` narrowed to the preview's exact host. `cspReportUrl` reports violations (`report-to bfwc-csp`).
  - **Same-origin previews refused by default.** `startPreviewRuntime` throws `PreviewShieldError` (`ingress.same_origin_refused`) unless `unprotectedSameOrigin: true` is set by name, or the preview runs on its own origin (`relayUrl`). A relay on the page's own origin, or one that is not https, is refused too.
  - **One origin per application.** `previewOrigin` (`previewOriginTemplate`, `previewOriginKey`) gives each application its own relay, process Workers, service worker and storage. An application started without one is refused (`ingress.app_origin_required`) unless `sharedPreviewOrigin: 'unprotected'` opts out. `workerPolicy` puts a signed `?policy=<id>` on process Worker script URLs, and a custom `node.createWorker` is handed `{ origin, policy }`.
  - **Attach integrity.** Each attach carries a fresh nonce chained to the previous one (`ingress.attach_rejected`). The service worker takes its egress and report endpoint only from its own script URL, never from a message.
  - **Security events.** The `./security` subpath (`SecurityEvent`), `security.sink`, and `runtime.security()` (`events()`, `health()`). Request bodies over 32 MiB on loopback HTTP and `runtime.request` are answered 413 (`ingress.body_too_large`).
  - **PHP and Python.** Unmodified PDO pgsql apps reach the browser database, and Python training services run their entry points. Each application keeps its own `pip install` record.
- 2026.11.7: **App manifest + local launcher** (Builderforce PRD 31 §W11). This release adds:
  - **The manifest module.** Core `./manifest` reads and checks `builderforce.json` v1:
    - services, resources, jobs, ingress and environments, each with a `production`/`non-production` tier and a debug flag;
    - typed issues, so an invalid file is reported, never dropped;
    - cron (time-zone and DST aware), the capability matrix, per-framework tier environment variables, `diagnosticsLevel`, deep environment overrides (prototype keys refused), `toApplicationSpec` and a JSON Schema.
  - **Ingress routing.** `ApplicationSpec.ingress` routes a frontend's relative `/api/…` (and absolute `http://localhost:<n>/`) requests to the declared service in the service worker. It only ever narrows the existing origin and port policy, never widens it.
  - **Dev servers in a sub-folder.** A dev-server handoff serves its own folder (`/web`) and reverts when it ends. Only the application's frontend can claim the shared preview, and a rival handoff is refused (`ingress.handoff_conflict`). `ng serve` now hands off to the instant preview.
  - **The local launcher.** `./launcher/server` adds `createLocalLauncher` and the CLI `bfwc-launch [dir] [--env] [--trust]`:
    - it serves on 127.0.0.1 only, over HTTPS;
    - certificates come from a local certificate authority restricted to `localhost`, `.localhost` and `127.0.0.1`, issued per host through SNI;
    - the CA is added to the user trust store only after the user approves;
    - the host page reads the project through a token-gated, contained file API and live sync;
    - each application gets its own `https://<key>.localhost` origin.
  - **Shared preview headers.** `./preview-headers` is now the single owner of the preview-origin headers and CSP.
- 2026.11.9: **Integrator feedback** (items 19–27, reported after the 2026.11.5 upgrade). 2026.11.8 was tagged but never published (its release tests failed). See the README's "What's new in 2026.11.9" and "Since 2026.11.9". **Embedders must update their `sw.js` gate:** this is the first runtime that honours `csp=report-only` from the service-worker URL, so the gate must be an allowlist of query keys that refuses `csp` and duplicate keys (the launcher and the Builderforce API now do). This release adds:
  - **CDN origins in the preview CSP.** A `cdn` factory declares `origins` (`createEsmShCdnFactory({ origin })` for esm.sh mirrors); they are validated and added to the egress, and a CDN without usable origins warns once per runtime instead of producing a blank page. Egress is exactly own origin + CDN origins + `previewEgress`.
  - **CSP violations in the host page.** `runtime.onCspViolation` reports directive and blocked origin only (never a path), deduped and capped in the page and again in the host. `previewCspMode: 'report-only'` for migrations.
  - **`runtime.diagnostics()`** and **`app.diagnostics()`**: phase timings, CDN and per-origin request totals, the slowest requests, recent violations, cold/warm cache, what could not be measured, and per-service state with the last log lines. Registration failures of `sw.js` name the configuration the gate may have refused.
  - **Laravel's `php artisan serve`** runs (it spawned `php -S` through `proc_open`, which php-wasm lacks — the cause of a blank Angular + Laravel preview). Laravel's semantics: global options, `host:port`, `SERVER_HOST`/`SERVER_PORT` from the environment or `.env`, `public/` docroot, Laravel's `server.php` router when installed.
  - **Output ends before state changes.** A process's output (`combinedOutput`, `app.logs(id)`) always delivers its last line before the service becomes ready, stopped or failed, on stop, restart and dispose too; a provider that never closes its stream is bounded by `stopTimeoutMs` with a logged note. Trailing bytes of an incomplete UTF-8 sequence are no longer dropped.
  - **A tested full-stack example.** Vite + React front end, a Laravel-style API (`composer install` → `artisan migrate` → `artisan serve`) and PGlite through `startApplicationRuntime`, with `/api` ingress; walkthrough in the README.
  - **Manifest command lines, Copy diagnostics, broader redaction.** A manifest `command` (and a job's `run.command`) is split into program and arguments; a line that needs a shell runs as `bfsh -c <line>` for a node service on the browser target and is a typed issue elsewhere (new codes `shell-command-unsupported`, `shell-command-with-args`, `command-backslash`); the node decline list sees inside shell lines. The launcher page gains "Copy diagnostics" (a redacted launch report), and `scrubCredentials` catches any `*_TOKEN`/`*_PASSWORD`/`*_KEY`-style key, quoted JSON keys and `Authorization` headers of any scheme.
  - **Docs.** The 2026.11.5 entry and upgrade guide, `attribution: false` as the one supported badge switch, the .NET bundle from npm (`@seanhogg/builderforce-webcontainers-dotnet`), and an "Assets fetched at runtime" table. Service failures surface through `app.onStateChange` / `app.onError` / `ApplicationStartError`, not a blank frame.
- 2026.11.10: **Launcher previews.** Imports are rewritten under a CSP without `'unsafe-eval'` (es-module-lexer decodes specifiers with `eval`), so a launcher preview no longer stays blank; a preview opened in its own tab goes through the launcher page's `/preview`, framed in the partition its service worker lives in.
- 2026.11.11: **The manifest in `.builderforce/` (item 28) and launcher hardening.** This release adds:
  - `.builderforce/builderforce.json` is canonical. A root `builderforce.json` or `bfwc.app.json` is read as a fallback, never written, and the launcher page shows a notice to move it (`legacyManifestLocation`). A manifest whose real path leaves the project (a symlinked `.builderforce`) is refused and never read (`manifestOutsideProject`); a `.builderforce` that is a file, or a manifest path that is a directory, counts as missing.
  - `paths` (`logs`, `diagnostics`, `methodology`) are validated: an empty or absolute path, a `..` segment or an unknown key is an `invalid-path` / `invalid-value` warning, and `parseManifest` leaves it out so the default applies.
  - The launcher header names the project after its directory (`LaunchInfo.projectDir`), never `.builderforce`.
  - A link from outside the browser (mail, chat) opens only a preview ROOT through `/preview`; a deeper path or a query is refused, so it cannot drive a request into the running app. The report token is compared in constant time with the launch token's helper.
  - String-literal export names are decoded without `eval` too.
- 2026.11.12: **Launcher: preview any service, and a Running / All filter.** Clicking a service that serves HTTP (not a database, not a port-less one-off) shows it in the preview pane; the heading and "Open in new tab" follow it, and the choice is held through a restart or a crash the runtime will recover from, falling back to the frontend with a notice only when the service stops for good. The Services panel shows **Running** by default — finished setup steps (`install-web`, `install-api`) are under **All (n)** — and a failed service is never hidden. 11 new `LauncherLabels` keys (`servicesFilter*`, `servicesHidden`, `servicesShowAll`, `noRunningServices`, `preview*`).
- 2026.11.24: **Autonomous agents inside the environment** (Builderforce PRD 31 §W12, phases 1–6). Manifest v1 takes `capabilities` and `agents`, declared by role or workload and never by model id (`agent-model-id`); a declaration above a `capabilities.agents` ceiling is a `policy-widening` error. `/agents` adds `createEnvironmentToolPort` (the `env.*` tools, allowlisted, idempotency-keyed and path- and service-checked), `createRuntimeAgents` (`runtime.agents.list|start|steer|cancel|status`), `createAgentsCapability` and `createChildRuntimes`, so an environment can run inside an environment with policies that only narrow its parent's. `/recovery` adds `createEnvironmentRecovery` and a one-holder runtime lease, restoring files, databases and services after a tab dies; agent runs resume from checkpoints at tool-result boundaries and never repeat a side effect. `/app` adds `createJobScheduler` for `jobs` and cron agent triggers. Tested: core 598 passed, browser 978 passed, both typecheck clean.
- 2026.11.25 — **Stable application identity (W10).** The manifest name reaches
  `ApplicationSpec` and, together with the project ID, identifies the running
  application. Different names distinguish applications with identical services.
  See the [release notes](CHANGELOG.md#whats-new-in-20261125).
- 2026.11.27 — **Host-delivered AI for services.** Backend `ai` resources get
  `AI_BASE_URL` from an owner-only gateway port served by
  `startApplicationRuntime` through a `hostRelay`. The local launcher relays
  models at a token-gated `/__bf/ai`, and takes `frameAncestors` and
  `ignoredDirs`. See the [release notes](CHANGELOG.md#whats-new-in-20261127).
- 2026.11.29 — **Code-scanner port, AI gateway lifecycle and state policy.** `security.scanner`
  (`CodeScanner`) vets installs, written files and spawns, with the shield reasons
  `code.blocked` and `code.scan_incomplete`. The AI gateway closes on `stop()`, and a
  child's relay can only narrow (`narrowHostRelay`, `aiCeiling`). `capabilities.state`
  sets how each kind of environment state persists. See the
  [release notes](CHANGELOG.md#whats-new-in-20261129).

### 2026.10.3

- **Process isolation in relay mode.** Process workers (node, npm, the shell) start inside the relay frame, on the preview origin, from `process-worker.js`, so the code a project runs never shares the host's storage or session.
- **Vue and Svelte.** `.vue` (`@vue/compiler-sfc`, `<script setup>`, scoped styles)
  and `.svelte` (Svelte 5, and Svelte 4 without TS) compiled by the official
  compilers, loaded from a CDN on first use and pinned to the project's range.
  Vite + Vue and Vite + Svelte projects are accepted; Nuxt and SvelteKit are still
  declined.
- **Production build.** `runtime.build()` / core `buildProject()`: bundled,
  minified, content-hashed static site with extracted CSS, scoped CSS Modules,
  hashed assets, `public/` copied and production env inlined; packages stay on
  esm.sh (pinned, deduped). `Bundler` port with an esbuild adapter.
- **Type-checking.** `createChecker()` (`/check`): TypeScript in a Web Worker over
  the project's tsconfig (references, package `extends`), dependency types from
  esm.sh cached in Cache Storage, diagnostics as plain data.
- Root tsconfigs that only hold `references` (current Vite templates) now supply
  `paths` aliases from `tsconfig.app.json`.
- **`npm install` into the VFS.** Core `installPackages()`: semver resolution
  (own resolver), abbreviated packuments, npm-style hoisting with nesting on
  conflict, `npm:` aliases, peer and optional dependencies (native binaries for
  other platforms skipped), integrity checks, `node_modules/.bin`, lockfile v3
  written and reused (no metadata requests when it is current), `npm ci`.
  Tarballs cached in Cache Storage in the browser. Install scripts are skipped.
- **Node runtime.** `runtime.run('node', …)` runs Node programs, one Web Worker
  per process (a busy loop cannot freeze the page; `kill` terminates it).
  CommonJS and ES modules over the VFS with Node resolution (`exports`/`imports`
  conditions, `type: module`, `require.cache`), and shims for fs (+promises,
  streams, watch), path, events, buffer, util, process, os, url, querystring,
  string_decoder, timers, stream, assert, crypto (hashes/HMAC/random/pbkdf2),
  zlib, child_process, http/https, readline and the small modules. Servers listen
  on virtual ports, answered through the preview service worker at
  `/__bfwc/<id>/__port/<port>/` (`onServerListening`); localhost requests between
  processes are routed in-runtime; other `fetch`/`http.request` go to the network.
  Express installs from npm and serves (network e2e test).
- **Shell.** `run('bfsh', { terminal })` for xterm.js: line editing, history,
  completion, Ctrl-C/Ctrl-D; quotes, `$VAR`/`${VAR:-x}`, `$(…)`, globs, `&&`
  `||` `;` `&`, pipes, redirects; coreutils; `npm install|ci|run|start|test`,
  `npx`; `vite`/`react-scripts start` hand off to the in-browser dev server.

### Full-stack applications (PRD 31 §W9, 2026.11.1–2026.11.5)

Builderforce PRD 31 §W9 runs a frontend, an API and a Postgres database as one
application. Its phases shipped in 2026.11.1–2026.11.5:
- **0–1:** flat-cost spawns (below).
- **2–4:** `startApplicationRuntime(spec)` on `./app`; `net.createConnection` to
  virtual TCP; PGlite on the host origin behind a Postgres wire gateway, so
  unmodified `pg` and Drizzle work.
- **6a–6d:** Python (Pyodide), PHP (php-wasm), .NET (browser-wasm + Roslyn) and
  Rust (prebuilt `wasm32-wasip1`; an in-browser `rustc` needs SharedArrayBuffer
  and is refused).
- **7:** `type: 'training'` Python services on `@webdit/torch`.

### Local AI inference moved to its owners (completed)

The phase 0–8 modules (below) duplicated code that other packages already own.
Each responsibility now has one owner:

| Responsibility | Owner | State |
|---|---|---|
| Knowledge memory, dense/HNSW index, BM25, hybrid fusion, decay, context assembly, token estimate, IndexedDB helper | `@seanhogg/builderforce-memory` (`./knowledge-memory`, `./retrieval`, `./rag`, `./tokens`, `./idb`) | Published in 2026.10.93. `memoryIntegration/` and `shared/{idb,tokens}` are deleted here. |
| Device probes (WASM/SIMD, WebGPU, WebNN, memory, isolation) | `@seanhogg/builderforce-memory-engine/device` | Published in 2026.10.67. `shared/hardwareProbe`, `residency/envProbe` and `inference/capabilities` are deleted. |
| Engine drivers, inference worker, KV prefix cache, adaptive controller, learner | Builderforce `brain-embedded` (page engines and `execution/`) | Moved and wired in front of the live engines. `inference/`, `kvcache/`, `adaptive/` and `learning/` are deleted; `modelCache.ts` is gone too (item 34 above). |
| Model-weight store, push stream, runtime kinds, device-memory fit | `@seanhogg/builderforce-local-inference` (made public) | Published; `packages/browser` depends on `^2026.11.4` and imports `./model-store` and the weight estimate from it. |

The old items 31 (a real engine), 32 (KV cache in front of real decode) and 33
(an ANN index) are covered by these moves.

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
