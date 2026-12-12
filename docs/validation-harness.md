# Validation harness

A real-browser check of BuilderForce WebContainers, run from this repo's own build. One command, one report.

```sh
pnpm install
pnpm validate                     # build, then every spec (Chromium, headless)
pnpm validate --no-build          # reuse the last build
pnpm validate 05-node             # a spec file (any `playwright test` argument works: -g "Shell", --workers=1)
BFWC_VALIDATE_DEBUG=1 pnpm validate --no-build -g "Vue"    # print the page's console, errors, failed requests
node validation/scripts/build.mjs --page-only               # rebuild only the harness host page after editing validation/page/
```

Output: `validation/validation-report.json` and `validation/validation-report.md` (capability, case, pass/fail/skip,
duration, the error text of every failure, the reason of every skip, and the build diagnostics).
One-time: `npx playwright install chromium`.

## What it builds and serves

`validation/scripts/build.mjs` runs what the browser package needs: `tsc` for core and browser (for its emit: type errors
elsewhere in the tree are recorded in the report, not fatal), `scripts/build-sw.mjs` (the service worker, relay page and
process Workers: `dist/assets.js`), `scripts/build-launcher.mjs` (the launcher page) and the harness host page
(`validation/page/harness.ts`, the package's entry points on `window.bf`, bundled with esbuild). Where the installed
`@seanhogg/builderforce-memory` predates its `./idb` export that HEAD imports, the build maps that import to the file the
package ships and says so in the report.

`validation/server/harnessServer.mjs` serves ONE https port, origins told apart by `Host`/SNI, certificates issued by the
launcher's own local CA code (a throwaway CA per run; the browser is told to accept it). It never touches the deployed
preview.builderforce.ai.

| Origin | Role |
|---|---|
| `localhost:P` | **non-isolated host**: relay mode, the shielded path |
| `iso.localhost:P` | **isolated host**: `COOP: same-origin` + `COEP: require-corp`, same-origin mode (so `SharedArrayBuffer`/`Atomics.wait` work) |
| `127.0.0.1:P` | the shared relay origin (`relay.html`, `sw.js`, process Workers, with the package's own `previewHeaders`) |
| `<32 hex>.localhost:P` | one origin per application (`previewOrigin`) |
| `strict.localhost:P` | a relay origin serving `sw.js` with the package's CSP **unmodified** |
| `pkg.localhost:P` | TLS front for the real `bfwc-package-proxy` CLI (spawned by the harness) |
| `blocked.localhost:P` | a "third party" the preview CSP must refuse; counts the requests it receives |

Playwright specs drive the host page with `page.evaluate` through `validation/lib/harness.ts` (`Runtime`, a typed wrapper
over `window.bf`). Fixtures live in `validation/fixtures/` with exact package versions; the Angular tree is the `ng new`
shape of `packages/core/tests/angularRuntime.test.ts` (a), the SvelteKit tree that of `packages/core/tests/e2e/sveltekit.test.ts`
(the previously skipped, network-gated e2e), and the Wasm module of the `node:wasi` case that of `packages/core/tests/node/builtins.test.ts`.
Network to registry.npmjs.org, esm.sh and cdn.jsdelivr.net (the runtime's own default CDNs for esbuild-wasm, TypeScript, ESLint,
Pyodide, php-wasm) is used.

## Coverage (one spec file per area)

1. `01-preview` Vite+React, Vue, Svelte 5, Angular 20, CRA, static render; Fast Refresh keeps state; CSS/Sass/CSS Modules hot-swap; `.env`/`import.meta.env`; unsupported framework declined with a reason.
2. `02-build` `runtime.build()`: hashed output, extracted CSS, multi-page `rollupOptions.input`, Svelte rune modules, a built site that runs.
3. `03-check` TS error at line and column; `.vue`/`.svelte` script errors; `lint: true`.
4. `04-packages` `npm install` + lockfile reuse; `npm ci`; offline cache (CDN blocked, zero CDN requests); `bfwc-package-proxy`; `--no-ignore-scripts`; `NativeAddonError`.
5. `05-node` http through the preview; SSE streaming live; WebSocket server + `ws`/global clients; cookies; `fork`/`worker_threads`; `execSync` on isolated vs non-isolated; `node:wasi`; ESM cycles; `kill` of a busy loop.
6. `06-shell` bfsh pipes, redirects, control flow, functions, here-docs, `$(( ))`, `jobs`/`fg`/`bg`.
7. `07-frameworks` `next dev` (warm spare on/off, first-page time), SvelteKit via `vite dev`, Nuxt on the isolated host (skipped with its reason while the node provider still declines `nuxt`).
8. `08-fullstack` `startApplicationRuntime`: Vite+React, Node API on `pg`, PGlite, `/api` ingress; Python (Pyodide) ASGI; PHP `artisan serve`; Rust `wasmtime run`; .NET (skipped without its bundle).
9. `09-shield` CSP blocks an unlisted origin + `onCspViolation`; `PreviewShieldError`; `previewOrigin` per app; 413 over 32 MiB; the shipped `sw.js` CSP probe.
10. `10-files` `exportZip`/`importZip`, `createSnapshotStore` across a reload, `fs.watch`.
11. `11-launcher` manifest setup + `/api` proxy in the browser, `startPage`, egress validation, static fallback, `/__bf/report` token, `--lan` token.
12. `12-agents-recovery` `createEnvironmentToolPort` allowlist, `createEnvironmentRecovery` across a reload, `createJobScheduler`.
13. `13-scenarios` one test per project folder found under `BFWC_SCENARIOS` (the starter kits or any folder), launched on this build and judged from the environment channel; skipped, with its reason, when `BFWC_SCENARIOS` is not set.

## Scenarios and the dev console

The loop for validating a real project on THIS repo's own build, with no npm publish and no VSIX bump: edit the runtime, `pnpm dev`, `launch <scenario>`, `rebuild`, repeat.

A **scenario** is a project folder. Point the harness at them with `BFWC_SCENARIOS` (a list of folders separated by `path.delimiter`, `;` on Windows and `:` elsewhere) or `--scenarios <dir>` (repeatable). Under each folder, discovery is:

1. `scenarios.json` when present (the index below); else
2. the folder itself when it is a project; else
3. every immediate subfolder that holds `.builderforce/builderforce.json` (or a legacy root `builderforce.json`), named after the folder.

Scenarios are sorted by name; the same name from two folders is an error. A malformed index throws an error that names the file and the problem.

`scenarios.json` is the contract the Builderforce `kits:export` script writes: an array of

```json
{ "name": "react-api", "label": "React + API", "dir": "kits/react-api", "environment": "browser", "expect": { "services": ["api", "web"] } }
```

`name` and `dir` (relative to the index file, or absolute) are required and `dir` must exist; `label`, `environment` (the manifest environment to run) and `expect.services` (service ids that must exist in the environment) are optional.

**Verdict.** A launch is judged only from `launcher.environment` (`view()`, `onChange`, `logs()`), never from the launcher page's DOM. It waits until every service is terminal: `ready`/`running` (or a one-off that finished) is up; `failed` or an unfinished `stopped` is a failure. A service still starting at the timeout (600 s, `BFWC_SCENARIO_TIMEOUT_MS` in the console), a missing `expect.services` id, or no frame from the page at all is a failure. A failure lists each service with its state and reason and the last 40 log lines of the failing services.

**`pnpm validate`** runs the scenarios as `13-scenarios` (parallel, `BFWC_VALIDATE_WORKERS` workers, default 3).

**`pnpm dev [--no-build] [--scenarios <dir>]`** builds (`validation/scripts/build.mjs`, skipped with `--no-build`), then opens a headed Chromium (the console's Chromium ignores certificate errors, so it opens any launch; the launcher's certificate is signed by the persistent local CA by default, see "Which CA") and a `bfwc>` prompt. Every command is typed with or without a leading slash (`/launch react-api` is `launch react-api`), `/help` lists them, and an unknown command points at `/help`:

| Command | What it does |
|---|---|
| `list` | the discovered scenarios (name, dir, environment) |
| `launch <name\|path> [env]` | start it and open it in the browser; one launch at a time (a new one closes the current). Each service state change prints one line |
| `status` | service, state, port, url, restarts |
| `logs [service] [n]` | tail of `environment.logs()` |
| `restart <svc>`, `stop <svc>`, `start <svc>`, `stopall` | control the services through `launcher.environment` |
| `check <name\|all>` | run to a verdict in a fresh page, print a pass/fail table, write `validation/.results/scenarios-<timestamp>.json` |
| `rebuild [--page-only]` | rerun the build, reload the built launcher module and the core runtime it imports (`packages/browser/dist` and `packages/core/dist`: a fresh import graph for both), relaunch the active scenario |
| `url` | the launcher URL with its `#token=` |
| `open [external]` | open the active launcher URL in the system browser (`rundll32 url.dll,FileProtocolHandler` / `open` / `xdg-open`, the URL passed as one argument); needs the CA trusted (below) |
| `trust` | trust the persistent launcher CA for the current user: runs the launcher's platform check, says so if already trusted, otherwise prints the exact command, asks y/N through the console prompt and runs it only on `y`; on Linux it prints the manual instructions |
| `clear` (or `cls`) `[--history]` | clear the screen and scrollback and redraw the prompt; the launcher and its state are untouched; `--history` also forgets the typed lines |
| `help` (or `?`), `quit` | the list (generated from the command table); close the launcher and the browser |

**Which CA.** The console launches with the user's persistent local CA (`~/.builderforce/launcher-ca`, the one the VSIX's `/launch` and `bfwc-launch` use), so the printed `https://localhost:<port>/#token=…` opens in VS Code's integrated browser or any normal browser once that CA is trusted: run `/trust` once (after `/launch` the console hints at it while the CA is not trusted; the console's own Chromium works either way). The persistent store is never deleted. `pnpm dev --throwaway-ca` restores the old behaviour (a temp CA per launch, deleted on close; only the console's own Chromium gets through). The Playwright specs and `check` always use a throwaway CA.

**Unknown names.** `launch` and `check` with a name that is neither a scenario nor a folder suggest the closest scenario names (`launch growth-workers` answers `Did you mean "growth-workforce"?`); with no scenarios loaded the message says how to load the kits: `pnpm kits:dev` in `Builderforce.ai/packages/ide-templates`, or `--scenarios <dir>`.

**Non-interactive.** `pnpm dev check all --scenarios <dir>` (any command on the line) runs headless and exits: `0` when every scenario passes, `1` when one fails or the command errors, `2` for bad arguments (or a Node too old for the console), `130` when interrupted with Ctrl+C (the first Ctrl+C closes the running scenario's launcher, page and browser; a second one exits at once). Builderforce's `kits:validate` calls this.

The console is TypeScript, bundled by the esbuild the harness build already uses into `validation/.build/dev-main.mjs`; `validation/dev/cacheBustHooks.mjs` makes `rebuild` load fresh code (registered with `module.registerHooks()`, falling back to `module.register()` on Node older than 22.15, so `pnpm dev` prints no DEP0205 warning). The console needs Node >= 20.6 (`module.register`) and prefers Node >= 22.15 (`module.registerHooks`, in-thread and warning-free). `pnpm dev` exits 2 with "pnpm dev needs Node >= 20.6" when the Node has neither hook API. `pnpm test:validation` runs on vitest 5 / Vite 8, which need a modern Node (check the versions' `engines`; use the repo's current LTS). Its unit tests (`pnpm test:validation`) cover discovery, the verdict and command dispatch without a browser.

## Rules the harness follows

* A failing case is recorded with its error; runtime source is never changed to make it pass. A failure of the harness itself is fixed in `validation/`.
* A skip always carries its reason (`test.skip(cond, reason)`); the reporter turns a reason-less skip into a failure.
* Specs assert observable behaviour (rendered text, computed style, bytes, status codes, requests that did or did not leave), not "does not throw".

## The service worker's CSP

The package serves `sw.js` with `connect-src 'self'` plus the egress its own script URL carries (`previewHeaders.serviceWorker(egress)`,
the same list the preview CSP is built from), so the worker's CDN module cache can `fetch()` `esm.sh`. Every harness origin serves
the shipped header; `strict.localhost` keeps its own case as the regression check.
