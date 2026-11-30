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
| `strict.localhost:P` | a relay origin serving `sw.js` with the package's CSP **unmodified** (see Known deviation) |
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

## Rules the harness follows

* A failing case is recorded with its error; runtime source is never changed to make it pass. A failure of the harness itself is fixed in `validation/`.
* A skip always carries its reason (`test.skip(cond, reason)`); the reporter turns a reason-less skip into a failure.
* Specs assert observable behaviour (rendered text, computed style, bytes, status codes, requests that did or did not leave), not "does not throw".

## Known deviation: the service worker's CSP

The package serves `sw.js` with `Content-Security-Policy: default-src 'none'; connect-src 'self'`
(`previewHeaders.serviceWorkerCsp`). The worker's CDN module cache (`createCdnModuleCache`) `fetch()`es immutable package
URLs from `esm.sh`, which that `connect-src` forbids, so with the headers as shipped no package module loads in a preview.
Every harness origin except `strict.localhost` therefore serves the same CSP with the worker's CDN origins added, so the
rest of the matrix can run; the case "the shipped sw.js CSP can still load an immutable CDN module" runs against
`strict.localhost` and reports the truth.
