# @seanhogg/builderforce-webcontainers-core

The runtime-agnostic half of
[BuilderForce Runtime](https://github.com/SeanHogg/builderforce-webcontainers):
everything that needs no browser, so it also runs and tests in Node.

- **Dev server.** Turns a project held in a `VirtualFileSystem` into
  browser-ready responses: compiled ES modules, CSS/JSON/asset wrappers and the
  HTML document. It never listens on anything; you call `handle(path, search)`.
- **Production build, type-check and lint** over the same files.
- **npm installer and process kernel** that the browser runtime runs Node programs on.
- **App manifest, application spec and environment view** for multi-service apps.
- **Capability and agent contracts** shared by every host.

```bash
npm install @seanhogg/builderforce-webcontainers-core
```

## Where this fits
Part of BuilderForce's **Idea → Make → Run → Measure → Reach** method ([definitions](https://github.com/SeanHogg/Builderforce.ai/blob/main/docs/specs/README.md)). This package serves **Make** and **Run**.

## Quick start

The example below passes in your own `esbuild`; it is not a dependency of this
package, so install it separately (`npm install esbuild`).

```ts
import * as esbuild from 'esbuild';
import { VirtualFileSystem, DevServer, createEsbuildTransformer } from '@seanhogg/builderforce-webcontainers-core';

const fs = new VirtualFileSystem();
fs.writeTree({ 'index.html': '...', 'src/main.tsx': '...' });
const server = new DevServer({ fs, transformer: createEsbuildTransformer(esbuild), base: '/preview/' });
const res = await server.handle('/src/main.tsx'); // { status, headers, body }
```

Components compile through the `ComponentCompilers` port: Vue and Svelte by
file extension, and Angular 17–20 (standalone, JIT) for the TypeScript of a
project depending on `@angular/core` — see `angularCompilerFor` and the
[browser README](../browser/README.md#angular) for what is supported.

## API overview

Exported from `src/index.ts`:

| Area | Exports |
|---|---|
| File system | `VirtualFileSystem`, `VfsSnapshots`, `mountSnapshot`, `rootedFileSystem`, `exportZip`, `importZip` |
| Dev server | `DevServer`, `detectProject`, `readProjectConfig`, `ModuleGraph` |
| Compile | `createEsbuildTransformer`, `createEsbuildBundler`, `compileScript`, `compileComponent`, `compileStylesheet`, `rewriteImports` |
| Build | `buildProject`, `createBuildHost`, `findHtmlEntries`, `rewriteBuiltHtml` |
| Hot updates | `hotUpdateScript`, `usesReactRefresh`, `planUpdate` |
| Packages | `createEsmShCdn`, `loadPackageManifests`, `resolvePackage`, `resolveLocal` |
| Preview bridges | `transformHtml`, `previewDiagnosticsScript`, `previewSocketScript` |
| WASI | `createVfsWasi`, `WasiExit` |
| Installer (`installer`) | npm installs into the VFS: `installPackages`, `unpackTarball`, `runInstallScripts`, gunzip limits; pnpm workspaces and patches with `installWorkspace` and `applyPatch` |
| System (`system`) | The process kernel (`Kernel`, `DEFAULT_ENV`) and its `System` / `Program` contracts |
| Capabilities (`capabilities`) | The capability registry and the built-in capabilities (agents, child runtimes, state, workforce). Pure: no browser or Node APIs |
| Agents (`agents`) | The agent contracts. Pure: no browser or Node APIs |
| Resource usage | `CpuMeter`, `aggregateResources` |
| Sizes | `formatBytes`, `byteSize` |

### Subpaths

| Subpath | What it exports |
|---|---|
| `@seanhogg/builderforce-webcontainers-core/check` | `typecheckProject` and `lintProject` over a project in memory. You supply the TypeScript compiler and the linter |
| `@seanhogg/builderforce-webcontainers-core/app` | The pure half of the application runtime: `ApplicationSpec` and `validateSpec`, `serviceGraph`, `createLifecycle`, `serviceEnv`, `restartDecision` and the `RuntimeProvider` port |
| `@seanhogg/builderforce-webcontainers-core/app/view` | The environment view: `projectEnvironment`, `topologyLayout`, `environmentReport`, `renderDiagnosticsText` |
| `@seanhogg/builderforce-webcontainers-core/manifest` | The `builderforce.json` v1 manifest: `parseManifest`, `validateManifest`, `toApplicationSpec`, `resolveStatePolicy`, `resourcePersistent`, cron and environments |

For the in-browser runtime, use
[`@seanhogg/builderforce-webcontainers`](../browser).

## Memory diagnostics

Where the browser allows whole-agent measurements, `createUsageSampler().report()`, service diagnostics and
the guest's `process.resourceUsage()` expose `sampledPeakAgentBytes`. The field is absent until a successful reading.
The sampler probes in the background at most once every 30 seconds, so it can miss short spikes. A reading
includes the page and other workers. Use it to investigate memory growth. It cannot verify a training job’s
peak memory or qualify a model for automatic promotion.

## Performance

The published timings cover this package and the browser runtime working together,
not core alone. See [Performance](../../README.md#performance) in the repository
README for the results, machines and dates.

## Licence

MIT © 2026 Sean Hogg. You may use, change and sell this code.

- **If you use the code, attribution is required.** Any copy, or substantial part of it, must keep the copyright notice and permission notice in [LICENSE](./LICENSE).
- **If you read it and build on its ideas, please credit it** with a link to this project.

[NOTICE.md](./NOTICE.md) has the wording to paste, and says where work by others is credited.

The code it contains from others is listed in [THIRD_PARTY_NOTICES](./THIRD_PARTY_NOTICES).
