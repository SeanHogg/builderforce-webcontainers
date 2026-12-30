# BuilderForce Runtime

**Run apps, servers, and autonomous AI agents entirely in the browser. MIT, no COOP/COEP, no session cap.**

[![npm: builderforce-webcontainers](https://img.shields.io/npm/v/@seanhogg/builderforce-webcontainers?label=%40seanhogg%2Fbuilderforce-webcontainers)](https://www.npmjs.com/package/@seanhogg/builderforce-webcontainers)
[![npm: builderforce-webcontainers-core](https://img.shields.io/npm/v/@seanhogg/builderforce-webcontainers-core?label=%40seanhogg%2Fbuilderforce-webcontainers-core)](https://www.npmjs.com/package/@seanhogg/builderforce-webcontainers-core)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-green.svg)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/SeanHogg/builderforce-webcontainers?style=social)](https://github.com/SeanHogg/builderforce-webcontainers)

> Part of [Builderforce open source](https://builderforce.ai/open-source): the MIT projects Builderforce.ai is built on. · [Changelog](CHANGELOG.md) · [Roadmap](ROADMAP.md)

Hand it a project as files. It serves a live preview in an iframe, with
TypeScript, JSX, CSS, JSON and npm packages working as they do under Vite. It runs
Node programs and servers too, and now the AI agents that work on the project, all
in the user's browser tab. It is the runtime behind [BuilderForce.ai](https://builderforce.ai)'s
canvas previews, and it is built to be forked.

| Package | What it is |
|---|---|
| [`@seanhogg/builderforce-webcontainers-core`](packages/core) | The runtime-agnostic half, testable in Node: virtual file system, dev server, module resolution, production build, npm installer, process kernel, app manifest, application and environment view, and the capability and agent contracts |
| [`@seanhogg/builderforce-webcontainers`](packages/browser) | The browser runtime: previews in an iframe through a service worker, Node processes and a shell, multi-service applications (Node, Python, PHP, .NET, Rust, Workers), databases, agents, recovery and the local launcher. Compiles with esbuild-wasm. |
| [`@seanhogg/builderforce-linux-image`](packages/linux-image) | The Linux kernel and tools that containers start from. Needed only for [containers](#containers). |
| [`@seanhogg/builderforce-webcontainers-dotnet`](packages/browser/README.md#net) | The .NET runtime files (one runtime per supported major) a host serves so `dotnet` services can run. Needed only for .NET apps. |

## Where this fits

Part of BuilderForce's **Idea → Make → Run → Measure → Reach** method ([definitions](https://github.com/SeanHogg/Builderforce.ai/blob/main/docs/specs/README.md)). This repo serves **Make** and **Run** as the foundational execution environment: one execution contract that browser, IDE, desktop and cloud hosts adapt to.

- **Runtimes:** Node, Python, PHP, .NET, Rust and Cloudflare Workers (`runtime: 'workers'`, see [the browser README](packages/browser/README.md#cloudflare-workers)).
- **Manifest:** `builderforce.json` declares the application, its services and its capabilities.
- **Security Shield tier:** ingress and egress policy and isolation, enforced before a preview boots.
- **Marketing page:** [builderforce.ai/features/web-containers](https://builderforce.ai/features/web-containers).

## Why teams pick it

- **Free for commercial use, with no session cap.** MIT: fork it, ship it, sell it. There is no monthly API-session quota to plan around.
- **Your embeds keep working.** No cross-origin isolation (COOP/COEP) is required, so third-party scripts and embeds keep working.
- **Agents with MCP tools, in a sandbox.** Declare agents by role and give each one an allowlist of tools, and they run inside the environment. A tool off the list is refused with a typed error.
- **A full stack in a tab.** Node, `npm install` from the real registry, a shell, Python, PHP, .NET and Postgres all run in the page.
- **Ship-ready output in the page.** `runtime.build()` produces a production build and `createChecker()` type-checks, with no server round-trip.
- **Secure by default.** The Security Shield refuses unsafe preview setups before they boot, and relay mode isolates untrusted code on its own origin.

## What it does

Entry points are subpaths of `@seanhogg/builderforce-webcontainers`; `.` is the package root.

| Capability | Entry point | Read more |
|---|---|---|
| Instant preview with hot updates: Vite (React, Vue, Svelte), Create React App, Angular 17–20, static sites | `.` | [Quick start](#quick-start) · [Angular](packages/browser/README.md#angular) |
| Production build in the page | `runtime.build()` | [Building for deployment](#building-for-deployment) |
| Type-check, with optional ESLint | `./check` | [Type-checking](#type-checking) |
| Node programs and servers, npm / pnpm / yarn installs, the `bfsh` shell | `runtime.run()` | [Node.js, npm and a terminal](#nodejs-npm-and-a-terminal) |
| Multi-service applications in Node, Python, PHP, .NET, Rust and Workers | `./app` | [Applications](packages/browser/README.md#applications-the-app-subpath) |
| Linux containers from public images or a Dockerfile, without Docker | `./containers`, `./launcher/server` | [Containers](#containers) |
| Postgres (PGlite, with pgvector), Valkey and S3-style storage | `./app` | [Databases](packages/browser/README.md#databases-pglite) · [State and persistence](#state-and-persistence) |
| The environment view: services, topology and diagnostics as plain data | `./app` | [The environment view](packages/browser/README.md#the-environment-view-appview) |
| Agents, workforce and child runtimes | `./agents` | [Autonomous agents](#autonomous-agents-inside-the-environment) |
| Checkpoint and resume | `./recovery` | [Recovery](packages/browser/README.md#recovery-the-recovery-subpath) |
| Security events and origin isolation | `./security`, `./preview-headers` | [Security events](#security-events-securitysink) · [Relay mode](#isolating-the-preview-relay-mode) |
| Run a local project from the command line | `./launcher/server`, `bfwc-launch` | [Local launcher](packages/browser/README.md#local-launcher-launcherserver-bfwc-launch) |
| Self-hosted package proxy | `./package-proxy/server`, `bfwc-package-proxy` | [Package proxy](packages/browser/README.md#self-hosted-package-proxy) |

Every subpath is listed in the [browser README](packages/browser/README.md#what-is-in-the-package).
Release history: [CHANGELOG.md](CHANGELOG.md).

## Autonomous agents inside the environment

Declare agents in the project's `.builderforce/builderforce.json`, and they run
inside the environment, next to the code, processes and services they work on.

- **Declared by role, never by model.** Each entry under `agents` names a `role`
  (or a `workload`). The host's model router picks the model, so a declaration
  that names a model id is refused (`agent-model-id`).
- **Policies only narrow.** `capabilities.agents` sets the environment's ceilings
  (`maxAgents`, `maxDepth`, `maxChildren`, `tools`, `budget`). A declaration
  above a ceiling is refused, never quietly clamped.
- **Allowlisted tools.** An agent gets the MCP tools from your catalog that are
  on its allowlist, plus the environment's own `env.*` tools
  (`env.fs.read|write|list`, `env.run`, `env.preview.fetch`,
  `env.services.status`) through one `EnvironmentToolPort`. Paths stay inside the
  project, and a fetch reaches only the environment's own services. Every
  policy refusal returns a typed result and is reported to the Shield. The
  Builderforce web host calls the bound environment port through in-process MCP.
- **Hosted through one port.** `AgentHostPort` (`start`, `steer`, `cancel`,
  `events`) connects the runtime to the agent loop you run. The
  `runtime.agents.*` tools (`createRuntimeAgents`) list, start, steer and cancel
  runs, and report their status.
- **Triggers.** Runs start manually, on a cron schedule with a time zone, or on
  a service event. `createJobScheduler` fires them under the runtime lease, so
  two tabs never both fire.
- **Checkpoint, resume, no repeats.** Mutating calls carry an idempotency key.
  After a crash, `createEnvironmentRecovery` restores the state its host
  registered (files, databases, services) in order. A run then continues from
  its next step without repeating a side effect. What is kept, and when, is in
  [State and persistence](#state-and-persistence).
- **An environment inside an environment.** `createChildRuntimes` starts child
  runtimes that inherit the parent's limits and can only narrow them. A child's
  failure does not fail its parent.

```json
{
  "capabilities": {
    "agents": {
      "maxAgents": 3,
      "tools": ["env.fs.read", "env.fs.write", "env.run", "env.services.status"],
      "budget": { "tokens": 200000 }
    }
  },
  "agents": {
    "coordinator": { "role": "coordinator", "triggers": [{ "manual": true }] },
    "developer": {
      "role": "developer",
      "instructions": "agents/developer.md",
      "tools": ["env.fs.read", "env.fs.write", "env.run"],
      "triggers": [{ "cron": "0 3 * * *", "timezone": "UTC" }],
      "budget": { "tokens": 100000 }
    },
    "tester": {
      "workload": "test",
      "memory": "tests",
      "tools": ["env.services.status"],
      "triggers": [{ "service": "api", "event": "deployed" }]
    }
  }
}
```

*(This is the `agents` part of the core test fixture `packages/core/tests/manifest/agentFixtures.ts`.)*

```mermaid
flowchart LR
  T["Trigger<br/>manual · cron · service event"] --> A["Agent<br/>declared by role"]
  A --> G{"On the allowlist?"}
  G -- "no" --> R["Typed refusal<br/>+ Shield event"]
  G -- "MCP tool" --> M["Your MCP catalog"]
  G -- "env.* tool" --> E["EnvironmentToolPort"]
  E --> ENV["Environment<br/>files · processes · services"]
  ENV --> C["Child runtime<br/>narrower limits"]
```

Import these from three subpaths. `@seanhogg/builderforce-webcontainers/agents`
has the tool port, the `runtime.agents.*` tools, `createAgentsCapability` and
`createChildRuntimes`. `/app` has `createJobScheduler`, and `/recovery` has
`createEnvironmentRecovery`. Preview-only apps never load any of it.

## Use cases

| Who | What they build on it |
|---|---|
| AI app builders | A live, editable preview of the app the model is generating, with its backend running beside it |
| Coding-agent sandboxes | Agents that edit files, run the tests and check services inside a scoped environment, with typed refusals for anything off their allowlist |
| Interactive docs and tutorials | Runnable examples that install real npm packages and start real servers, with nothing to host |
| Internal-tool platforms | A full-stack app (frontend, API and Postgres) that starts in the user's tab |
| Education | A whole class running Node, Python or PHP projects in the browser, with no machines to provision |

## Quick start

```ts
import { startPreviewRuntime } from '@seanhogg/builderforce-webcontainers';

// 1. Serve node_modules/@seanhogg/builderforce-webcontainers/dist/sw.js at /__bfwc/sw.js
// 2. Start, write files, preview:
const runtime = await startPreviewRuntime({ serviceWorkerUrl: '/__bfwc/sw.js', unprotectedSameOrigin: true, id: 'my-project' });
runtime.writeTree({
  'package.json': JSON.stringify({ dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' } }),
  'index.html': '<div id="root"></div><script type="module" src="/src/main.tsx"></script>',
  'src/main.tsx': `import { createRoot } from 'react-dom/client';
createRoot(document.getElementById('root')!).render(<h1>Hello</h1>);`,
});

if (runtime.profile().supported) iframe.src = runtime.url;
runtime.onError((e) => console.warn('preview crashed:', e.message));

// Edits reach every open preview: styles swap in place, React components
// re-render keeping their state (Fast Refresh), anything else reloads.
runtime.fs.writeFile('/src/main.tsx', '...');
```

Requirements: a secure context (https or localhost) for the service worker. That
is all. `unprotectedSameOrigin: true` is required for this mode: the Security
Shield refuses to boot a preview on your page's own origin otherwise
(`PreviewShieldError`, reason `ingress.same_origin_refused`). For anything but
code your own user wrote, use [relay mode](#isolating-the-preview-relay-mode).


## Performance

Recorded results, not guarantees: they depend on the machine, the browser and the
network. They predate release 2026.11.76. The full records are in [DONE.md](DONE.md).

**In a real browser.** Recorded 2026-12-17 in headless Chromium 156 on Windows
(22 threads, 32 GB), Next.js 14.2.15, median of 3 runs, warm spare worker on.

| Measure | Result |
|---|---|
| Runtime boot, cold / warm | 1.5 s / 0.14 s |
| Preview ready, cold / warm | 1.5 s / 0.18 s |
| Next.js install | 6.0 s |
| Next.js boot | 0.83 s |
| Next.js first page | 6.2 s (range 5.9–7.6 s) |

**Runtime overhead.** Recorded 2026-11-29 on an AMD Ryzen 7 7735HS (Windows 11,
Node 26.13), median of 7 runs, warm spare worker on unless stated. These scripts run
in Node with a stand-in for the browser's Worker, so they **exclude real browser
thread start-up**.

| Measure | Result |
|---|---|
| First process start with 100 / 1,000 / 10,000 files | 7.4 / 23.4 / 263.8 ms |
| Repeat process start, same sizes | 0.66 / 0.39 / 0.43 ms |
| Repeat process start without the warm spare, same sizes | 3.05 / 19.32 / 198.85 ms |
| Page to server, 2 B / 1 MB GET | 0.84 / 2.60 ms |
| First chunk of a streamed response | 0.32 ms |
| WebSocket connect | 0.88 ms |
| WebSocket round trip, 16 B / 64 KB | 0.18 / 5.67 ms |
| 1 / 4 / 16 processes started together, all answered | 3.82 / 7.95 / 21.90 ms |

To run the overhead scripts yourself, see
[scripts/benchmark/README.md](scripts/benchmark/README.md). To measure your own
project, use [`diagnostics()`](packages/browser/README.md#diagnostics).

## How it compares

**BuilderForce Runtime wins 7 of the 10 comparisons below, and both products cover the other 3.**

| | BuilderForce Runtime | StackBlitz WebContainers | Winner |
|---|---|---|---|
| Licence | MIT. Fork it, ship it, sell it. A small badge is on by default; `attribution: false` switches it off ([Attribution](#attribution)). | Commercial production use needs a [paid licence](https://webcontainers.io/enterprise) | **BuilderForce** |
| Cross-origin isolation (COOP/COEP) | **Not required**: embeds and third-party scripts keep working | [Required](https://webcontainers.io/guides/configuring-headers), except through a Chromium origin trial | **BuilderForce** |
| Compiler / package source | Pluggable ports: swap esbuild for SWC, esm.sh for your own mirror | Private npm registries on the Enterprise plan | **BuilderForce** |
| Load diagnostics | `runtime.diagnostics()`: phase timings, package CDN and per-origin requests, slowest origins, cold/warm cache, and what could not be measured ([Diagnostics](packages/browser/README.md#diagnostics)) | — | **BuilderForce** |
| Blocked-request reports | `runtime.onCspViolation(listener)`: the directive and origin the preview's CSP blocked, no paths ([Preview origin headers](packages/browser/README.md#preview-origin-headers)) | — | **BuilderForce** |
| Linux container images | Yes: public `linux/386` images and Dockerfiles, each in a virtual machine in the page ([limits](#containers)) | — | **BuilderForce** |
| Autonomous agents with scoped MCP tools | Yes: declared by role, allowlisted tools, typed refusals ([details](#autonomous-agents-inside-the-environment)) | — | **BuilderForce** |
| Preview errors | Uncaught errors in the preview are posted to the host page | Yes, with [`forwardPreviewErrors`](https://webcontainers.io/api) | Both |
| Production build, type-check | In the browser: `runtime.build()`, `createChecker()` | Via `npm run build` / `tsc` in the container | Both |
| Node.js programs and servers, `npm install`, shell | Yes: one Web Worker per process, still no COOP/COEP | Yes | Both |

StackBlitz's column comes from its public documentation, checked 2026-12-30. A dash means the feature is
not documented there. This compares features, not speed: the two have not been timed against each other.

It runs **frontend apps** (Vite with React, Vue or Svelte, Create React App,
Angular 17–20, static sites), which it previews, builds for deployment and type-checks; and
**Node programs**: `npm install` from the real registry, Node scripts and
Express-style servers, and an interactive shell for a terminal. Framework dev
servers run as the real thing: `next dev` serves a Next.js app from its own
process, with Next's WebAssembly compiler (`@next/swc-wasm-nodejs`) standing in
for the native one, and `vite dev` runs SvelteKit on real Vite. Installs swap native-only build tools for their WebAssembly
twins (`esbuild` → `esbuild-wasm`, `rollup` → `@rollup/wasm-node`, napi-rs
`-wasm32-wasip1` builds first, over `node:wasi`, then `-wasm32-wasi`). Nuxt does
not run yet: Nuxt 3's parser has only a threaded WebAssembly build, which needs
cross-origin isolation, and Nuxt 4 stalls during start-up (see the
[ROADMAP](ROADMAP.md)).


## Guides

### Vue and Svelte

`.vue` and `.svelte` files work with no setup. The first time a project needs one,
the runtime loads the official compiler from a CDN (`@vue/compiler-sfc`'s browser
build from jsDelivr, `svelte/compiler` from esm.sh), pinned to the project's own
`vue` / `svelte` range so compiler and runtime agree. Vue `<style scoped>` and
Svelte's component CSS are scoped as usual, and `<style lang="scss|sass|less">`
blocks are compiled first. Pass `components` to `startPreviewRuntime` to supply
compilers yourself. Not yet: TypeScript in Svelte 4 (Svelte 5 handles it).

### Styles and hot updates

* **Sass and Less.** `.scss`, `.sass` and `.less` files — imported from code,
  linked from HTML, or as component `<style lang>` — compile with the official
  pure-JS Sass and Less, loaded from a CDN the first time a project needs them and
  pinned to its `sass` / `less` range. `@use` / `@import` find partials in the
  project, an installed `node_modules`, or the package on jsDelivr
  (`@use 'bootstrap/scss/functions'` works before `npm install`). `styles` swaps
  the compilers.
* **CSS Modules** (`*.module.css|scss|sass|less`) are scoped in the preview as in
  the build: per-file class names, `:global` / `:local`, `composes` (local, from
  another module, from global), local `@keyframes`; the default export is the
  class map, plus a named export per class.
* **Package stylesheets** imported from code (`import 'bootstrap/dist/css/bootstrap.css'`)
  load in the preview from the package CDN, and `@import 'pkg/x.css'` in your own
  CSS does too.
* **Hot updates** (`hot`, on by default). An edit to a stylesheet swaps it without
  reloading. In a React app, an edit to a component re-renders it in place with
  its state kept, through the official `react-refresh` runtime; an edit to a
  module that is not a component re-runs the components that import it. The page
  reloads when that cannot be done safely: the entry changed, a component's hooks
  changed, or files were added or removed. `server.planUpdate(changes)` is the
  decision, if you drive the dev server yourself.

### Building for deployment

`runtime.build()` is `npm run build` in the page: it bundles and minifies the app
with esbuild-wasm and returns a static site you can upload anywhere.

```ts
const { files } = await runtime.build({ base: './' }); // or '/app/', 'https://cdn.example.com/site/'
for (const { path, data } of files) upload(path, data); // index.html, assets/main-3F2A9C.js, …
```

* `index.html` loads hashed bundles; CSS is extracted (CSS Modules are scoped); assets
  imported from code or CSS get content-hashed names; `public/` is copied as-is.
* Packages are **not** bundled: they stay on esm.sh at the same pinned, deduped URLs
  the preview uses (production builds), so the site needs no `node_modules`.
* `import.meta.env` (`MODE: 'production'`, `.env.production`) and CRA's
  `process.env.REACT_APP_*` / `PUBLIC_URL` are inlined.

Outside a booted runtime, call `buildProject({ files, bundler })` from the core
with any `Bundler` (`createEsbuildBundler(esbuild)` in Node, `createEsbuildWasmBundler()`
in the browser).

### Type-checking

```ts
import { createChecker, formatDiagnostic } from '@seanhogg/builderforce-webcontainers/check';

const checker = createChecker(); // one Web Worker; keep it for the session
const { diagnostics } = await checker.check(runtime.fs);
// [{ file: 'src/App.tsx', line: 3, column: 7, code: 2322, category: 'error', message: '…' }]
diagnostics.forEach((d) => console.log(formatDiagnostic(d)));
```

Consumers can use TypeScript 7 or later for their own builds. The worker loads the
pinned TypeScript 6.0.3 classic compiler from jsDelivr. It reads the project's
tsconfig, following `references` and `extends` (`@vue/tsconfig`, `@tsconfig/svelte`
are fetched). With no tsconfig it uses Vite's strict defaults with `jsx: react-jsx`.
Dependency types come from esm.sh's `X-TypeScript-Types` and are cached in Cache
Storage. `vite/client`, asset imports and `.vue` / `.svelte` imports are typed by
built-in declarations. A package with no types is treated as `any` and listed in
`untypedPackages` rather than reported.

**Components.** A `.vue` file with `<script setup lang="ts">` (or `<script lang="ts">`)
and a `.svelte` file with `<script lang="ts">` are checked: the script becomes a
virtual `App.vue.ts`, an import of the component is typed by it (a `defineProps<T>()`
type becomes the constructor's props; Svelte uses `svelte2tsx`'s class), and each
diagnostic is reported at the line and column in the component. `@vue/compiler-sfc`
and `svelte2tsx` load from the CDN only when the project has such a file
(`createChecker({ svelte2tsxUrl })` overrides the latter). Limits: templates are not
type-checked for Vue, so "declared but never used" (TS6133 and kin) is suppressed inside
`.vue` files; JavaScript scripts stay `any`; Svelte output needs the `svelte` types
resolvable from the CDN. Not yet proven in a real browser: the esm.sh build of
`svelte2tsx` (it imports `typescript`), see the skipped e2e test.

**Linting.** `createChecker({ lint: true })` (or `{ linterUrl, moduleUrls }`) runs ESLint
after the type-check and returns its messages in the same `diagnostics`, with
`source: 'eslint'`, `code: 0` and the `rule` id (`formatDiagnostic` prints
`eslint/no-unused-vars`). Off by default. The worker loads `eslint-linter-browserify`
(ESLint 9's `Linter`) from jsDelivr and evaluates the project's flat config
(`eslint.config.js` / `.mjs` / `.cjs`) through the runtime's in-VFS module system, so
relative imports and plugins installed under the project's `node_modules` resolve.
Plugins that are not installed are passed by URL in `moduleUrls` (`{ 'typescript-eslint':
'https://esm.sh/typescript-eslint' }`), imported by the worker. Limits: no Node builtins
(`node:path`, `node:url`) in a config, `eslint.config.ts` needs a `transformConfig`
(Node-side `typecheckProject` only), and a legacy `.eslintrc` is ignored. Whether
`typescript-eslint`'s parser runs in a worker (it needs the `typescript` package) is not
proven without a real browser.
Bundlers pick up the worker (`new URL('./worker.js', import.meta.url)`); otherwise
serve `dist/check/worker.js` and pass `workerUrl`. To call the checker directly in
Node, install `@typescript/typescript6` and pass its classic compiler.

```ts
import ts from '@typescript/typescript6';
import { typecheckProject } from '@seanhogg/builderforce-webcontainers-core/check';

const { diagnostics } = await typecheckProject(ts, files, { fetch });
```

### Node.js, npm and a terminal

`runtime.run()` starts a command and hands back a `RuntimeProcess`: its `pid`,
a `combinedOutput` stream (stdout and stderr as written), a `stdin` stream,
`wait()` for the exit code, `kill()` and `resizeTerminal()`.

```ts
const install = runtime.run('npm', ['install']);
install.combinedOutput.pipeTo(new WritableStream({ write: (chunk) => console.log(chunk) }));
if ((await install.wait()) !== 0) throw new Error('install failed');

runtime.onServerListening(({ url }) => (iframe.src = url)); // …/__bfwc/<id>/__port/3000/
runtime.run('node', ['server.js']);

// An interactive shell for xterm.js:
const shell = runtime.run('bfsh', { terminal: { cols: term.cols, rows: term.rows } });
shell.combinedOutput.pipeTo(new WritableStream({ write: (data) => term.write(data) }));
const keys = shell.stdin.getWriter();
term.onData((data) => keys.write(data));
term.onResize(({ cols, rows }) => shell.resizeTerminal(cols, rows));
```

`runtime.onPortChange(({ port, type, url }) => …)` reports every port opening
and closing, for a host that lists running servers.

* **Processes.** Each process runs in its own Web Worker (`dist/node/worker.js`,
  found beside the module like the check worker; or pass `node: { workerUrl }`),
  so a busy loop never freezes the page and `kill()` always works (the worker is
  terminated after a 2s grace). A worker starts from a snapshot of the files;
  its writes sync back to `runtime.fs` and on to every other process.
* **Node.** CommonJS and ES modules with Node's resolution (`exports`/`imports`
  conditions, `type: module`), and shims for `fs`, `path`, `events`, `buffer`,
  `util`, `process`, `os`, `url`, `stream`, `crypto`, `zlib`, `http`/`https`,
  `child_process`, `readline` and the rest. It reports itself as Node 20 on Linux.
* **Servers.** `http.createServer().listen(port)` registers a virtual port; the
  preview service worker routes `/__bfwc/<id>/__port/<port>/…` to it (any method,
  with its body) and `onServerListening` fires. Absolute URLs (`/style.css`,
  `fetch('/api')`) from such a page are mapped back to its server. `localhost`
  requests between processes stay inside the runtime; anything else goes through
  the browser's `fetch`, so CORS applies.
* **Streaming.** Responses stream: the head leaves on `writeHead` (or the first
  write) and every `res.write()` reaches the preview as its own chunk, so
  Server-Sent Events, long-polling and chunked progress arrive as they happen —
  in the preview (the page relays the chunks to the service worker, which answers
  with a `ReadableStream`), and over loopback (`http.get`, `fetch`). When the
  preview stops reading (an `EventSource` closed, a page left), the server sees
  `aborted`/`close` on the request. A browser may stop an idle service worker
  under a very long-lived stream; `EventSource` reconnects by itself.
* **WebSockets.** An `upgrade` listener on the server gets a socket over a raw
  connection (`write`, `on('data')`, `end`, `destroy`, `setNoDelay`,
  `setTimeout`, `remoteAddress`), so `ws` — and socket.io, which runs on it — do
  their own handshake and framing unchanged. A service worker cannot intercept a
  WebSocket, so every preview page gets a small `WebSocket` replacement: a URL
  naming a virtual server (`ws://localhost:3000/…`, a relative URL, or
  `ws://${location.host}/…` from a page that server served) is tunnelled over a
  MessageChannel to the runtime's page (`parent`, else `opener`), which connects
  to the server and relays text and binary frames, server pushes and close
  codes. Any other URL gets the browser's own `WebSocket`. A preview opened in a
  tab with no link back to the runtime's page cannot tunnel.
* **Cookies.** A service worker cannot set `Set-Cookie`, so the runtime keeps a
  jar per port (`runtime.cookies`): cookies a server sets are stored (`Path`,
  `Max-Age`/`Expires`, deletion) and sent back on later requests and WebSocket
  handshakes, in place of the browser's own. On pages a virtual server served,
  `document.cookie` shows the non-`HttpOnly` ones and assignments go back to the jar.
* **npm.** `npm install|i|ci|uninstall|run|start|test|ls|init` and `npx`, against
  registry.npmjs.org (`node: { registry }` changes it): semver resolution,
  npm-style hoisting, `.bin` links, `package-lock.json` v3 written and reused,
  tarballs cached in Cache Storage. **Install scripts are skipped by default**: they
  nearly always build native addons, which cannot run in a browser. Opt in with
  `npm install --no-ignore-scripts` (or `--ignore-scripts=false`,
  `npm_config_ignore_scripts=false`; core: `installPackages({ scripts: 'run' })`,
  optionally limited to named packages). A package that only ships a native
  binary (`sharp`, `better-sqlite3`, …) is named in the warning, with its
  WebAssembly alternative, and requiring its `.node` file throws a
  `NativeAddonError` (`ERR_DLOPEN_FAILED`) saying the same. `.npmrc` (the
  project's, then `~/.npmrc`) sets the registry, per-scope registries
  (`@acme:registry=…`) and auth tokens (`//npm.acme.dev/:_authToken=${NPM_TOKEN}`);
  a private registry must allow CORS requests with an `Authorization` header.
* **Dev servers.** `npm run dev` running `vite`, `npm start` running
  `react-scripts start`, and Angular's `ng serve` (directly, via `npx ng serve`
  or a script; `--port` honoured) hand off to the built-in preview: they print its
  URL, fire `onServerListening` and run until Ctrl-C. The preview serves the
  directory the command ran in, so a frontend in `/web` beside an `/api` is
  served from `/web`. (Real Vite needs esbuild's native binary.)
* **Ingress.** An application whose spec (or `builderforce.json`) declares
  `ingress.routes` (`{ path: '/api', serviceId: 'api' }`, longest prefix wins,
  `/` the catch-all) gets them applied by the preview service worker: a
  frontend's relative `fetch('/api/items')`, `<img src>`, form or `EventSource`
  reaches the routed service's port. The table goes host → worker on the
  attached port only, never from a preview; each request acts as the page's
  own service (or the frontend), so it passes only along a declared
  `dependsOn` edge. Absolute `http://localhost:<port>/…` URLs in preview pages
  (`fetch`, XHR, `EventSource`) are mapped to that port's preview path too.
* **pnpm and yarn.** `pnpm install|add|remove|run|dlx|<script>` and
  `yarn [install]|add|remove|run|dlx|<script>` drive the same installer and script
  runner as npm (`-D`/`--dev` saves to devDependencies), so a README's commands
  work as written. The tree is npm-style; `yarn.lock` is not read.
* **pnpm workspaces.** In a directory with a `pnpm-workspace.yaml` at or above it,
  `pnpm install` installs each workspace project from its `importers.<path>` block
  of the root `pnpm-lock.yaml` (peer-suffixed snapshots included), into the
  project's own `node_modules`, with one shared package store. Projects are found
  by the file's `packages` globs (`!` excludes, `**`). `--filter` (repeatable)
  takes:
  - `{./path}`: exactly the project in that directory, nothing below it (pnpm 10
    behaves the same: `{./agent-runtime}` does not take `agent-runtime/extensions/*`);
  - `{./path/**}`: the project in that directory and every project below it;
  - a name or name glob (`@acme/*`; a bare `web` takes the one `@scope/web`);
  - `name...` (with its workspace dependencies), `name^...` (its dependencies only),
    `...name` (with its dependents), `...^name` (its dependents only);
  - `!selector` to leave out what it selects.

  Without a filter every project installs. `--frozen-lockfile` fails, naming each
  dependency, when a package.json and its lock block disagree (the lock's
  `overrides` and, with `settings.autoInstallPeers`, a project's own undeclared
  peers counted as dependencies, as pnpm does). It is never dropped: a lone
  project with a `pnpm-lock.yaml` installs as a workspace of one, and one
  without a lock fails, naming the flag. A `workspace:` dependency, or a `link:`
  version in the lock, is copied from the sibling project, never fetched; a
  scoped service can also read the linked project's directory, as it can a
  `link:` target. `--ignore-scripts`
  skips lifecycle scripts; otherwise only `onlyBuiltDependencies` run theirs.
  `--prod` skips devDependencies. `patchedDependencies` (from
  `pnpm-workspace.yaml`, else the lock) are applied to each matching package
  after it is unpacked (an exact `name@version` key wins over a `name@range`,
  which wins over a bare `name`): git-style unified diffs as `pnpm patch-commit`
  writes them, with modified, added, deleted and renamed files. A hunk that does not
  apply fails the install, naming the patch, the file and the hunk. A patched
  copy is `name@version(patch_hash=…)`, so it is never kept in place of the
  published one, or the other way round.
  `--dir <d>`, `--dir=<d>` and `-C <d>` work before or after the subcommand, for
  `install`, `run <script>`, `exec` and the `pnpm <script>` shorthand. An
  unknown option is an error that names it.
* **Shell (`bfsh`).** Line editing, history, Tab completion, Ctrl-C/Ctrl-D; quotes,
  `$VAR`, `$(…)`, globs, `&&`/`||`/`;`/`&`, pipes and redirects; `if`/`elif`/`else`,
  `while`/`until`, `for`, `case`, functions with `local` and `return`, `{ …; }` and
  `( … )`, here-documents (`<<EOF`, `<<-EOF`, `<<'EOF'`), `test`/`[ … ]`, `read`,
  `shift`, `break`/`continue`, `jobs` and `wait`; `cd`, `ls -la`, `cat`,
  `mkdir -p`, `rm -rf`, `cp -r`, `mv`, `grep`, `head`, `tail` and friends.
  Unknown commands print `command not found`. Pipelines fail when any stage
  fails (`pipefail` is on); `set +o pipefail` — or `bfsh +o pipefail -c …` —
  gives the POSIX last-stage status. A stage writing to a pipe whose reader has
  exited stops with SIGPIPE (status 141), so `yes | head -1` ends.
* **Processes talking to each other.** `child_process.fork()` opens a message
  channel (`child.send` ↔ `process.on('message')`, `disconnect`), and
  `worker_threads` Workers run as processes of their own — in the browser, their
  own Web Worker, so in parallel — with `workerData`, `parentPort` and a worker's
  uncaught error arriving as the parent's `'error'` event. Messages are copied
  (there is no shared memory without cross-origin isolation). Pipes carry bytes
  untouched (esbuild's service protocol runs over a child's stdin/stdout), a
  child's stdio can be inherited per stream, `fs.read(0, …)` reads stdin, and
  children die with their parent unless `detached`.

#### Synchronous child processes

`execSync`, `execFileSync` and `spawnSync` work when the host page is already
cross-origin isolated (`crossOriginIsolated === true`): the calling process
Worker blocks with `Atomics.wait` on a SharedArrayBuffer while the page runs
the child through the ordinary asynchronous spawn. Return shapes, `timeout`,
`input`, `maxBuffer` and the thrown error (`status`, `stderr`) follow Node. The
runtime never requires isolation and never sets COOP/COEP headers: on a host that
is not isolated these calls throw `SyncChildUnavailableError`
(`ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`, `requires: 'cross-origin-isolation'`).
Files the child writes reach the calling process after the call returns, not
during it (the blocked Worker cannot receive them), and the Worker must be able to
share memory with the page (not behind a cross-origin relay).

#### `esbuild.transformSync` without isolation

`require('esbuild').transformSync(…)` (what drizzle-kit, tsx's register and esbuild-register call) works on a host that
is not cross-origin isolated. Every process defaults `ESBUILD_WORKER_THREADS=0` (unless you set it), because esbuild's
worker-thread path can never work here. The runtime then patches the `esbuild` / `esbuild-wasm` module when a process
first loads it. On a cross-origin-isolated host the real `transformSync` and `buildSync` run over `execFileSync` with
exact esbuild semantics. On any other host `transformSync` runs through a sucrase-backed transform and returns esbuild's
result shape. It differs from esbuild: types are stripped without type information, syntax is never lowered to
`target`, `define` replaces identifier and member chains in code only (never strings, comments, object keys or
patterns, labels or class member names, expands object shorthand to `key: value`, is skipped with a warning under
`jsx: 'preserve'`, and has no scope analysis), a leftover `import.meta` becomes `({})` under `cjs` with a warning, and `minify`,
`keepNames`, `platform`, `tsconfigRaw` and `legalComments` are ignored. Async `transform`, `build` and `context`
are unchanged. Without isolation `buildSync` throws `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`; use `build()`. A `Worker` given a `MessagePort` (in `workerData` or `transferList`) also throws
`ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` instead of an opaque `DataCloneError`. Node itself has no `.ts` support here: a
`.ts` file loads only through a require hook such as tsx's. As in Node, `require` probes every extension in the live
`Module._extensions` (and `index` + extension, and a `package.json` `main`), so once a hook registers `.ts`,
`require('./schema/kernel')` finds `kernel.ts` and `require('./dir')` finds `dir/index.ts`. A hook that patches
`Module._resolveFilename` (tsx's `./x.js` to `./x.ts`) takes effect too, and so does `import` / `import()`, which also resolves through `Module._resolveFilename` and the live
extensions (package `exports` and `import` conditions are unchanged).

Node programs can dial WebSocket servers running in the runtime (the `ws` client,
Node's global `WebSocket`, `http.request` with `Upgrade`), and ES module imports
are live bindings, so import cycles behave as in Node. One narrow case differs: an imported binding that a module re-exports with `import { a } from 'm'; export { a }` is not yet readable by a cycle member that runs while this module is still evaluating an *earlier* import of its own (`export … from` re-exports are unaffected).

Opt-in async lowering: set `BFWC_ASYNC_CONTEXT_LOWERING` (the older name `BFWC_ASYNC_CONTEXT_SWC` still works; the new one wins when both are set) in a service's `env` to the name of an installed compiler package and every module that mentions
`async` or `await` is compiled through it (only the async and async-iteration transforms, helpers inlined). The compiler is chosen by the package's shape: `@babel/standalone` (`transform` + `availablePlugins`, **recommended**) or an SWC package exporting `transformSync` (`@next/swc-wasm-nodejs`, or the standard `@swc/wasm`; SWC runs on a chrome 130 baseline). Prefer Babel until SWC releases the fix for swc-project/swc#12883: SWC 1.16.30 drops the return value of an async arrow that references `super`, which makes Next 15's dev server answer every page with 404. The output is kept only when it really lowered something, so `async` functions,
async generators and `for await` are selectively lowered and their `await` goes through the process's context `Promise`, so
`AsyncLocalStorage` survives it. Without the variable no module is scanned. Lowering changes the compiled code, so function
reflection (`fn.toString()`, `constructor.name`, `AsyncFunction` checks) and source locations in stack traces may differ
from the original. The package is resolved from the service's cwd, as its own `require` would, never from the host. The `eval("…//# sourceURL=webpack-internal:///…")` module bodies of webpack's `devtool: 'eval'` are lowered inside the
literal and stay direct evals; any other `eval` is untouched. A package that cannot be loaded fails the module that needed it. Babel 8 rejects the legacy `assert { type: 'json' }` import syntax (Node 22 removed it too); use `with { type: 'json' }`.

Not supported (see the [ROADMAP](ROADMAP.md)): native addons (unless the
package has a WebAssembly fallback), and Nuxt, whose every release needs threaded
WebAssembly and so SharedArrayBuffer. Outside the browser
(tests, a CLI), the core's `Kernel` runs the same programs in-process:
`new Kernel({ programs: defaultPrograms() }).run('npm', ['install'])`, with
`kernel.requestStream()` for a streamed response and
`connectWebSocket((req) => kernel.upgrade(3000, req), { path: '/' })` for a socket.

### Files, snapshots and the preview channel

```ts
// Write into a folder, move things, list a directory with kinds.
runtime.writeTree({ 'App.tsx': '…', components: { 'Button.tsx': '…' } }, '/src');
runtime.fs.rename('/src/components', '/src/ui');
runtime.fs.entries('/src'); // [{ name: 'App.tsx', kind: 'file' }, { name: 'ui', kind: 'directory' }]
runtime.fs.watch((change) => console.log(change), { under: '/src' });

// "Download project", or a full snapshot (node_modules included) to restore later.
const download = runtime.exportZip({ exclude: ['node_modules'] });
const snapshot = runtime.exportZip({ level: 1 });
runtime.importZip(snapshot); // a restored project needs no reinstall

// What the preview says, and scripts you run inside it.
runtime.onPreviewConsole(({ level, text }) => console.log(`[preview ${level}]`, text));
runtime.setPreviewScripts(['window.__TEST_HOOK__ = true;']); // or `previewScripts` at start
runtime.reload();

runtime.listProcesses(); // [{ pid, command: 'node', args: ['server.js'], cwd: '/', startedAt, ports: [3000] }]
```

Everything above addresses the project as `/`. Node programs see it where it
really lives, `runtime.root` (`/home/project` unless you pass `root`): that is
where `run` starts and what `process.cwd()` returns, with `HOME` at `/home/user`
beside it. `run`'s `cwd` and `listProcesses()`'s are project paths like the rest
(`run('npm', ['i'], { cwd: '/packages/web' })`; `..` cannot leave the project). Keeping the project below the file-system root matters to file
watchers — chokidar, under Vite and so SvelteKit, mishandles watching `/` itself.

The zip is plain zip (any unzip tool opens it). `importZip` refuses one past
250,000 entries, 256 MB per entry or 1 GB in all (a `ZipLimitError`, nothing
written); pass `limits` as its third argument to change that. To keep a snapshot across
reloads, `createSnapshotStore()` holds them in IndexedDB, keeping the most
recently used few and failing soft when storage is blocked:

```ts
const snapshots = createSnapshotStore({ maxEntries: 4 });
const key = `${projectId}:${hash(packageJson)}`;
const saved = await snapshots.load(key);
if (saved) runtime.importZip(saved); // installed packages back in a moment
else if ((await runtime.run('npm', ['install']).wait()) === 0) {
  await snapshots.save(key, runtime.exportZip({ include: ['node_modules', 'package-lock.json'], level: 1 }));
}
```

Console forwarding stops after
1,000 messages per page load, so a logging loop cannot flood the host.

### State and persistence

State management is **on by default**. An environment keeps its state in the
browser across reloads and closed tabs unless its manifest opts out. One
setting controls it everywhere (the core, the IDE launcher and the Builderforce
host): `capabilities.state.durability`.

```json
{ "capabilities": { "state": { "durability": "ephemeral" } } }
```

| Setting | Values | Default | Effect |
|---|---|---|---|
| `capabilities.state.durability` | `durable`, `ephemeral` | `durable` | `ephemeral` keeps nothing past the tab. |
| `capabilities.state.source` | `journal`, `snapshot` | `journal` | How the workspace overlay is checkpointed. |
| `capabilities.state.tempFiles` | `ephemeral`, `durable` | `ephemeral` | `durable` also keeps each service's scratch folder (`TMPDIR`). |
| `resources.<id>.persistent` (Postgres, Redis) | `true`, `false` | the environment's `durability` | Overrides `durability` for that resource only. |

`resolveStatePolicy(manifest)` returns the policy an environment runs with, and
`resourcePersistent(persistent, durability)` returns a resource's setting.
Both are exported from `@seanhogg/builderforce-webcontainers-core/manifest`. In an `ephemeral` environment, a
`durable` value for `transcripts`, `checkpoints` or `tempFiles` is a validation
error. It is not silently dropped.

**What is kept, and when.** All state is written to IndexedDB on this origin
when it changes, never when the page closes. A page that is closing cannot wait
for IndexedDB, so a save started on `pagehide` may not finish. Nothing uses
`localStorage`.

| State | Kept in | Written | Back on the next launch |
|---|---|---|---|
| Postgres (PGlite) | `idb://bfwc-…` | before each commit is acknowledged | yes, when persistent |
| Redis (Valkey) | `bfwc-valkey:…` | on each write | yes, when persistent; a queue's Redis is always persistent |
| Object storage (S3) | `bfwc-s3-…` | each `PUT` and `DELETE`, with strict durability | yes |
| Workspace overlay | the host's store (`createVfsParticipant`) | by the host, as files change | when the host restores it |
| Installed `node_modules` | `createSnapshotStore()` | after an install | when the host restores it |
| Processes, memory, sockets | — | — | no: services start again from the manifest |
| Secrets | — | never | issued again by the host |

**One tab owns persistent state.** A persistent database or recoverable
environment is owned by the tab that holds its Web Lock (`claimRuntimeLease`).
The other tabs wait in line or act as followers. Persistent state therefore
needs `navigator.locks`. Without it the runtime refuses the resource
(`DatabaseCoordinationError`) rather than risk two writers. You can set
`persistent: false` on the resource, or `durability: "ephemeral"`.

**Keep it from being evicted.** IndexedDB is best-effort storage, which the
browser may clear when the disk runs low. `requestPersistentStorage()` (package
root and `/recovery`) asks the browser to keep it and returns `persisted`,
`best-effort` or `unavailable`. It never throws. The IDE launcher calls it when
any database is persistent.

**What the host does.** The runtime keeps databases and object storage on its
own. The workspace overlay and the install snapshot are the host's to wire up:

- Register `createVfsParticipant` with `createEnvironmentRecovery` and call
  `recover()` after mounting the project's files, before any service starts.
- Call `checkpoint()` shortly after each change, and again at once on
  `visibilitychange` when `document.visibilityState === 'hidden'`.
- Retry a checkpoint that failed (`RecoveryCheckpointError`) and tell the user,
  because a full disk otherwise loses work without any notice.
- Never let state stop a run. If the lease cannot be claimed (no IndexedDB in a
  private window, say) or `recover()` reports `failed`, run on the project's own
  files without saving, and say so.
- `durability: "ephemeral"` should skip all of this, and remove what an earlier
  durable run saved.

The IDE launcher reads the project from disk on every launch, so it keeps no
workspace overlay. Its databases follow `durability` like any other host's.

### Isolating the preview (relay mode)

Served as above, the preview runs on your app's origin, so its code can read
your app's cookies and storage. That is fine for a page previewing code its own
user wrote. If the code is AI-written, or pulls in arbitrary npm packages, serve
previews from a separate origin instead:

```ts
// On https://preview.example.com, serve side by side (both exported as strings
// from '@seanhogg/builderforce-webcontainers/assets'):
//   /__bfwc/relay.html  with  Content-Security-Policy: frame-ancestors https://app.example.com
//   /__bfwc/sw.js
//   /__bfwc/process-worker.js   (only if you use run: node, npm, the shell)
const runtime = await startPreviewRuntime({ relayUrl: 'https://preview.example.com/__bfwc/relay.html' });
```

The host frames `relay.html` hidden; it registers the worker on the preview
origin and relays ports and reloads. Processes started with `run` run there
too: the relay starts each process worker from `process-worker.js` on the preview
origin, so npm packages and the user's own server never share your app's
storage or session. `frame-ancestors` is what stops other sites from driving
your relay, so always set it. A relay on your page's own origin is refused.

Apps often refuse to be framed (`X-Frame-Options`, `frame-ancestors 'self'`: the
defaults of Next, Rails, Django and helmet), which would leave the preview blank.
The host therefore names the pages that may frame its previews: the relay and
`sw.js` URLs carry `ancestors` (your page's origin by default; set
`previewFrameAncestors` when your page is itself framed, for example by a VS Code
webview). When an app's response carries framing controls, the service worker
replaces them with an enforced `frame-ancestors 'self' <ancestors>`. Responses
without framing controls are left as they are. Your `sw.js` route must check
`ancestors` the way it checks `egress`: serve it only when every entry is a page
you allow to frame previews, because preview code can register `sw.js` again with
any query. Without `ancestors`, the app's own framing headers are left as they are.

#### One origin per application (`previewOrigin`)

One preview origin keeps previews away from your app, but not from each other:
every application started with `startApplicationRuntime` shares its storage,
Cache Storage, BroadcastChannels and service worker. Give each application its
own origin:

```ts
import { previewOriginTemplate, startPreviewRuntime } from '@seanhogg/builderforce-webcontainers';

const runtime = await startPreviewRuntime({
  id: projectId, // keys every application's origin: pass a stable, unique project id
  relayUrl: 'https://preview.example.com/__bfwc/relay.html',
  previewOrigin: previewOriginTemplate('https://{key}.preview.example.com'),
  previewEgress: (applicationId) => (applicationId ? declaredApis(applicationId) : []),
  workerPolicy: (applicationId) => signedPolicyId(applicationId),
  security: { sink: { emit: (event) => report(event.reasonCode, event) } },
});
```

`{key}` is 32 lowercase hex characters: the first 128 bits of SHA-256 over
(runtime `id`, application id), so it is unique per project and application
across a browser profile and never a raw, user-controlled name
(`previewOriginKey(id, applicationId)` computes it). An application's first
process opens a hidden relay at `https://<key>.preview.example.com` plus
`relayUrl`'s path; its processes run there and its servers' URLs point there.
The page serves an application's ports only through its own origin (and the
workspace's only through `relayUrl`'s): any other request is a 403
(`ingress.app_origin_mismatch`). An origin that is not a bare https origin, or
that equals your page's, `relayUrl`'s or another application's, refuses the
application's process (`ingress.preview_origin_invalid`). Without
`previewOrigin`, an application's first process is refused the same way, unless
you opt out by name with `sharedPreviewOrigin: 'unprotected'` — then
applications share `relayUrl`'s origin, and the runtime warns once per page and
reports `ingress.shared_preview_origin`.

Deployment: a wildcard DNS record (`*.preview.example.com`) and a wildcard TLS
certificate, and a host route that serves the same files on every
`<key>.preview.example.com` as on `preview.example.com` — `relay.html` (with
`frame-ancestors` limited to your app), `sw.js` and the process worker scripts —
at the same path.

On a zone whose certificate covers one level only (e.g. Cloudflare Universal SSL's
`*.example.com`), use a single-label template instead —
`previewOriginTemplate('https://{key}-preview.example.com')` — so the existing
`*.example.com` wildcard DNS record and certificate cover every application. The
origins are still distinct (storage, DOM, service workers), but they are same-site
with `example.com`, so the Public Suffix List cannot separate their cookies.

Every preview document the service worker routes gets a Content-Security-Policy
of `connect-src 'self' blob: data: <previewEgress>; worker-src 'self' blob:`,
added beside (never replacing) any the app sets, so it can only tighten. Process
Worker scripts are requested with `?policy=<workerPolicy>` (an opaque id you sign;
`[A-Za-z0-9._~-]`, at most 512 characters); workspace processes and spares made
before an application is known carry none — serve those the most restrictive
policy. Every attach of a preview to the service worker carries a fresh nonce
chained to the previous one, so a page that can post as the relay but never saw
the host's messages cannot rebind a preview (`ingress.attach_rejected`).

#### Security events (`security.sink`)

Every refusal the runtime makes on the page side — a port the service graph
does not allow, a database login or name refused, a write outside an
application's directory, a spawn over quota, a request body over 32 MiB (also on
in-runtime loopback HTTP and `runtime.request`, answered 413), an origin
mismatch — becomes one `SecurityEvent` (`@seanhogg/builderforce-webcontainers/security`):
`{ category, ruleId, severity, reasonCode, action, context, evidence, occurredAt }`.
`context` is who the runtime assigned the actor at spawn, never what a process
claims; `evidence` is redacted (no passwords, tokens, cookies or bodies) and at
most 4 KB. Events go to `security.sink` (called synchronously, never awaited; a
throwing sink is ignored) and into a bounded ring: `runtime.security().events()`
and `runtime.security().health()` (`enforcement` and `telemetry`, reported
separately).

A dev-server handoff (`vite`, `ng serve`) acts as an application's frontend on the
shared preview origin only when the announcing process is that application's
frontend service (the `/` ingress route's service, else its single frontend-role
service) and the handoff serves neither the whole project nor a directory holding
another application. While one application's handoff is live, another
application's is refused and reported (`ingress.handoff_conflict`): the first
keeps the shared preview until it ends.

## Containers

A service with `"runtime": "container"` runs a Linux image from a public registry, or one built from the project's
Dockerfile, in the page. Docker takes no part: each container is a small virtual machine
([v86](https://github.com/copy/v86), a PC emulator) in its own Web Worker, with its own Linux kernel.

```json
{
  "version": 1,
  "name": "shop",
  "services": {
    "cache": {
      "runtime": "container",
      "port": 6379,
      "container": { "image": "redis:alpine", "volumes": { "data": "/data" }, "limits": { "memoryMb": 192 } }
    },
    "site": {
      "runtime": "container",
      "port": 8080,
      "container": { "build": { "context": "site" }, "containerPort": 80 }
    },
    "api": { "runtime": "node", "command": "node server.js", "port": 3000, "dependsOn": ["cache"] }
  }
}
```

| `container` field | What it does |
|---|---|
| `image` | A public image on Docker Hub, `ghcr.io`, `quay.io`, `public.ecr.aws` or `mcr.microsoft.com`. Every layer is checked against its digest. Give it this or `build`. |
| `build` | `context` (default the service's `root`), `dockerfile`, `target` and `args`. `.dockerignore` is honoured, and `.env` files are never copied in. The result is kept until a file in the context changes. |
| `containerPort` | The port the program listens on. Default: the service's `port`. |
| `volumes` | Volume name to absolute path. Kept in the browser's IndexedDB, for one tab at a time. |
| `limits` | `memoryMb` (64 to 2048, default 256; the image's files count towards it) and `cpus` (above 0, up to 1). |

`command` and `args` replace the image's own arguments, as in Docker. Other services reach the container at
`localhost:<port>`. The container reaches the services in its `dependsOn` by their names. The launcher shows each
container's image, CPU and memory on its card.

This needs `@seanhogg/builderforce-linux-image`, an optional dependency that holds the kernel. Without it, a container
service fails with that reason.

**Limits**

- 32-bit x86 only, so the image needs a `linux/386` build. `redis`, `nginx`, `postgres`, `alpine` and `debian` have one.
  The official `node` image has none: Node apps keep `"runtime": "node"`.
- One virtual CPU, and slower than native. On the development PC the Linux system starts in about 5 seconds and uses
  about 50 MB of a 128 MB container before the image's files.
- Public images with gzip layers only, up to 512 MB compressed.
- No HTTPS from inside. `apk` and `apt-get` work, because the launcher downloads for them. `apt-get` is slow: `update`
  and the install of two small packages took about 2.5 minutes on the same PC. `npm install` and
  `pip install` do not. The manifest's `egress` hosts can be reached on port 80.
- A container cannot depend on a service that uses port 80.
- Volumes are saved every 10 seconds and when the program ends. Closing the tab loses what was written after the last save.
- `RUN` with a here-document or `--mount`, and `ADD` of a URL, are refused with the Dockerfile's line number.

## Launcher manifest

`bfwc-launch [dir] [--env name] [--port n] [--trust] [--ca-dir path] [--host address] [--lan]`
(or `createLocalLauncher` from `@seanhogg/builderforce-webcontainers/launcher/server`) runs a project
from its `builderforce.json`. These optional top-level fields are the ones the launcher
acts on. Each is additive to manifest v1, and a launcher option of the same name
(`ingress`, `setup`, `startPage`, `egress`, `cdnPins`) replaces the manifest's field.

| Field | Type | What it does |
|---|---|---|
| `ingress.proxies` | `{ path, target }[]` | A same-origin proxy: the application's `fetch('/api/…')` is forwarded to a service running on the host. `path` starts with `/`, is not `/`, has no `?`, `#`, `\` or `..`, is unique, and may not be `/__bf` or `/__bfwc`. `target` is an http(s) URL with no credentials, query or fragment. The longest matching prefix wins. |
| `setup` | `string[]` | Command lines run once, in order, before the services start, through the runtime's own spawn path. The first line that cannot be read or started, or exits non-zero, stops the launch. Each step's last 500 output lines are reported. |
| `startPage` | `string` | A top-level HTML file such as `/mockup.html`, shown at `/` instead of `index.html`. The launcher option `page` wins over it. |
| `egress` | `string[]` | Extra origins previews may reach, such as `https://api.example.com`, `wss://…` or `https://*.example.com`. Origins only, no path. At most 64 are used (the rest are a warning). |
| `cdnPins` | `string[]` | Package versions to pin on the CDN as `name@range`, such as `react@^18.3.0`. They win over the project's own ranges. |
| `paths.diagnostics` | `string` | Project-relative folder for diagnostics. Default `.builderforce/diagnostics`. |

With no manifest, the project is served as a static site on its own `<key>.localhost`
origin: `index.html` (or the start page) at `/`, `GET`/`HEAD` only (disable with
`staticFallback: false`). Dotfiles, dot-directories and excluded directories are never
served.

```json
{
  "version": 1,
  "name": "shop",
  "services": {
    "web": { "runtime": "node", "command": "npm run dev" }
  },
  "setup": ["npm install"],
  "startPage": "/index.html",
  "ingress": { "proxies": [{ "path": "/api", "target": "http://127.0.0.1:4000" }] },
  "egress": ["https://api.example.com", "https://*.cdn.example.com"],
  "cdnPins": ["react@^18.3.0"],
  "paths": { "diagnostics": ".builderforce/diagnostics" }
}
```

**Host-only options** (never settable from a manifest): `frameAncestors` (extra origins
that may frame a preview, beside the launcher page; exact `https://host[:port]` or
`vscode-webview://<id>`), `ignoredDirs` (single directory names left out of the file API
and live sync, beside `node_modules`, `.git`, `dist`, `.next`, `bin`, `obj`, `vendor`,
`__pycache__`, `.venv`), `ingressAllowedHosts`, `host`/`lan`, and the callbacks
`onReport(report)`, `onLog(line)` and `onError(error)`.

**Reports.** The launcher page reports setup output, application log lines and failures to
`POST /__bf/report` (kinds `setup`, `log`, `error`, `diagnostics`; body capped by
`MAX_REPORT_BYTES`, text scrubbed of credentials and bounded). Each report is appended as
a JSON line to `launcher-<kind>.jsonl` in the diagnostics folder (a file stops growing at
5 MiB, and `onError` is told once), then handed to `onReport`; log lines also go to `onLog`
and an `error` report to `onError`. A throwing callback never breaks the launcher: it is
reported to `onError`.

### Security

* **Loopback by default.** The launcher binds `127.0.0.1`. Its `/__bf/*` API, including
  `/__bf/report`, needs the random per-launch token in the `x-bfwc-launch-token` header;
  the URL it prints carries it. (`reportToken` is a different thing: it lets a preview
  page `POST /__bfwc/report` with `x-bfwc-report-token`.)
* **LAN is opt-in.** `--host <address>` or `--lan` (`0.0.0.0`) binds beyond loopback, and
  a warning is printed. Then every request on every origin needs the launch token: the
  header, or the `bfwc-launch` cookie (HttpOnly, SameSite=Strict) set by a first visit to
  `/?token=<token>`; anything else gets 403. A remote browser reaches the host page by IP
  address; `*.localhost` application origins resolve only on the launcher's own machine.
* **What is refused, and why.**
  * A proxy `target` that is not loopback (`localhost`, `127.x`, `::1`), unless the host
    lists it in `ingressAllowedHosts`, and a target on the launcher's own port: the proxy
    is an SSRF surface and must not loop.
  * A proxy call that is not same-origin (`Sec-Fetch-Site: same-origin`, and an equal
    `Origin` when sent): only the application itself may use its proxy. The launch token
    and hop-by-hop headers are never forwarded, and the launcher's own CSP and frame
    headers win over the service's.
  * `egress` entries that are not an https or wss origin, that carry a path, or whose
    wildcard names a whole suffix (`https://*.com`).
  * A `startPage` that is not an existing `.html`/`.htm` file directly inside the project
    (no subdirectory, no link out of it).
  * `frameAncestors` that are `http`, a wildcard or have a path (the launch fails), and an
    `ignoredDirs` entry that is not a single directory name.
  * A `host` that is not an address or host name.
  * A refused manifest field is shown as an issue on the launcher page, next to the
    manifest's own; it is never widened.

## Assets fetched at runtime

The runtime downloads some of what it runs on first use instead of shipping it.
This matters when your page has a strict CSP or no network access. The table
lists every origin the runtime itself fetches from by default. It does not
include what a previewed app or a user's program fetches on its own. Versions
are pinned in the source; the constant is named where there is one.

Where the fetch happens decides which policy has to allow it:

- **Preview page:** the preview CSP, so the origin must be in `previewEgress`
  (see [Upgrading to 2026.11.5](#upgrading-to-2026115)). The default esm.sh is
  added for you.
- **Host page / host-origin Worker:** your own page's CSP.
- **Process Worker:** in relay mode, the Worker runs on the preview origin under
  the process Worker script CSP. That CSP is `workerScriptCsp`, whose
  `DEFAULT_CONNECT_SOURCES` already lists every default origin below except the
  .NET bundle; see [Preview origin headers](packages/browser/README.md#preview-origin-headers).
  In same-origin mode, the Worker runs on your page's origin under your page's
  CSP.

| What | Default origin | Fetched by | When | Self-host / override |
|---|---|---|---|---|
| npm packages as ES modules, including the React Fast Refresh runtime and `@angular/compiler`, plus each declared package's `package.json` | `https://esm.sh` | The preview page loads the modules. The host page fetches the manifests. | On the first import of each package. Built sites (`runtime.build()`) keep loading packages from it too. | `cdn` (a `PackageCdnFactory`; `cdn: createEsmShCdnFactory({ origin })` for an esm.sh-compatible mirror, whose origin then joins the preview egress, so your `sw.js` gate must grant it) |
| esbuild's WebAssembly binary | `https://cdn.jsdelivr.net/npm/esbuild-wasm@<installed version>/esbuild.wasm` | Host page | `startPreviewRuntime` (the default compiler) | `transformer: await createEsbuildWasmTransformer({ wasmURL })`. The first initialisation wins, and `build()`'s bundler shares it. |
| Vue SFC compiler | `https://cdn.jsdelivr.net/npm/@vue/compiler-sfc@<range>/…` | Host page | The first `.vue` file | `components: createCdnComponentCompilers({ vueCompilerUrl })` |
| Svelte compiler | `https://esm.sh/svelte@<range>/compiler` | Host page | The first `.svelte` file | `components: createCdnComponentCompilers({ svelteCompilerUrl })` |
| Sass and Less | `https://esm.sh/sass@<range>`, `https://esm.sh/less@<range>` | Host page | The first `.scss`/`.sass`/`.less` file or `<style lang>` block | `styles: createCdnStyleCompilers({ sassUrl, lessUrl })` |
| Package stylesheets for Sass/Less `@use`/`@import` | `https://cdn.jsdelivr.net/npm/<name>@<range>/…` | Host page | Only when the package is not in the project's `node_modules` | `styleImports.packageFileUrl` on the core `DevServer`/`buildProject`. `startPreviewRuntime` does not expose it. |
| Type-checking (`createChecker`): the TypeScript compiler, its `lib.*.d.ts` files, tsconfig `extends` packages, and dependency types (esm.sh's `X-TypeScript-Types`) | `https://cdn.jsdelivr.net/npm` (`typescript@TYPESCRIPT_VERSION`), `https://esm.sh` | Checker Worker (host origin) | The first check | `createChecker({ typescriptUrl, sources: { libBaseUrl, npmBaseUrl, typesOrigin } })` |
| npm registry: metadata and tarballs | `https://registry.npmjs.org` | Node process Worker | `npm`/`pnpm`/`yarn install` | `node.registry`; `.npmrc` scoped registries |
| PGlite (Postgres) | `https://cdn.jsdelivr.net/npm/@electric-sql/pglite@PGLITE_VERSION/dist/index.js` and its WebAssembly beside it | Database Worker (host origin) | When the first `pglite` database service starts | `createPgliteProvider(runtime, { pgliteUrl })` |
| pgvector for PGlite | `https://cdn.jsdelivr.net/npm/@electric-sql/pglite-pgvector@PGLITE_PGVECTOR_VERSION/dist/index.js` and its WebAssembly beside it | Database Worker (host origin) | When a database service declares the `vector` extension | `PGLITE_EXTENSIONS` (`pgliteFrom(url, extensionUrls)`) |
| Pyodide and its packages | `https://cdn.jsdelivr.net/pyodide/vPYODIDE_VERSION/full/` | Python process Worker | The first `python` process | `python.pyodideIndexURL` |
| PyPI (micropip) | `https://pypi.org`, `https://files.pythonhosted.org` | Python process Worker | `pip install` and requirements that Pyodide does not carry | `pip install -i`/`--index-url`/`--extra-index-url`, or `PIP_INDEX_URL`/`PIP_EXTRA_INDEX_URL` in the process environment |
| php-wasm | `https://cdn.jsdelivr.net/npm/` (`@php-wasm/universal`, `@php-wasm/web-8-x` at `PHP_WASM_VERSION`) | PHP process Worker | The first `php` process | `php.baseUrl` (a jsDelivr-style npm layout; `phpWasmModuleUrls` lists the files to mirror) |
| Composer metadata | `https://packagist.org/packages/<name>.json` | PHP process Worker | `composer install`/`require`/`update` | `php.composer.repositoryUrl` (a `{name}` template; a `p2` mirror works) |
| Composer package files | The dist URL in the metadata (GitHub zipballs for most packages). Browsers can't fetch those, so the fallback is `https://cdn.jsdelivr.net/gh/` with `https://data.jsdelivr.com/v1/packages/gh/` for listings. | PHP process Worker | `composer install`/`require`/`update` | `php.composer.distProxy` (a CORS proxy prefix) |
| .NET runtime bundle | None | .NET process Worker | The first `dotnet` process | `dotnet.bundleUrl`: serve `@seanhogg/builderforce-webcontainers-dotnet` ([.NET](packages/browser/README.md#net)) |

The Rust runtime runs prebuilt modules and fetches nothing. `dotnet restore`
only checks references against the bundled packages and fetches nothing from
NuGet. The NuGet hosts in `DEFAULT_CONNECT_SOURCES` are allow-listed, but this
release never contacts them.

## How it works

```
 host page                                    service worker (/__bfwc/sw.js)
 ┌──────────────────────────────┐            ┌─────────────────────────────┐
 │ VirtualFileSystem            │  MessagePort│ GET /__bfwc/<id>/src/App.tsx│
 │ DevServer ── esbuild-wasm    │◀───────────▶│  → forwarded to the page    │
 │   resolve · rewrite imports  │            │ everything else: untouched  │
 └──────────────────────────────┘            └─────────────────────────────┘
          ▲ iframe src = /__bfwc/<id>/              │ react, lodash … → esm.sh
```

* **No bundling.** Each file is compiled on request and served as a native ES
  module, the way Vite's dev server works, so startup is immediate and an edit
  recompiles one file.
* **Packages from a CDN.** Bare imports become esm.sh URLs, version-pinned from
  `package.json`, with shared dependencies deduped (one React).
* **Stateless worker.** Browsers kill idle service workers; when that happens the
  worker asks open pages to re-attach instead of failing the request.

## Attribution

Every preview shows a small **"Built with Builderforce.ai"** badge in its
bottom-right corner. It sits in a shadow root, so it never collides with the app's
styles, and it follows the system light/dark theme.

It is on by default and **not** a licence condition: the project is MIT. The
supported way to turn it off is the host option
`startPreviewRuntime({ ..., attribution: false })`. If this runtime saves you
money, please leave it on. That link is how the project is funded.

The shell also has a `bfwc-badge off|on|status` command. It is an internal
maintainer toggle, not an API, and `help`, `type`, `which` and tab completion
don't show it. It works through a marker file, `/.bfwc/attribution-off`, in the
runtime's file system. The host checks for the file on each page it serves, so
a change applies on the next reload. Any process in the project can create or
delete that file. `attribution: false` always wins over the marker. Don't build
on the command.

## Upgrade notes

### Upgrading to 2026.11.71 (launcher size labels)

- Sizes are now formatted by core's `formatBytes` (B, KB, MB, GB, TB), and labels receive the formatted size, unit included. A host that overrides launcher labels must rename:
  - `factMegabytes` (`{done} of {total} MB`) → `factSize`, with `{done}` and `{total}` now formatted sizes: `'{done} of {total}'`.
  - `{mb}` → `{size}` in `filesReadSummary`, `launchLogPlan` and `launchLogRead`, and drop any ` MB` after it.
  - `{maxMegabytes}` → `{maxSize}` in `projectCapped`, and drop the ` MB` after it.
- Until then an overridden `factMegabytes` is ignored (the English default shows) and a `{mb}` or `{maxMegabytes}` shows literally.

### Upgrading to 2026.11.65 (launcher plugin schedule)

- `LauncherPluginContext` gains a required `schedule: { bind(targets) }`. Code that builds a `LauncherPluginContext` itself (a test double, a custom host) must add it, for example `schedule: { bind: () => () => undefined }`. A plugin that runs agents binds what an agent fire does: `context.schedule.bind({ agent: runtime.fireAgentTrigger })`.

### Upgrading to 2026.11.61 (launcher plugin manifest changes)

- `LauncherPluginContext` gains a required `onManifestChange(listener)`, and `manifest` is now a read-only getter for the latest valid manifest. Code that builds a `LauncherPluginContext` itself (a test double, a custom host) must add `onManifestChange`, for example `onManifestChange: () => () => undefined`. A plugin that only reads `context.manifest` needs no change. `LaunchInfo` gains `manifestRel` (the manifest's project-relative path); a hand-built `LaunchInfo` must set it.
- `context.manifest` is read-only and, when followed, deep-frozen — copy before mutating; it can already reflect an edit made before activation.

### Upgrading to 2026.11.54 (live-source reads; additive)

- A launcher host can pass `createLocalLauncher({ fetchSource: createGuardedSourceFetch({ allowedHosts: [...] }) })`
  (both from `@seanhogg/builderforce-webcontainers/launcher/server`). Page plugins then call
  `hostRelay.fetchSource({ url, headers? })`, which returns `{ status, body, contentType? }`. The guarded handler
  allows https only, exact allowlisted hosts, a 2 MB body and a 10 s timeout, follows no redirect and sends no
  cookies or credentials. Without `fetchSource` the route answers 404 and nothing changes.

### Upgrading to 2026.11.52 (state management on by default)

- **Postgres and Redis resources now keep their data by default.** An unset
  `persistent` follows `capabilities.state.durability`, which defaults to
  `durable`. Previously an unset Postgres `persistent` meant in-memory. To keep
  the old behaviour, set `"persistent": false` on the resource, or opt the
  whole environment out with `"capabilities": { "state": { "durability": "ephemeral" } }`.
- **Persistent data needs Web Locks** (`navigator.locks`, available in every
  current browser). A browser without it now refuses a database it used to run
  in memory. The error names both settings that opt out.
- **`createEnvironmentRecovery`'s `durability`** is now `durable` or
  `ephemeral`. `local` is still accepted as the older name for `durable`.

### Upgrading to 2026.11.51

- **Your `sw.js` gate must accept `ancestors`.** The relay and `sw.js` URLs now
  carry `ancestors`, the pages allowed to frame previews. A gate that refuses
  unknown query keys answers 403 to every `sw.js`, and no preview starts.
  Upgrade the gate first: accept `ancestors` only when every entry is a page you
  allow to frame previews (packages/browser/README.md › `sw.js`). Then upgrade
  the runtime that serves `relay.html` and `sw.js`. Upgrade the host page last.
- **If your host page is itself framed** (a VS Code webview, a docs-site
  iframe), set `previewFrameAncestors` to every page in that chain. An app
  that forbids framing is shown only to the pages you list. The local launcher
  passes its own `frameAncestors` for you.

### Upgrading to 2026.11.25

Previously launched named applications get a new preview origin because the
origin is keyed by `applicationId`. Cookies and other browser data scoped to
the previous origin stay there. Unnamed applications keep their previous IDs
and preview origins. Existing lease and recovery records keep their storage keys.

### Upgrading to 2026.11.5

2026.11.5 added the Security Shield. If you upgrade from 2026.11.4 or earlier
without changing your code, three things can break:

1. **Same-origin previews are refused.** `startPreviewRuntime({ serviceWorkerUrl })`
   throws `PreviewShieldError` (`ingress.same_origin_refused`). You have two
   choices:
   - Opt in by name with `unprotectedSameOrigin: true`. Do this only for code
     your own user wrote.
   - Serve the preview from its own origin with `relayUrl`
     ([relay mode](#isolating-the-preview-relay-mode)). The relay must be https
     and must not be on your page's origin.
2. **Previews get a default CSP, and it blocks third-party origins.** The
   service worker stamps a Content-Security-Policy on every response it serves.
   This applies in both modes. The policy allows the preview's own origin and
   these external sources:
   - the package CDN: `https://esm.sh` when `cdn` is unset (with a custom `cdn`
     in 2026.11.5, list your CDN's origin yourself);
   - whatever you list in `previewEgress`.

   **In current releases** scripts, styles, images, fonts and media may load from
   any `https:` origin. fetch, XHR, WebSocket and form posts stay limited to the
   list above ([the full policy](packages/browser/README.md#preview-origin-headers)).

   So a previewed app's calls to a public API or an analytics endpoint are
   blocked until you allow them. To allow a source, list it in `previewEgress` as an https or wss origin. A `*.`
   wildcard is allowed. Paths are not. The runtime keeps at most 64 sources and
   silently drops anything else (an `http:` origin, a path, a keyword). The
   runtime adds the policy beside any CSP the app sets, so it can only tighten
   the app's own. `previewEgress` can also be a function that answers per
   application (`undefined` means the workspace's previews).
3. **Applications need their own origin.** In relay mode,
   `startApplicationRuntime` refuses an application (`ingress.app_origin_required`)
   unless you set `previewOrigin`
   ([one origin per application](#one-origin-per-application-previeworigin)) or
   opt out with `sharedPreviewOrigin: 'unprotected'`. In same-origin mode,
   `unprotectedSameOrigin: true` already covers this.

To see what the policy blocks, set `cspReportUrl`. Browsers then send
violation reports to that endpoint (`report-to bfwc-csp`, with
`Reporting-Endpoints`). It must be an absolute https URL with no credentials,
quotes, commas, semicolons or spaces, or it is ignored. Reports go to your
server, not to the host page.

Before (2026.11.4):

```ts
const runtime = await startPreviewRuntime({ serviceWorkerUrl: '/__bfwc/sw.js', id: projectId });
```

After (2026.11.5). Same origin, for trusted code only:

```ts
const runtime = await startPreviewRuntime({
  serviceWorkerUrl: '/__bfwc/sw.js',
  unprotectedSameOrigin: true, // previews can read this page's cookies and storage
  id: projectId,
  // What the previewed apps may reach besides esm.sh: origins only, no paths.
  previewEgress: ['https://tile.openstreetmap.org', 'https://fonts.googleapis.com', 'https://fonts.gstatic.com', 'https://api.example.com'],
  cspReportUrl: 'https://api.example.com/csp-reports',
});
```

Or isolated, for AI-written or third-party code:

```ts
const runtime = await startPreviewRuntime({
  relayUrl: 'https://preview.example.com/__bfwc/relay.html',
  id: projectId,
  previewEgress: ['https://tile.openstreetmap.org', 'https://api.example.com'],
  cspReportUrl: 'https://api.example.com/csp-reports',
});
```

In relay mode, the preview origin serves its files with the headers in
[Preview origin headers](packages/browser/README.md#preview-origin-headers).

#### Since 2026.11.9

- A custom `cdn` factory may declare `origins`. The runtime adds them to the
  preview CSP automatically. esm.sh's default factory declares
  `https://esm.sh`. A custom CDN without `origins` logs one console warning,
  and you list its origin in `previewEgress` as before.
- `runtime.onCspViolation(listener)` forwards in-page CSP violations to the
  host page. Each one carries the directive and the blocked origin.
- `previewCspMode: 'report-only'` reports violations without blocking anything.
  Use it while you migrate.
- `runtime.diagnostics()` returns one load report, CSP violations included.
- **Check your `sw.js` gate.** 2026.11.9 is the first runtime that honours
  `csp=report-only` in the `sw.js` URL, and preview code can register `sw.js`
  again with any query. So every embedder's gate must be an allowlist of the
  query keys it checks. It must refuse `csp`, unless you deliberately run
  report-only, and refuse any key named twice.
- A custom CDN's `origins` now join each relay origin's egress too, so your
  `sw.js` gate (and any signed policy) must grant them. If it does not, `sw.js`
  is refused and the runtime fails to start, naming the egress. See the `sw.js`
  entry in
  [Preview origin headers](packages/browser/README.md#preview-origin-headers).

## Develop

```bash
pnpm install
pnpm build
pnpm test
```

**Like it?** [Star the repo](https://github.com/SeanHogg/builderforce-webcontainers) so others can find it, or see it
running in [Builderforce.ai](https://builderforce.ai): describe an app and watch it, and its agents, come up in
the tab.

## Licence

MIT © 2026 Sean Hogg. You may use, change and sell this code.

- **If you use the code, attribution is required.** Any copy, or substantial part of it, must keep the copyright notice and permission notice in [LICENSE](./LICENSE).
- **If you read it and build on its ideas, please credit it** with a link to this project.

[NOTICE.md](./NOTICE.md) has the wording to paste, and says where work by others is credited.
