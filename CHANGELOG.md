# Changelog

Release history for `@seanhogg/builderforce-webcontainers` and
`@seanhogg/builderforce-webcontainers-core`. Both packages, and `@seanhogg/builderforce-linux-image`, share one version.
Upgrade steps that change your code are in the README's
[Upgrade notes](README.md#upgrade-notes).

## What's new in 2026.11.77

- **Containers, without Docker.** A manifest service with `"runtime": "container"` runs a public Linux image, or builds the project's Dockerfile, in a virtual machine inside the page. It has ports, volumes that survive a restart, memory and CPU limits, `dependsOn` links to other services, `exec`, pause and stop signals. See [Containers](README.md#containers) for the format and the limits.
- **New package `@seanhogg/builderforce-linux-image`:** the Linux kernel and tools that containers start from. It is an optional dependency of the browser package.
- **New entry points:** `./containers` in the browser package (`createContainerProvider`, `createContainerStore`, `launcherImageSource`) and `./containers` in core (image names, layers, Dockerfile parsing).
- **Each service card shows CPU and memory.** The figures refresh every two seconds without redrawing the card. A figure the browser cannot measure shows the reason. `ServiceSnapshot.resources` carries the same numbers, and databases now report theirs.
- The launcher serves container images under `/__bf/images/*` and `/__bf/container-egress`, behind the launch token. It fetches only from the listed registries, the Alpine and Debian package mirrors and the manifest's `egress` hosts, always over https.
- For hosts with their own `BootDeps`: `providers(runtime, launch)` now gets the launch as its second argument.

## What's new in 2026.11.76

- PostgreSQL transaction batches share one protocol exchange for their statements. Concurrent launcher diagnostics share ordered appends, and vectored file operations access the virtual file once per call.
- The launcher uses asynchronous workspace discovery and limits concurrent asset and registry reads. TypeScript project discovery and prefetching scan fewer unrelated paths and edges.
- Launcher plugins can register extra JavaScript modules with `LauncherPluginSource.chunks`. The launcher loads each registered module on request and activates only the entry module.

## What's new in 2026.11.75

- **Faster snapshots for projects with many small files.** The browser groups small files by directory and reuses stored UTF-8 bytes. Snapshots keep the same format and per-file deduplication.
- **Less work at startup.** The type-check worker loads the module parser when a lint configuration needs it. Referenced TypeScript projects share one file listing per check. The launcher defers runtime and WebAssembly compiler loading until needed.
- **Less repeated work during installation and launch.** Argument parsing, workspace matching, Composer version parsing and service lookups avoid repeated scans or backtracking.
- The browser package uses Memory 2026.10.115, Memory Engine 2026.10.69 and Local Inference 2026.11.6.

## What's new in 2026.11.74

- **Both packages carry the licence texts of the software they bundle.** `THIRD_PARTY_NOTICES` names each npm package the build put into the bundles, its workers and the launcher page, with its version, copyright line and licence text. It also covers the Go code inside `esbuild-wasm` and the Node.js `parseArgs` code in core. The build stops when a bundled file has no known owner or a licence text is missing.
- **The checked package file is the published one.** The release packs each package once, checks that file for `LICENSE` and `THIRD_PARTY_NOTICES`, and publishes the same file.
- `probe-image-size` is updated.

## What's new in 2026.11.73

- **The .NET runtime package carries its licence texts.** It now ships our `LICENSE` and the licence and notice texts of the software it contains, such as Mono, ASP.NET Core, Roslyn and Emscripten. Packing stops when a text is missing, or when a kept text was not compared with the version being packed.
- Every published package carries the root `LICENSE` word for word, and CI checks it. The README says that a copy must keep the copyright and permission notice.

## What's new in 2026.11.72

- The launcher now registers the manifest watcher's pagehide listener on the browser window. This fixes an illegal invocation that prevented projects with plugins from starting.

## What's new in 2026.11.71

- **`pnpm install` installs a pnpm workspace the way pnpm does.** In a directory with a `pnpm-workspace.yaml` at or above it, each project is installed from its `importers.<path>` block of the root `pnpm-lock.yaml` (packages and peer-suffixed snapshots), into its own `node_modules`, with one shared store, so a package used by several projects downloads once. Projects come from the `packages` globs (`!`, `**`). `--filter` (repeatable) takes `{./path}` (exactly that project, nothing nested below it, as pnpm 10 does), `{./path/**}` (that project and every project below it), name globs, `name...` / `name^...` (with its workspace dependencies / only them), `...name` / `...^name` (with its dependents / only them) and `!selector` (left out); with no filter every project installs. `--frozen-lockfile` fails before any download, naming each dependency whose package.json spec disagrees with its lock block, as pnpm's check does: the lock's `overrides` are honoured (a range selector such as `vite@>=8 <8.3.3` is read whole; `parent>child` names the child), and with `settings.autoInstallPeers` (the default) a project's own peers that no dependency field declares count as dependencies. `--frozen-lockfile` is never dropped: a lone project with a `pnpm-lock.yaml` installs as a workspace of one, and one without a lock fails naming the flag. A scoped service can read the directories of the workspace projects its `workspace:` dependencies name, as it can a `link:` target. A `workspace:` dependency, or a `link:` version, is copied from the sibling project and never fetched; a `workspace:` range the sibling does not satisfy is an error. `--ignore-scripts` skips lifecycle scripts; otherwise only `onlyBuiltDependencies` run theirs. `patchedDependencies` (from `pnpm-workspace.yaml`, with the lock's as the fallback) are applied: every declared patch file is read up front (a missing one fails before anything installs), and each matching registry package (an exact `name@version` key first, then a `name@range`, then a bare `name`) is patched after it is unpacked, with modified, added, deleted and renamed files, several hunks per file and exact context. A hunk that does not apply fails the install with a `PatchError` naming the patch, the file and the hunk, and the package is not left installed. A patched copy's identity is `name@version(patch_hash=<sha256>)`, recorded in `node_modules/.bfwc-patches.json`, so it never stands in for the published copy, or the other way round; the package cache only holds published tarballs. `--dir <d>`, `--dir=<d>` and `-C <d>` work before or after the subcommand for `install`, `run`, `exec` and the `pnpm <script>` shorthand; an unknown option is an error naming it. npm and yarn are unchanged. Core exports `installWorkspace`, `OutdatedLockfileError`, `applyPatch`, `applyFilePatch`, `parsePatch`, `PatchError`, `patchHash`, `loadPackagePatches`, `workspaceDependencies`, `WorkspaceReader` (type), `parsePnpmWorkspace`, `findWorkspaceRoot`, `workspaceProjects`, `PNPM_WORKSPACE_FILE`, `selectProjects` and `parseSelector`.
- **One byte format.** Core exports `formatBytes(bytes)` (1024 steps through B, KB, MB, GB, TB; whole bytes, one decimal from KB; a value that rounds to 1024 steps up a unit; `0 B` for non-positive or non-finite input) and `byteSize(bytes)` (`{ value, unit }`). Every size the launcher, the Node hand-over and the blob pack show uses it; `megabytesOf` is removed.
- **Breaking for label overrides:** `factMegabytes` is renamed `factSize`, and the size placeholders are formatted sizes with their unit: `{mb}` → `{size}` in `filesReadSummary`, `launchLogPlan` and `launchLogRead`; `{maxMegabytes}` → `{maxSize}` in `projectCapped`. See [Upgrading to 2026.11.71](README.md#upgrading-to-20261171-launcher-size-labels).
- Consumers can build with TypeScript 7 or later. The core package resolves checker types through `@typescript/typescript6`, which Node callers can also pass to the checker. The browser worker continues to load the pinned TypeScript 6.0.3 compiler.

## What's new in 2026.11.70
Launchers can opt into checkpoint and inbox requests for a host-selected platform project with `workforceStateApplicationId`. The state relay supports checkpoint-sized payloads.
## What's new in 2026.11.69

- **A cloud workforce's agents can use the canvas tools (WC-G022).** `PLATFORM_RELAY_ROUTES` gains `/api/workforce/canvas-tool` (POST only, exact path: the board id travels in the body), so a launcher page can run an agent's granted `canvas.*` tool on a board's persisted graph through the host, which attaches the session. `workforceHostServices` (and `WorkforceHostParts`) gain an untyped `canvas` option that the engine passes to the workforce as its canvas port; without it the tools answer `unavailable`, as before.
## What's new in 2026.11.68

- **Agents keep one memory per platform project, on every host (WC-G021).** A launcher plugin can now reach the platform's own services through the host: `createLocalLauncher({ platformFetch })` serves `POST /__bf/platform` behind the launch token, and the page calls it as `HostRelay.platformFetch(request)`. The host attaches the signed-in session, so it never enters the page. The launcher relays only the routes listed as data in `PLATFORM_RELAY_ROUTES` (today `/api/workforce/memory` with GET, POST and DELETE), with exact-path matching, no `//` or `..`, and a bounded JSON body; anything else is refused before the host's handler runs. `workforceHostServices` gains `memory` (the host's agent-memory client) and `memoryScope` (the platform project or session id that qualifies it, never the application id, which changes per host and per cloud run). With both present, an agent's memory is the platform's; without a scope it stays on the host store. Exported: `LauncherPlatformFetch`, `PLATFORM_RELAY_ROUTES`, `PlatformRelayRoute`.
- **Durable transcripts follow the one state policy and are built by the runtime (WC-G024, round 2).** `transcriptsDurable` is `resolveStatePolicy(manifest).transcripts === 'durable'`: absent `capabilities.state` is durable (core's default), `transcripts: "none"` and `durability: "ephemeral"` keep none. Transcripts live in their own store (`createTranscriptStore`, database `bfwc-transcripts`, 1024 records), so the recovery store's 64-entry LRU can never evict a conversation; the 500-turn per-agent bound stays. `workforceHostServices` builds the transcript port itself from the manifest and `applicationId` (`transcriptStore` overrides the store, `transcripts` the port), so hosts pass nothing. Exported: `createTranscriptStore`, `TRANSCRIPT_STORE_ENTRIES`.

## What's new in 2026.11.67

- **A Node or Python server's preview can be framed by a cross-origin-isolated host.** Responses from virtual servers (`__port/<n>/`) now carry `Cross-Origin-Embedder-Policy` and `Cross-Origin-Resource-Policy`, stamped by the preview worker beside the CSP; before, Chrome refused to frame them ("refused to connect") whatever their status. COEP is the app's own when it is exactly `require-corp` or `credentialless`, else `credentialless`; CORP is `cross-origin` on every navigation, and on other responses the app's own when it sent one. A top-level navigation (the preview opened in its own tab) gets no COEP from us, so that tab stays un-isolated and third-party embeds keep working. Limitation: inside the builder's frame the page is under `credentialless`, so a third-party iframe the app embeds must itself allow it (send COEP/CORP) or it is blocked. The pair is spelled once (core `PREVIEW_EMBED_HEADERS`, also exported from `/preview-headers` for the API's header profile). The preview-choice rule (`defaultPreviewOf`, `preferredSiteOf`, `primaryServiceOf`, `intendedPreviewOf`, `isPreferredSite`) moved to `app/previewChoice.ts` and is exported from `@seanhogg/builderforce-webcontainers/app`, so a host picks the same website the launcher does.

- **Measured resource usage and durable workforce transcripts (WC-G024).** `process.resourceUsage()`, `process.cpuUsage()` and `process.memoryUsage()` no longer return constants: CPU is the time the process's own callbacks (entry, timers, ticks) held the thread (core `CpuMeter`, kept by each `EventLoop`), memory is read from `performance.memory` and, on a cross-origin isolated page, `performance.measureUserAgentSpecificMemory()`. A figure the engine cannot give is `0` with a non-enumerable `unavailable: { fields, reason }` on the result, and in diagnostics an `{ available: false, reason }` marker. Process Workers report usage about once a second (`usage` message); `ProcessHost.resourceUsage(applicationId, serviceId)` adds a service's live processes and the CPU of its ended ones, and `app.diagnostics()` gains a per-service `resources` (`{ processes, cpu, memory }`) when the runtime measures (absent otherwise, so existing consumers are unchanged). With `capabilities.state.transcripts: "durable"`, the workforce host services carry a `transcripts` port (`transcriptPortFor`, over the recovery `SnapshotStore`; one record per agent, 500 turns) the engine appends each conversation turn to, and the runtime reads the saved turns back at launch into `restoredTranscripts`. Absent or `none`: unchanged.

- **Scenario dev loop (tooling only, no runtime change).** `pnpm dev` is a console on the local build that launches real projects (the Builderforce starter kits, or any folder) and judges them from the launcher's environment channel; `pnpm dev check all --scenarios <dir>` exits 0/1, and `pnpm validate` gains `13-scenarios` (`BFWC_SCENARIOS`). The console now launches with the user's persistent local CA (`--throwaway-ca` for the old temp one), so its URLs open in a normal browser or VS Code's integrated browser after `/trust`; new `/trust` and `/open` commands, a `/trust` hint after `/launch`, and "did you mean" suggestions for an unknown scenario name. See `docs/validation-harness.md` › Scenarios and the dev console.

## What's new in 2026.11.66

- **A scoped process with a large `node_modules` starts in a webview.** A view's files (a service with `root`) were packed into ONE buffer the size of everything it sees before the content store split them up again; for a front end with ~1,300 installed packages the VS Code webview refused that allocation and the service failed at start with "Array buffer allocation failed" on every restart. Packs are now handed to the browser's content store file by file (core `packParts`/`appendParts`, `SnapshotOptions.partsHolder`/`partsAppender`, browser `storePartsHolder`/`storePartsAppender`, used by `hostPacks`), so nothing project-sized is allocated. The pack format and the process side are unchanged; Node and test hosts keep the ArrayBuffer holder.

## What's new in 2026.11.65

- **The workforce runs in the container.** `@seanhogg/builderforce-webcontainers/agents` gains `createWorkforceRuntime` (launch, status, assign, stop, kickoff that waits for the grant review, scheduled agent fires) and `createWorkforceCapability`, whose `call(tool, args)` passes the `runtime.workforce_*` tool keys straight to the runtime (`isRuntimeWorkforceTool` tells a host which keys those are). Host services come only through `workforceHostServices`. `browserCapabilityRegistry` and `loadCapabilities` run capability hooks in dependency order: activate dependencies first, deactivate in reverse (every one is tried, failures raised together), checkpoint and recover by id; a dependency cycle throws.
- **One scheduler for jobs and agent cron triggers.** `createManifestScheduler` with the `ScheduleHost` port fires the manifest's `jobs` and its agents' `triggers.cron`; `browserScheduleHost` holds the application's schedule lock (Web Locks, one holder per scope, fencing tokens, cursors), and `createJobRunner` runs the jobs. An invalid trigger is skipped and listed in `scheduler.invalid` instead of throwing.
- **The launcher page schedules.** The page holds the schedule lock while it runs and exposes `LauncherPluginContext.schedule.bind({ agent })`; until a plugin binds agent fires, they are skipped.
- Upgrade notes: anyone who builds a `LauncherPluginContext` must add `schedule` (README › Upgrade notes).

## What's new in 2026.11.64

- **Vite 4 configs load.** Code compiled with `Function` now loads its `import()` through the process's module system, as an ES module's own `import()` does. Vite 4 loads its bundled config with `new Function('file', 'return import(file)')` (lilconfig does the same for an ESM `postcss.config`); in a browser Worker that reached the host's native `import()`, which asked the browser for `file:///home/…/vite.config.js.timestamp-….mjs` ("Not allowed to load local resource"), and Vite exited with code 1. File URLs and absolute paths load from the virtual file system; bare names resolve from the process's working directory. A body with no `import()` compiles exactly as before, and the runtime's own `Function` calls keep the native constructor. Vite 5, 6 and 7 were unaffected.

## What's new in 2026.11.61

- **Launcher plugins hear manifest edits.** `LauncherPluginContext` gains `onManifestChange(listener)`, which returns the function that stops it. `listener(next)` is called with the new `AppManifest` after the manifest file is edited into a valid manifest that differs from the current one: saves in a burst are one call (250 ms quiet), and a rewrite that parses to the same manifest is none. An edit that does not parse or validate, or a deleted manifest, is written to the launch's diagnostics and never delivered. Services are not restarted; the plugin applies what it reads. It follows the launcher's one existing change stream (no second watcher), parses with core's `parseManifest`, and every subscription ends when the plugin's `signal` aborts at page shutdown.
- `context.manifest` is now a read-only getter that returns the latest valid manifest, deep-frozen when the manifest is followed (a manifest file plus plugins), where it starts as a frozen copy of the launch's manifest and can already reflect an edit made before activation; otherwise (a manifest given as text) it is the launch's own object, as before. Copy before mutating. A plugin that reads it once at activation sees what it saw before. A manifest with error issues is refused, as is one that is deleted (or whose folder is), is not UTF-8, or is over a size cap. The change stream now always carries the manifest file, even for a scoped launch. `LaunchInfo` gains `manifestRel`, the manifest's project-relative path in the case the disk has; the server and the page compare it exactly. An edit is accepted exactly when it would launch in the RUNNING environment (the one the launch resolved at startup, not the edited manifest's default), with `.NET` services declined without a bundle as at startup. An edit that removes or renames the running environment is refused with a diagnostic, and adding an environment above it changes nothing. With no plugins, or a manifest given as text, nothing is followed.
- Upgrade notes: anyone who builds a `LauncherPluginContext` (a test double, a custom host) must add `onManifestChange` (README › Upgrade notes).

## What's new in 2026.11.60

- `isStoppedByUser` is now exported from `@seanhogg/builderforce-webcontainers/app`

## What's new in 2026.11.59

- **The environment view (`./app/view`).** New core subpath `@seanhogg/builderforce-webcontainers-core/app/view`, re-exported from `@seanhogg/builderforce-webcontainers/app`: `projectEnvironment(snapshot)` returns an `EnvironmentView` (services with state, port, url, restarts, last error, `dependsOn` and `waitingOn`, plus edges, issues and freshness); `topologyLayout(spec)` returns `{ layers, nodes, edges }` from `serviceGraph`; `environmentReport(view, input, labels)` returns `DiagnosticsSection[]` and `renderDiagnosticsText(sections)` renders them. Pure functions over plain data, with every word of the report passed in as labels. `orderServices` and `isFinishedTask` (the services list's order) move here from the launcher page, and `serviceStateOf` maps a runtime's `ServiceSnapshot` into the projection.
- **`stopService(id)` and `startService(id)`.** `ApplicationRuntime` gains both beside `restart(id)`. `stopService` stops the service's dependents first, in reverse start order, and leaves its dependencies running. `startService` starts the dependencies that are not up first, in start order, then the service; a finished one-off dependency is not run again (unless its own dependency was stopped by `stopService`, which stops it too and makes it run again with that dependency) and dependents are not started; Start on a finished one-off runs that one-off again. `startService` rejects if the service is stopped before it is ready, and `stopService`, `startService`, `start()` and `restart(id)` run one at a time. `restart(id)` and `start()` now launch through the same queue: only the call that begins a restart is queued (its stop and relaunch proceed in the supervisor, so a `stopService` or `stop()` pre-empts it), and waiting for readiness happens outside the queue, so a Stop is never held up behind it. `stop()` is not queued and cancels every `start()`, `startService` and `restart(id)` launch queued before it.
- **The launcher page reads the projection.** Its services list (order, queued and waiting items, last error) and "Copy diagnostics" are built from the environment view instead of their own mapping. The report text is unchanged. Service cards gain Stop and Start buttons (new `stop` and `start` launcher labels, English by default).

## What's new in 2026.11.58

- **.NET 11 projects now run.** A project targeting `net11.0` builds and runs on a .NET 11 runtime, with C# 15 as its default language version and `NET11_0` / `NET11_0_OR_GREATER` defined. Projects targeting `net5.0` through `net10.0` keep running on the .NET 10 runtime, now the latest 10.0 patch (10.0.16). A project targeting anything higher, or an unknown framework, is refused with an error naming the supported frameworks.
- **The .NET runtime bundle holds one runtime per major.** `@seanhogg/builderforce-webcontainers-dotnet` keeps the .NET 10 runtime at its root, exactly the layout of 2026.11.57 (`manifest.json`, `_framework/`, `refs/`), and adds a `net11.0/` directory and a `frameworks.json` index. The `dotnet.bundleUrl` you pass is unchanged, and so is what it serves: an older runtime that loads this bundle gets the .NET 10 runtime, and a newer runtime that loads an older bundle (no `frameworks.json`) still runs net10.0 and below, but refuses net11.0 asking for the 2026.11.58 bundle. The bundle is larger, as it carries both runtimes.
- **C# 15 compiler.** Roslyn (`Microsoft.CodeAnalysis.CSharp`) moves from 5.0.0 to 5.12.0, the version that compiles C# 15 for net11.0. A `LangVersion` the bundled Roslyn does not know is now a build error, not a silent fall back to the latest language version.
- **`dotnet app.dll` picks the runtime from the build.** A build writes `<name>.runtimeconfig.json` beside the assembly; running the dll reads its target framework from it (else from a `net11.0`-style folder in its path, resolved against the current directory), so `dotnet p.dll` from `bin/Debug/net11.0` runs on .NET 11. With neither it runs on .NET 10 and says so on stderr; a framework the runtime does not support is an error.
- **Reproducible .NET builds.** The bundle is built with the .NET 11 SDK, with every runtime pack version pinned in `dotnet-host/runtimes.json` instead of following whichever SDK patch is installed.
- **Each runtime keeps its own browser cache.** The Cache API entry is named per framework, so a page that runs a net10.0 project and then a net11.0 one keeps both runtimes cached instead of evicting one for the other.
- **`moduleUrlSuffix` loader option.** A host that boots several .NET runtimes in one realm (tests, mainly) can give each boot fresh runtime and native modules. Without the option nothing changes; normal processes each run in their own worker.

## What's new in 2026.11.57

- **The side column follows the launch.** Services shows only when the launch actually runs services: the planned spec's services, so host-delivered `ai`/`connection`, object storage, declined resources and services disabled for the environment no longer leave an empty "No services" panel. When there are services it shows on every tab, Agents included. Info-only messages no longer hold the column open; with nothing to show it collapses and the main column takes the width.
- **Only the launched environment's issues are listed.** Warnings and infos for other environments collapse into one info line ("Promoting to … will need attention"), whose full text is in Copy diagnostics. Errors stay. Environment names with dots (`prod.eu`) are matched exactly. The validator itself still reports every environment.
- **Clearer `ai` reason on Cloudflare.** "Model calls there need an app-scoped token, which this target does not accept yet" replaces "It needs \"ai\": app-token".
- **Plugins see the active tab.** `LauncherPluginContext.activeTab` (`current()`, `onChange(listener) => unsubscribe`), with `LauncherActiveTab` exported from `/launcher/server`. A listener that throws is reported in Issues, naming the plugin, and the other listeners still run.
- **New labels** `promotionNeeds` and `tabListenerFailed` in `LauncherLabels`: a host that types its labels as the full interface must add them.

## What's new in 2026.11.56

- A package CDN fetch that throws a `TypeError` still fails that request. Subsequent requests bypass the service worker's module cache for the lifetime of that worker instance. HTTP error responses leave interception enabled.

## What's new in 2026.11.55

- **One source guard, browser-safe.** The policy behind `createGuardedSourceFetch` (https only, no credentials, no port, an exact allowlisted host, a 2 MB cap, a 10 s timeout, no redirects, no cookies) moved into `createSourceGuard`, exported from the new `@seanhogg/builderforce-webcontainers/source-guard` entry. It has no `node:*` or `Buffer` (byte counting plus `TextDecoder`), so a page that may call `fetch` itself uses the very same guard the launcher's Node handler does. `createGuardedSourceFetch` is now a thin wrapper over it; `SOURCE_FETCH_DEFAULTS` is re-exported unchanged.
- **A launch without a source handler reads as unavailable.** `launch.json` carries `sourceRelay: true` when the host passed `fetchSource`; without it the page's `HostRelay` has no `fetchSource`, so live sources report unavailable instead of failing on a 404.
- **The source guard honours a signal that is already aborted.** `createSourceGuard` carried a caller's later `abort` into its request but ignored a signal aborted before the call, so the read ran to its timeout; it now aborts at once.
- **`/__bf/source` forwards only `Accept`.** Any other request header is refused with a 400 (it used to forward everything outside a deny-list); the guard forwards `Accept` and nothing else.

## What's new in 2026.11.54

- **Live-source reads through the host.** The launcher page's CSP blocks third-party APIs, so `HostRelay` gains an
  optional `fetchSource(request: { url: string; headers?: Record<string, string> }): Promise<{ status: number;
  body: string; contentType?: string }>`. It travels the launcher's existing token-gated `/__bf` API like
  `forwardAi` (new route `POST /__bf/source`; `createLocalLauncher({ fetchSource })`; a 404 when the host has none).
  `createGuardedSourceFetch({ allowedHosts })` (from `/launcher/server`) is the handler a host should pass: https
  only, exact hosts from the host's allowlist, a 2 MB body cap, a 10 s timeout, no redirects, no cookies or
  credentials. The launcher is never an open proxy.
- **Public CDN files load in previews.** The preview document CSP now allows `https:` in `script-src`, `style-src`,
  `img-src`, `font-src` and `media-src`, so pages using the Tailwind CDN, Google Fonts, jsDelivr, unpkg or remote
  images render as written. `connect-src`, `form-action`, `default-src`, `frame-src` and `worker-src` stay
  egress-gated. ONE builder, `previewDocumentDirectives`, now lists the sources for both `previewDocumentPolicy` and
  `previewDocumentCsp`. Accepted residual: GET exfiltration through subresource URLs (each app's origin holds no
  session or secret). The dev server now answers 404 for any dot-segment path (`.env`, `.git/…`; `.well-known` excepted).
- **Failed loads reach the embedder.** The injected preview diagnostics report element load failures (stylesheet,
  script, image, media, frame) as console errors, once per URL, query and fragment stripped, capped per page.
  Preview message types moved to a leaf module (`previewMessageTypes`); exports are unchanged.
- **"Open in new tab" survives a sleeping worker.** A top-level navigation to a preview now waits up to 15 s
  (`navigationReattachWaitMs`) for its host tab to re-attach, re-asking every `reattachWaitMs`; framed previews and
  subresources keep the 3 s wait. On failure the tab gets an HTML page that names why (no host tab open / it did not
  reconnect) with a Retry link, instead of plain text. A page ignores re-attach requests while its last attach is
  unacknowledged, so a backgrounded host no longer churns its port.

## What's new in 2026.11.53

- **Launcher page plugins.** A host can hand `createLocalLauncher({ plugins })` its own ES modules (and
  stylesheets). The launcher serves them from the page's origin under `/launcher/plugins/`, lists them in the
  token-gated `launch.json` with their `config`, and the page calls each one's `activate(context)` once the
  application is booted. A plugin receives the parsed manifest and its resolved state policy, the runtime and
  application, the `env.*` tool port, the model relay, a Shield reporter and a panel beside the preview. A plugin
  that fails to load or activate is reported, and the launch goes on. Types: `LauncherPluginSource`,
  `LauncherPluginContext`, `LauncherPanel` and more, from `/launcher/server`.
- **Panels beside the application.** When a plugin adds a panel, the launcher shows a tab strip (`App` first). A
  plugin may ask to be the primary panel. Without plugins, the page looks exactly as before.
- **`capabilities.workforce`.** The declared agents as an organisation: objectives, departments and their leads, an
  autonomy mode every run is gated by, tools that always need a person's approval, a spend ceiling and how the
  launcher presents it (`world`). Membership is checked against `agents`.
- **`capabilities.intelligence`.** The sources an environment watches (a `connector` key the host resolves, a
  schedule, on or off) with a usage policy that defaults to the conservative choice: kept 30 days, never used for
  training or commercially.
- **Workforce event triggers.** An agent can start on `{ "event": "opportunity.detected" }`, an event on the
  environment's bus, alongside `manual`, `cron` and `{ service, event }`.

## What's new in 2026.11.52

- **State management is on by default (opt-out).** One setting, `capabilities.state.durability` (`durable` by
  default, or `ephemeral`), now controls what an environment keeps across reloads and closed tabs, in the core, the
  IDE launcher and hosts. Postgres and Redis resources follow it unless they set `persistent` themselves, so an
  unset Postgres resource now keeps its data (previously in-memory). In an `ephemeral` environment, a durable
  `transcripts`, `checkpoints` or `tempFiles` value is a validation error instead of being silently ignored.
  `resolveStatePolicy`, `resourcePersistent`, `StatePolicy` and `StateDurability` are exported from `/manifest`.
  Upgrade notes: README › Upgrade notes.
- **`requestPersistentStorage()`** asks the browser not to evict the origin's IndexedDB and reports `persisted`,
  `best-effort` or `unavailable`. It never throws. The IDE launcher calls it when any database is persistent.
- **`createEnvironmentRecovery` takes `durability: 'durable' | 'ephemeral'`.** `local` still works.
- **The README describes state accurately.** A new "State and persistence" section says what is kept, where, when
  it is written, and what the host must wire up. It replaces the claim that recovery restores everything on its own.

## What's new in 2026.11.51

- **Async lowering accepts `@babel/standalone`.** Set `BFWC_ASYNC_CONTEXT_LOWERING` to the package name (the older
  `BFWC_ASYNC_CONTEXT_SWC` still works). SWC 1.16.30 drops the return of async arrows that use `super`
  (swc-project/swc#12883), which made Next 15 dev answer every page with 404.
- **Apps that forbid framing now show in the preview.** Next, Rails, Django and helmet send `X-Frame-Options` or
  `frame-ancestors 'self'` by default, which left the preview pane blank. The host now vouches for the pages that
  may frame its previews (`ancestors` on the relay and `sw.js` URLs, the host page's origin by default, or the
  `previewFrameAncestors` option). When an app's response carries framing controls, the service worker replaces
  them with `frame-ancestors 'self' <those pages>`, which is always enforced, even in report-only mode. Responses
  without framing controls are unchanged. Embedders that serve `sw.js` must allow the new `ancestors` key and refuse
  any entry they do not vouch for, and must upgrade that gate before the runtime (README › Upgrade notes). A
  `sw.js` URL without `ancestors` leaves the app's own framing headers as they were.
- **A slow dev server no longer takes the preview down.** The page now acknowledges each request (`accepted`).
  After that, the request may take up to `responseTimeoutMs` (290 s from when it was routed) to answer, which covers a
  dev server compiling a route on first request. If it doesn't, it gets a 504 "The preview server did not answer
  in time." and the request is cancelled on the page; other requests are not affected. Only a page that never
  acknowledges within `timeoutMs` (30 s) is treated as gone and has its port released, as before.

## What's new in 2026.11.50

- **Services that opt in get per-request async context.** A service can ask for per-request context, and a guest SWC
  compiler provides it, so values belonging to overlapping requests stay separate after an `await` or a timer. This
  is demonstrated with overlapping requests that each read back their own value after both kinds of boundary.

## What's new in 2026.11.49

- **Large binary writes are much faster.** Appending binary data to the virtual file system no longer costs more as
  the file grows. Writing 32 MiB in 16 KiB appends, including the SHA and the read-back, took a median of 47.126 s
  before and 0.197 s now (three samples each, equivalent bytes).
- **Node's `promisify` returns the first success argument.** Callbacks that pass several success values resolve with
  the first one, which is what Next's font resolver expects.
- **The launcher includes the runtime `dist` for package manifests that declare an entry there.** Explicit
  `ignoredDirs` and `.gitignore` are still honored.

## What's new in 2026.11.48

- **The loading panel follows the launch.** While files are read it shows the folders as before; once the read is
  done it collapses to one summary line and shows the services of the current step instead: installs and migrations
  during "Install and prepare", the long-running services while they build and start. Each row says its state
  (finished, failed, starting, running, restarted N×), how long it has taken (frozen when it settles, counted afresh
  after a restart) and its latest output line. The progress bar follows the step.

## What's new in 2026.11.47

- **The launcher says which version is running.** The page header shows a `WebContainers <version>` chip, and
  "Copy diagnostics" prints `Runtime: builderforce-webcontainers <version>` under Application, so you can tell at a
  glance whether a launch window runs the build you expect.

## What's new in 2026.11.46

- **The launcher waits for your website, not the first thing that listens.** The default preview is the service marked
  `"preview": true`, else the first frontend or site, and the loading panel stays up until that service is running. A
  backend that starts first no longer takes over the preview or ends the loading panel.
- **You can see services start.** The "Start services" step reads "3 of 4 running · starting: web". The log adds one
  line per service as it becomes ready ("documents ready (port 8788)") or finishes ("migrate finished"), also after the
  panel has gone, and Copy diagnostics lists each service's time under "Launch timings".
- **While the website is down the preview says so.** "web is starting…", "web is restarting…" or "web stopped: see its
  Logs", instead of an empty frame.
- **A backend in the preview shows its health check.** Choosing an API Worker frames its readiness path (for example
  `/health`) instead of "/", which it does not serve, and the preview title says so. Picking a card during loading
  ends the loading panel.

## What's new in 2026.11.45

- **The launcher no longer freezes while reading a large project.** On Node 26 the read stopped after about 8 MB
  (166 files in the Builderforce project) and the page sat at 0% forever: Node drops the response's `drain` event
  when the socket empties first. The launcher now waits on the socket itself (and on the response handing its bytes to it), so every file arrives and a slow page still holds the read back.
- **Refreshing the launcher page restarts the launch.** A refresh used to show "This launch link has no token". The
  page now keeps the launch token in that tab's session storage (same origin, gone when the tab closes, still kept
  out of the address bar and history), restarts the launch and says the page was reloaded.
- **A tab from a restarted launcher says so.** Refreshing a tab whose launcher was restarted on the same port now
  shows "This launch has ended: the launcher was restarted. Open the new link bfwc-launch printed." instead of a
  raw 403. A cut-off link no longer falls back to the previous launch.

## What's new in 2026.11.43

- **The launcher shows what it is loading.**
  - A loading panel replaces "Reading files". It shows the launch steps (read files, install and prepare, build,
    start). While the project is scanned it shows the files found so far. After that it shows a bar with files, MB
    and time left, and a table of the top-level folders with the services that use each one.
  - It also shows the file being read now, the folders that are never read, and a note that a first launch is slow.
  - Every service in the manifest is listed at once as "Waiting for files" or "Queued". Tasks come first, then
    databases, then services. A "Hide finished (N)" filter hides tasks that completed.
  - The Logs panel and Copy diagnostics now carry `[launcher]` progress lines and a "Launch timings" section.
  - The header shows the Builderforce mark, which is also the tab icon.
- **Choosing the website to preview.** A project with several websites gets a site switcher and URL bar at the top
  of the preview.
  - `"preview": true` on a service makes it the default. At most one service may set it, and it must have a port and
    not be a database.
  - With none set, the preview opens the first frontend that is serving.
  - API workers stay under Services and are not offered as websites.
  - The choice is not remembered between launches.
- **Reloads and lost connections.**
  - Reloading the page restarts the launch and says so.
  - The launcher keeps its last project scan until a file changes, so a reload does not scan the project again.
  - If the launcher process is gone, the page says the connection was lost instead of waiting forever.
- **`/__bf/files` streams the project.**
  - The answer is newline-delimited JSON (`application/x-ndjson`), not one document. It sends `scan` progress lines
    while the project is walked, then a `plan` line (total files and bytes, the top-level folders with the services
    that read them, the directories never read), then one `file` line per file, then an `end` line with `skipped`
    and `capped`.
  - A stream that stops before `end` is an error.
  - The client signature is `LaunchClient.files(first, options, onProgress?, onPlan?, onScan?)`.
  - If the page goes away, the server stops reading, including during the walk. A database service is never named
    as a reader of project folders.
  - The scan makes about half as many filesystem calls per file.
- **Recovery:** a checkpoint can now hold an `append` operation (a log file growing in place). A runtime older than
  2026.11.43 cannot restore such a checkpoint. `PERSISTED_FORMAT_VERSION` is unchanged, because it is shared with the
  agent and hierarchy stores and bumping it would discard them.

## What's new in 2026.11.42

- **Edits saved while the launcher reads the project are no longer lost.** The launcher page now subscribes to
  project changes before it requests the file snapshot, holds every change until the runtime has booted, and
  applies the held changes last, so the newer content wins. Before, a file saved during the 1–2 minute read never
  reached the runtime, and a service kept rebuilding old code on each restart. Held changes are coalesced to the
  last state of each path. A change stream that doesn't open within 10s is reported and no longer blocks the
  launch. (`followLiveSync`; `startLiveSync` was removed.)
- **Startup in Builderforce.ai:** with 2026.11.41's prepared and cached bundles, an api-only launch is ready in
  426s on a fresh browser profile and in 216s on the next launch in the same profile, which reuses the Worker
  bundles and the database.

## What's new in 2026.11.41

- **A large project no longer stops a service from starting.** Each process used to receive one blob holding the
  whole page file system (1.5 GB for Builderforce.ai), which the browser refused to read. A process now reads only
  what its view can see, a file at a time, from a stored content pack (`contentStore`, `storedPack`).
- **Workers services start sooner.** A Worker bundle is cached by its inputs (`bundleStore`), bundles are built
  ahead while a service's dependencies (installs, migrations) still run (`preparedBundles`), and bundles run one at
  a time instead of competing for the bundler. In Builderforce.ai the api is ready at 495s instead of 547s.
- **Module resolution reads each `package.json` once.** Manifests are cached by file version, including the answer
  that a `package.json` does not exist.
- **Known limit:** a large Next.js page can still take longer than a service's readiness window to compile the
  first time; that is being worked on.

## What's new in 2026.11.40

(2026.11.39 was tagged but never published: its release failed its own checks.)

- **A persistent database applies a large schema in seconds, not tens of minutes.** The database worker flushed
  to IndexedDB after every protocol message, so each statement inside a transaction paid a full flush (about 0.3s
  each once a few hundred tables exist). It now flushes once per commit, and still before the commit is acknowledged.
- **A CLI that loads a prompt library no longer hangs after it finishes.** `readline.emitKeypressEvents` attached a
  stdin `'data'` reader at once, which held the process open forever (drizzle-kit wrote its SQL, then never exited).
  As in Node, the reader is now attached only when a `'keypress'` listener is added, and removed with the last one.
- **A process no longer exits while it awaits a `fetch` body.** `response.json()`, `text()`, `arrayBuffer()`, `blob()`,
  `bytes()` and `formData()` now keep the process alive until they settle, for loopback and network responses alike.
  Before, a body that arrived after its head could let the process exit with code 0 mid-`await` (a Neon HTTP query
  stopped a schema apply part-way).
- **`esbuild.transformSync` works without cross-origin isolation.** A module-patch registry (`node/modulePatches.ts`) patches `esbuild` / `esbuild-wasm` on first load so `transformSync` runs through a sucrase-backed sync transform (`node/syncTransform.ts`), which unblocks drizzle-kit, tsx's register and esbuild-register. Every process now defaults `ESBUILD_WORKER_THREADS=0`; on a cross-origin-isolated host the real `transformSync` / `buildSync` run over `execFileSync` unchanged, and without isolation `buildSync` throws `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`. `define` rewrites code tokens only, and a leftover `import.meta` becomes `({})` under `cjs` with a warning. `require` now probes the live `Module._extensions` (so a `.ts` hook makes `require('./x')` find `x.ts`, `./dir` find `dir/index.ts`). A `Worker` given a `MessagePort` now throws the same code instead of a `DataCloneError`. Adds the `sucrase` dependency to the core package: about 640 KB unminified, pulled into `process-worker` and the check worker.
- **The launcher reads a large project's files concurrently.** `/__bf/files` read every file one after another, so a
  ~30,000-file project stayed on "Reading the project files…" for over 30 minutes; files are now probed and read 32 at a
  time, with the same order, caps and containment. `.vscode-test`, `.wrangler`, `.turbo` and `.gradle` directories are
  no longer read.
- **The launcher honors `.gitignore`.** The project snapshot and the change watcher skip what the root and nested
  `.gitignore` files and `.git/info/exclude` ignore (negation included), so generated output a git clone would not have
  no longer uses up the 200 MB budget. `.env`, `.env.*` and `.dev.vars` are still sent. Adds the `ignore` dependency. Editing a `.gitignore`
  while the launcher runs applies to later changes; files already sent stay until the page relaunches.
- **A service's linked local packages are read with it.** The `first` roots are expanded on the launcher with each
  `link:` / `file:` directory of the service's `package.json` (transitively, inside the project, at most 64), so a
  `link:../packages/x` dependency is present when the install runs. `workspace:` specs are not followed. The 64-package
  cap applies to each service, not to the whole project, and a service that is cut short says so.
- **A large ES-module bundle loads in seconds.** Converting ESM to CommonJS copied the whole source once per edit, so a
  21 MB Worker bundle with tens of thousands of rewritten imports never finished loading and its service timed out.
  One linear `applyEdits` (`sourceEdits.ts`) now serves both the module loader and the Angular compiler.
- **The launcher page no longer runs out of memory on a large install.** The page's file system keeps text as UTF-8
  bytes behind a 64 MB decoded-string cache (`createPageFileSystem()`), so the page heap after installing a
  1,100-package app is about 77 MB instead of 1.4 GB.
- **Service bindings.** The Workers runtime reads `[[services]]` from the wrangler config and gives `env.<BINDING>` a
  `Fetcher` to the sibling manifest service. A missing target, a target without a port, a missing `dependsOn` edge
  and a named entrypoint (not supported yet) each fail startup with a reason.
- **A module the in-browser bundler cannot parse is loaded unbundled.** A module that overflows esbuild-wasm's parser
  (pdf.js's long comma expression) is marked external, the verdict is cached by content hash, and the bundle is re-run.
- **Declared reads.** A manifest service may read paths outside its root only when it declares them in
  `reads: ["/scripts/lib"]`. They are read-only and keep the secret-file filter. A refused file operation is logged
  once per directory.
- **Private HOME and TMPDIR per service.** `HOME`, `TMPDIR`, `TMP` and `TEMP` point at `/.bfwc/home/<app>/<service>`,
  which only that service's processes can see. Each Worker service owns `/.bfwc/workers/<service>/`.
- **The launcher reads only what services can see.** The project read is limited to service roots, linked packages,
  declared reads and shared root files (`/__bf/files?only=1`).
- **Next.js runs in the Node runtime.** The edge-runtime builtins it exports now exist: `buffer.File`, `isUtf8`,
  `isAscii`, `resolveObjectURL`, the `stream/web` classes, the `events` listener helpers and the `zlib` constants.
  `vm` puts a script's top-level function declarations on the context, `this` is the context's global at top level,
  and `in` checks on `globalThis` are accurate. One difference from Node: reading a name that was never declared
  gives `undefined`, not a `ReferenceError`. `@parcel/watcher` is patched to a polling stand-in.
- **A failed process worker says why.** The failure carries its cause instead of "Process worker failed".
- **Known limit:** a project whose files total about 1.5 GB cannot yet be handed to a process (the browser refuses
  to read a blob that large), so such a Next.js service exits at start. A scoped, per-file read is in progress.

## What's new in 2026.11.38

- **Mobile web runtimes: `expo` and `capacitor`.** `createMobileWebProvider(runtime, 'expo' | 'capacitor')` runs the web
  target of a mobile app as a Node service; a direct `expo start` gets `--web`. Native commands (`expo run:android`,
  `cap run`, `eas build`, `flutter`) are declined with a reason, so a host can use another target. Whether Metro runs in
  the browser runtime has not been verified yet.

## What's new in 2026.11.37

- **`vite build` no longer overflows the stack in esbuild.** esbuild's loader routes `crypto.getRandomValues` to
  `require('crypto').randomFillSync`, which called back into it until `RangeError: Maximum call stack size exceeded`.
  The runtime now draws randomness from the host's own WebCrypto, captured before guest code runs.

## What's new in 2026.11.36

- **`composer install` no longer hangs on a stalled download.** Each Packagist, dist and jsDelivr request in the PHP
  runtime now has a time limit, and a timeout or a rate-limited or unavailable answer is tried again, up to three times.
  A request that never answers fails the install with its URL.
- **A failed package lookup is asked again.** It is no longer remembered for the rest of the session.

## What's new in 2026.11.34

- **A large repository no longer starts without a service's files.** The launcher reads each service's folder before the
  rest of the project, then the rest breadth-first, so the file and size caps no longer drop an `api/wrangler.toml`.
  `/__bf/files` takes the folders as repeated `first` parameters.
- **"Copy diagnostics" stays small enough to paste.** The report lists up to 200 issues, worst first, and the latest 500
  log lines, and counts what it leaves out.
- **A project over the launcher's limits no longer floods the issue list.** Files past the file-count or total-size
  cap are now one line with a count (`ProjectSnapshot.capped`). `skipped` lists only files left out for their own reason.

## What's new in 2026.11.33

- **Run a Cloudflare Worker, with its database, in the browser.** A new `workers` runtime runs a Worker project from its
  `wrangler.toml` without workerd: KV, R2, Durable Objects (storage, alarms, WebSockets) and vars, with Containers
  answering 503. The database port now also speaks Neon's SQL-over-HTTP protocol, so `@neondatabase/serverless` reaches
  PGlite, and a backend gets `DATABASE_HTTP_URL` beside `DATABASE_URL`.
- **Postgres extensions and env references.** A manifest Postgres resource's `extensions` (`vector`) now loads into
  PGlite, and a service's `env` may reference variables it receives (`${DATABASE_URL}`); a frontend can never resolve a
  credential through one.

## What's new in 2026.11.32

- **ASP.NET apps boot in the browser again.** MVC and Kestrel load six framework assemblies indirectly, and the
  WebAssembly SDK was writing the wrong file under their names, so boot failed its integrity check. The runtime now
  references them directly. The build also checks every boot asset against the hash it is announced with, so a
  mismatched .NET bundle fails the release instead of reaching your app.

## What's new in 2026.11.31

2026.11.30 was published from a release commit cut on an older base and carried only process-tree cancellation.
2026.11.31 is everything on `main` since 2026.11.29, including that cancellation.

- **Manifest Redis runs real Valkey.** A manifest's Redis service and the durable queues built on it now run Valkey on
  private browser service ports, so queue state survives a crash and is recovered on restart.
- **Manifest services get private S3 object storage.** Buckets are provisioned per application with strict IndexedDB
  durability: a write is acknowledged only once it is stored.
- **Launcher diagnostics show what is running.** The launcher report includes running resource counts and the shield
  events scoped to the application.
- **Cancelling a process cancels its whole tree.** Child processes stop with their parent (released as 2026.11.30).

**Breaking: `./ml` no longer owns inference, memory or model-store code.** Each capability has one owner; import it
from there. `@seanhogg/builderforce-local-inference` is now a dependency of `packages/browser`.

| Removed from `./ml` | New owner import |
|---|---|
| Knowledge-memory API | `@seanhogg/builderforce-memory/knowledge-memory` |
| `estimateTokens` | `@seanhogg/builderforce-memory/tokens` |
| `probeRuntimeCapabilities`, `probeRamBytes`, `probeStorageQuotaBytes` | `@seanhogg/builderforce-brain-embedded` (runtime capability probes) |
| `createInferenceClient`, the inference backends, `MOCK_VOCAB`, the worker hosts | `@seanhogg/builderforce-brain-embedded` (`pageEngines/`) |
| KV prefix cache, adaptive CPU/GPU controller and online learner exports (`kv`, `adaptive`, `learning`) | `@seanhogg/builderforce-brain-embedded` (`execution/`) |
| The `./ml/worker.js` export | `@seanhogg/builderforce-brain-embedded` page-engine workers |
| `createModelCache`, `createMemoryModelCache`, `ModelCache`, `ModelCacheEntry`, `ModelCacheOptions`, `ModelCacheValueFormat` | `createIdbModelStore`, `createMemoryModelStore`, `ModelStore`, `ModelStoreEntry`, `IdbModelStoreOptions`, `ModelStoreValueFormat` from `@seanhogg/builderforce-local-inference` |

- **The residency spill sink and the weight-footprint helpers use the owner.** `createModelCacheSink({ cache })` takes
  any `ModelStore`. `bytesPerParam` and `estimateWeightBytes` are still exported from `./ml`, now re-exported from
  `@seanhogg/builderforce-local-inference` (identical values, including the q4 default). Existing browser storage is
  unchanged: the IndexedDB adapter defaults to the same database (`bfwc-inference-models`), object store (`models`),
  version (1) and `bfwc-resident:<id>` keys, so weights cached by earlier versions are still found.

## What's new in 2026.11.29

2026.11.28 was published before these changes were committed; 2026.11.29 is the same code, committed and tagged, plus
the `state` capability.

- **A `state` capability sets how each kind of environment state persists.** `capabilities.state` takes `source`
  (`journal` or `snapshot`), `transcripts` and `checkpoints` (`durable` or `none`) and `tempFiles` (`ephemeral` or
  `durable`); an absent key takes its default. Secrets are never configurable: they are always secure references and
  never snapshotted. `BUILTIN_CAPABILITIES` now lists `agents`, `child-runtimes` and `state`, and the manifest schema
  describes every built-in capability from that registry.
- **The AI gateway follows the application's lifecycle, and a child's relay can only narrow.** `stop()` now closes the
  gateway port and the next `start()` reopens the same port (the env computed at construction stays valid); `start()`
  throws `AI gateway port <n> is taken.` if it was taken meanwhile and never moves. `bodyChunks(body)` yields a relay
  response and cancels the upstream body when the consumer hangs up, so an abandoned completion stops streaming (and
  billing); the launcher page relay uses it, and adapters should too. `narrowHostRelay(parent, ceiling)` and
  `createChildRuntimes({ hostRelay, aiCeiling })` hand a child a relay limited to the ceiling's resources and models; a
  child with no ceiling gets no relay.
- **A code-scanner port for the Security Shield.** `security.scanner` (a `CodeScanner`, trusted embedder config) is asked
  about code before it runs: each `npm install` package BEFORE anything is written (a block or quarantine verdict throws
  `InstallBlockedError` and leaves no half-installed package), each file a process writes (debounced, batched; a refused
  version of the file cannot be spawned, and a rewrite unblocks it) and so each spawn of a blocked file (`SpawnRefusedError`).
  New shield reason codes: `code.blocked` (quarantine) and `code.scan_incomplete` (monitor); evidence is the path, rule ids
  and score, never content. `security.onScanIncomplete` (`'warn'` default, or `'refuse'`) decides what an unfinished scan
  does to an install. A scan that cannot finish is never reported as clean. Without a scanner nothing changes. The package
  imports no scanner: the page injects one.

## What's new in 2026.11.27

- **Agents' models reach the services that use them.** A backend service that
  declares an `ai` resource now gets `AI_BASE_URL` (or `<ID>_AI_BASE_URL` when
  it uses several) pointing at an OpenAI-compatible port inside the
  environment. `startApplicationRuntime` serves it from a `hostRelay` you pass;
  the relay attaches the signed-in session on the host side, so no key or
  token ever enters a process's environment. The port belongs to its service
  alone: a dependent service, a preview origin and the platform cannot reach
  it, and it closes on `dispose()`. A model outside the manifest's allowlist
  is refused before the relay is called, and a relay that fails answers 502.
  `PreviewRuntime.listenHttp` and `PortRegistry.listenExclusive` are the new
  seams.
- **The local launcher can relay models.** `createLocalLauncher({ forwardAi })`
  serves a token-gated `POST /__bf/ai` on the page origin only (never on a
  preview origin) and `launch.json` reports `aiRelay`. The launcher page builds
  the `HostRelay` for you.
- **Launcher options.** `frameAncestors` lets a VS Code webview or embedding
  site frame previews (exact https or `vscode-webview` origins; a wildcard or
  http origin throws). `ignoredDirs` leaves named directories out of the file
  API and live sync, beside the built-in ones.

## What's new in 2026.11.26

- **Launch a single HTML page.** `createLocalLauncher({ page })` takes a
  project-relative, top-level `.html`/`.htm` page. It is served at `/`, and its
  relative CSS, script and image links resolve against the project directory.
  The page is validated at start: it must be contained in the project (symlinks
  are resolved), top level, HTML and present. A bad page throws
  `LaunchPageError` with a `code` (`not-relative`, `not-top-level`,
  `not-html`, `missing`, `directory`, `outside`).
  `detectProject(fs, { page })` serves that document and never falls back to
  `index.html`.
- **Bare dev-server commands start the instant preview.** A service whose
  command is `vite`, `react-scripts`, `craco` or `ng`, with nothing installed,
  now hands off to the in-browser DevServer. Before, it failed with
  "command not found". An installed binary in `node_modules/.bin` still runs as
  itself, with the terminal's size, raw keystrokes and resize. With neither a
  preview nor a binary, the command exits 127.
- **Fix: `once('data')` on stdin now reads input.** `EventEmitter.once` now
  goes through `on`, as in Node. A program that reads stdin with a one-shot
  listener (`process.stdin.once('data', …)`, as prompt libraries and dev-server
  shortcuts do) starts the stream and gets its input. Before, it exited at
  once with nothing read.

## What's new in 2026.11.25

- **Stable application identity from the manifest name (W10).**
  `toApplicationSpec` passes the manifest's optional `name` to `ApplicationSpec`.
  The runtime derives `applicationId` from the project ID and application name,
  so two named applications in the same project get distinct IDs even with
  identical services. Each ID persists across launches and service changes.
- **Compatibility.** Unnamed applications retain their existing service-based
  IDs. Existing lease and recovery storage keeps its keys. Previously launched
  named applications get a new preview origin on upgrade. Browser data tied to
  the previous origin stays there. See the [upgrade notes](README.md#upgrading-to-20261125).

## What's new in 2026.11.24

Autonomous agents now run inside the environment. See
[Autonomous agents inside the environment](README.md#autonomous-agents-inside-the-environment).

- **Manifest v1 `capabilities` and `agents`.** Agents are declared by role or
  workload, never by model id (`agent-model-id`). `capabilities.agents` sets the
  ceilings, and a declaration above one is a `policy-widening` error. Triggers
  are `{ manual }`, `{ cron, timezone? }` and `{ service, event }`. The JSON
  Schema covers both fields.
- **`@seanhogg/builderforce-webcontainers/agents`.** It has
  `createEnvironmentToolPort`: the `env.*` tools, with allowlist,
  idempotency-key, path and service checks, and typed refusals reported to the
  Shield. It also has the `AgentHostPort` contract, `createRuntimeAgents`
  (`runtime.agents.list|start|steer|cancel|status`), `createAgentsCapability` and
  `createChildRuntimes`.
- **`/recovery`.** `createEnvironmentRecovery` restores the file system, the
  database and services after a crash, under one runtime lease.
- **`/app`.** `createJobScheduler` fires `jobs` and agent cron triggers under
  the runtime lease.

## What's new in 2026.11.11

- **The manifest location is checked.** The launcher page now shows a notice
  when it reads a root `builderforce.json` or `bfwc.app.json` from an older
  version: move it to `.builderforce/builderforce.json` (`/manifest move`). A
  manifest whose real path leaves the project, such as a `.builderforce` linked
  elsewhere, is refused and never read, and the launch stops with that reason
  (not "run /manifest init", which would write through the same link). Reads
  go through the same contained reader as the project file API, capped at
  1 MiB. A `.builderforce` that is a file, or a
  manifest path that is a directory, counts as missing instead of failing the
  launch. A manifest that is there but cannot be read (no permission, over
  1 MiB) stops the launch with the reason; a stale root file is never read in
  its place. Three new overridable labels: `legacyManifestLocation`,
  `manifestOutsideProject` and `manifestUnreadable`.
- **`paths` are validated.** An empty or absolute `paths.logs`,
  `paths.diagnostics` or `paths.methodology`, a `..` segment, or an unknown key
  is an `invalid-path` (or `invalid-value`) warning. `parseManifest` leaves it
  out, so the default under `.builderforce/` applies.
- **The launcher names the project after its directory.** With the manifest in
  `.builderforce/` and no `name`, the header showed ".builderforce".
  `LaunchInfo.projectDir` now carries the project directory.
- **Links from outside the browser open a preview root only.** A link in mail
  or chat (`Sec-Fetch-Site: none`) opens `/__bfwc/<id>/` or
  `/__bfwc/<id>/__port/<n>/` through `/preview`. A deeper path, a query or a
  fragment gets a 404 or a 403, so a link cannot drive a request into the
  running app.
  The launcher's own "Open in new tab" is unchanged.
- **Eval-free export names.** String-literal export names
  (`export { x as "a-b" }`) are decoded without `eval`, like import specifiers
  in 2026.11.10.

## What's new in 2026.11.10

- **Launcher previews render.** A React app run by `bfwc-launch` showed an
  empty frame with only the badge: the dev server sent its modules with bare
  imports (`react`, `react/jsx-runtime`) left in, and the browser refused them.
  es-module-lexer decodes each import specifier with `eval`, which the launcher
  page's CSP forbids, so every specifier came back empty and none was rewritten.
  Specifiers are now decoded without `eval`, so imports
  are rewritten to the package CDN under any CSP. The CSP itself is unchanged.
- **"Open in new tab" works.** A preview opened in its own tab (the launcher's
  link, or the `Local:` URL Vite prints) answered "Not found.". Preview origins
  are a different site from the launcher page, so the relay's service worker
  lives in the launcher page's storage partition, and a top-level tab on a
  preview origin has none. The preview origin now redirects such a tab to the
  launcher page's new `/preview?src=<url>`, which frames the preview full size
  under the same partition, served by the running launcher tab. The page runs
  no script, holds no token, and frames only this launcher's preview origins.
  Only the user can open it, never another site: the redirect happens only for
  a tab the user opened (`Sec-Fetch-Site: none`) and carries a 60-second ticket
  signed for that one URL, and `/preview` otherwise answers only the launcher
  page's own link.
  A framed preview that loads before its service worker is active gets a small
  bootstrap page (one hash-pinned script) that reloads once the worker is
  active, or says the preview is not running. Three new overridable labels:
  `previewStarting`, `previewNotRunning` and `previewInvalid`.
- **The manifest lives in `.builderforce/`.** `.builderforce/builderforce.json`
  is the canonical manifest (`./manifest` exports `locateManifest` and
  `manifestWritePath`; `bfwc-launch` reads it there). A root `builderforce.json`
  or `bfwc.app.json` is a deprecated fallback: still read, never written. The
  manifest gains `paths` (`logs`, `diagnostics`, `methodology`), each
  project-relative inside the project, defaulting under `.builderforce/`.

## What's new in 2026.11.9

- **A manifest `command` is a command line.** `npm install`, `npm run dev` and
  `uvicorn main:app --host 0.0.0.0` are split into the program and its
  arguments, ahead of any `args`. Before, the whole line was taken as one
  program name and the service exited 127 ("command not found"). Quotes group
  words (`"/path with space/node" server.js`). A job's `run.command` is read
  the same way.
- **Shell lines.** A line that needs a shell (`&&`, `|`, redirects,
  `FOO=1 cmd`, `$VAR`) runs as `bfsh -c <line>` for a node service on the
  browser target. Anywhere else it is a typed issue, not a mangled command.
- **New manifest issue codes.** `shell-command-unsupported` (the line needs a
  shell its runtime or target does not have), `shell-command-with-args` (a
  shell line cannot also take `args`; put the whole line in `command`) and
  `command-backslash` (a warning: an unquoted `\` the shell drops, so use
  forward slashes in paths). An unterminated quote is an `invalid-value`.
- **The node decline list sees inside shell lines.** `cd infra && docker compose up`,
  `sh -c '…'`, `bash -e -c '…'` and command substitutions are unwrapped, so a
  declined program (Docker, `wrangler dev`) is declined wherever it appears.
- **"Copy diagnostics" on the launcher page.** One button copies a report of
  the launch: header, status, services, problems and every buffered log line,
  with credentials redacted. Its text comes from three new overridable labels:
  `copyDiagnostics`, `copyDiagnosticsDone` and `copyDiagnosticsFailed`.
- **Broader credential redaction.** The shield's `scrubCredentials`, which
  scrubs security event evidence (`scrubString`) and the copied diagnostics
  report, now catches any key ending in a secret word (`GITHUB_TOKEN=`,
  `DB_PASSWORD=`, `OPENAI_API_KEY:`), quoted JSON keys
  (`"token":"…"`), and `Authorization` headers of any scheme.
- **Diagnostics.** `runtime.diagnostics()` returns one load report: phase
  timings (runtime start, service worker ready, compiler load, preview first
  paint), package CDN request count, total time and errors, requests per
  origin, the slowest requests (origin only, never a URL), recent CSP
  violations, a cold or warm cache, and `unavailable` for what could not be
  measured. See [Diagnostics](packages/browser/README.md#diagnostics).
- **CSP violations on the host page.** `runtime.onCspViolation(listener)`
  reports which origin the preview's policy blocked and under which directive.
  Paths are never forwarded; reports are deduplicated and capped. See
  [Preview origin headers](packages/browser/README.md#preview-origin-headers).
- **Report-only previews for migrations.** `previewCspMode: 'report-only'`
  reports violations without blocking. It turns the protection off, so your
  `sw.js` gate must allow it deliberately (Builderforce never does).
- **A custom package CDN joins the preview CSP.** A `cdn` factory declares
  `origins` and the runtime adds them to the preview egress;
  `createEsmShCdnFactory({ origin })` does this for an esm.sh mirror. A custom
  CDN with no `origins` logs one warning instead of producing a blank page.
  See [Since 2026.11.9](README.md#since-2026119).
- **Laravel's `php artisan serve` runs.** A Vite frontend, a Laravel API and
  Postgres start end to end as one application, and a setup step's output
  (`composer install`, `npm install`) ends with its last line before a service
  changes state. See
  [Example: a Vite front end, a Laravel API and Postgres](packages/browser/README.md#example-a-vite-front-end-a-laravel-api-and-postgres).
- **Hosting.** The .NET runtime bundle installs from npm as
  `@seanhogg/builderforce-webcontainers-dotnet` ([.NET](packages/browser/README.md#net)),
  and [Assets fetched at runtime](README.md#assets-fetched-at-runtime) lists every
  origin the runtime downloads from, for strict-CSP and offline hosts.
