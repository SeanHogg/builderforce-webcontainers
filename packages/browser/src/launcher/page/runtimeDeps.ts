/**
 * The real runtime behind {@link BootDeps}: this package's own preview runtime and
 * application runtime, with every provider — Node, PGlite, Python (Pyodide), PHP
 * (php-wasm), .NET, Rust, Cloudflare Workers and containers. Python and PHP load from their default CDN sources;
 * .NET from the bundle the launcher serves (`launch.json` › `dotnet`).
 */
import { createEsbuildTransformer, esmShCdnFactory, withPinnedDependencies } from '@seanhogg/builderforce-webcontainers-core';
import {
  createDotnetProvider, createNodeProvider, createPgliteProvider, createValkeyProvider, createPhpProvider, createPythonProvider, createRustProvider, createWorkersProvider, startApplicationRuntime,
  type PhpHostOptions,
} from '../../app.js';
import { startPreviewRuntime } from '../../host.js';
import { loadEsbuildWasm } from '../../esbuildWasm.js';
import { previewOriginTemplate } from '../../previewOrigin.js';
import { createContainerProvider, createContainerStore } from '../../containers/index.js';
import type { WorkerLike } from '../../node/processHost.js';
import type { LockManagerLike } from '../../shared/runtimeLease.js';
import { CONTAINER_WORKER_PATH } from '../protocol.js';
import type { BootDeps } from './bootApplication.js';

const PHP_OPTIONS: PhpHostOptions = {};

export const runtimeDeps: BootDeps = {
  // A process serving its own HTTP responses may never need the dev-server
  // compiler. loadEsbuildWasm shares initialization and retries failed loads.
  startPreviewRuntime: (options) => startPreviewRuntime({
    ...options,
    transformer: options.transformer ?? createEsbuildTransformer({
      async transform(code, settings) {
        return (await loadEsbuildWasm()).transform(code, settings);
      },
    }),
  }),
  previewOriginTemplate,
  startApplicationRuntime,
  phpOptions: PHP_OPTIONS,
  pinnedCdn: (pins) => withPinnedDependencies(esmShCdnFactory, pins),
  providers: (runtime, { info, images }) => [
    createNodeProvider(runtime),
    createPgliteProvider(runtime),
    createValkeyProvider(runtime),
    // No training: the launcher boots without `python.training`, so the provider declines training services with its reason.
    createPythonProvider(runtime, { fs: runtime.fs, training: runtime.pythonTraining }),
    createPhpProvider(runtime, { fs: runtime.fs, php: PHP_OPTIONS, platform: runtime.phpPlatform }),
    createDotnetProvider(runtime, { fs: runtime.fs }),
    createRustProvider(runtime, { fs: runtime.fs }),
    createWorkersProvider(runtime, { fs: runtime.fs, root: runtime.root }),
    createContainerProvider(runtime, {
      projectId: info.projectId,
      images: info.containers?.available && images ? images : { unavailable: info.containers?.available === false ? info.containers.reason : 'This launcher cannot run containers.' },
      createWorker: () => new Worker(CONTAINER_WORKER_PATH, { name: 'bfwc-container' }) as unknown as WorkerLike,
      store: createContainerStore(),
      locks: globalThis.navigator?.locks as LockManagerLike | undefined,
    }),
  ],
};
