/** The workers provider bundles in `prepare` (ahead of the migration it waits for) and its `start` runs that bundle. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, type Bundler } from '@seanhogg/builderforce-webcontainers-core';
import type { ServiceSpec, ServiceStartContext } from '@seanhogg/builderforce-webcontainers-core/app';
import type { NodeServiceHost } from '../src/app/nodeReadiness.js';
import { createWorkersProvider } from '../src/runtimes/workers/workersProvider.js';

const service: ServiceSpec = { id: 'api', type: 'application', runtime: 'workers', command: 'wrangler', args: ['dev'], port: 8787, readiness: { kind: 'http', path: '/health' }, root: '/api' };
const context = { env: {}, signal: new AbortController().signal, security: { applicationId: 'app', serviceId: 'api' } } as unknown as ServiceStartContext;

function setup() {
  const fs = new VirtualFileSystem();
  fs.writeFile('/api/wrangler.toml', 'main = "src/index.js"');
  fs.writeFile('/api/src/index.js', 'export default {};');
  let bundles = 0;
  const spawned: string[][] = [];
  const splitting: Array<boolean | undefined> = [];
  const bundler = {
    async bundle({ entryPoints, host, splitting: split }) {
      bundles++;
      splitting.push(split);
      // Read the Worker's main module the way esbuild would: through the host.
      await host.load(entryPoints[0]!, undefined);
      await host.load('/api/src/index.js', undefined);
      return { files: [{ path: 'entry.js', contents: new Uint8Array() }], entries: { [entryPoints[0]!]: { js: 'entry.js' } } };
    },
  } as Bundler;
  const host = {
    run(_command: string, args: string[]) { spawned.push(args); throw new Error('spawned'); },
    onServerListening: () => () => undefined,
    onPortChange: () => () => undefined,
  } as unknown as NodeServiceHost;
  const provider = createWorkersProvider(host, { fs, bundler: async () => bundler });
  const start = () => Promise.resolve(provider.start(service, context)).catch((error: unknown) => { if ((error as Error).message !== 'spawned') throw error; });
  return { fs, provider, start, spawned, splitting, bundles: () => bundles };
}

describe('workers provider prepare', () => {
  it('regression: start runs the bundle prepare built instead of bundling again', async () => {
    const { provider, start, spawned, bundles } = setup();
    await provider.prepare!(service, context);
    expect(bundles()).toBe(1);
    await start();
    expect(bundles()).toBe(1);
    expect(spawned).toEqual([['/.bfwc/workers/api/dist/entry.js']]);
  });

  it('a start after the Worker\'s source changed bundles again', async () => {
    const { fs, provider, start, bundles } = setup();
    await provider.prepare!(service, context);
    fs.writeFile('/api/src/index.js', 'export default { fetch() {} };');
    await start();
    expect(bundles()).toBe(2);
  });

  it('regression: a Worker is bundled as one file, without code splitting', async () => {
    const { provider, splitting } = setup();
    await provider.prepare!(service, context);
    expect(splitting).toEqual([false]);
  });

  it('a start while prepare is still bundling waits for that bundle', async () => {
    const { provider, start, bundles } = setup();
    const prepared = provider.prepare!(service, context);
    await Promise.all([prepared, start()]);
    expect(bundles()).toBe(1);
  });
});
