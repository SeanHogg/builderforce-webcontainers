/**
 * The workers provider reads the project from `/` (the runtime's `fs`), while the process that runs the bundle sees the
 * project below the runtime's root (`/home/project`): every path it hands that process is given below that root.
 */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, type Bundler } from '@seanhogg/builderforce-webcontainers-core';
import type { ServiceSpec, ServiceStartContext } from '@seanhogg/builderforce-webcontainers-core/app';
import type { NodeServiceHost } from '../src/app/nodeReadiness.js';
import { createWorkersProvider } from '../src/runtimes/workers/workersProvider.js';

const service: ServiceSpec = { id: 'api', type: 'application', runtime: 'workers', command: 'wrangler', args: ['dev'], port: 8787, readiness: { kind: 'http', path: '/health' }, root: '/api' };
const context = { env: {}, signal: new AbortController().signal, security: { applicationId: 'app', serviceId: 'api' } } as unknown as ServiceStartContext;

async function started(root: string | undefined): Promise<{ args: string[]; entry: string }> {
  const fs = new VirtualFileSystem();
  fs.writeFile('/api/wrangler.toml', 'main = "src/index.js"');
  fs.writeFile('/api/src/index.js', 'export default {};');
  let entry = '';
  let args: string[] = [];
  const bundler = {
    async bundle({ entryPoints, host }) {
      entry = String((await host.load(entryPoints[0]!, undefined)).contents);
      return { files: [{ path: 'entry.js', contents: new Uint8Array() }], entries: { [entryPoints[0]!]: { js: 'entry.js' } } };
    },
  } as Bundler;
  const host = {
    run(_command: string, given: string[]) { args = given; throw new Error('spawned'); },
    onServerListening: () => () => undefined,
    onPortChange: () => () => undefined,
  } as unknown as NodeServiceHost;
  const provider = createWorkersProvider(host, { fs, bundler: async () => bundler, root });
  await Promise.resolve(provider.start(service, context)).catch((error: unknown) => { if ((error as Error).message !== 'spawned') throw error; });
  return { args, entry };
}

describe('workers provider process paths', () => {
  it('regression: the bundle, the Worker\'s root and its state are handed to the process below the runtime\'s root', async () => {
    const { args, entry } = await started('/home/project');
    expect(args).toEqual(['/home/project/.bfwc/workers/api/dist/entry.js']);
    expect(entry).toContain('"root":"/home/project/api"');
    expect(entry).toContain('"stateDir":"/home/project/.bfwc/workers/api"');
    expect(entry).toContain('import * as mod from "/api/src/index.js"');
  });

  it('a runtime rooted at `/` hands the paths over unchanged', async () => {
    const { args, entry } = await started(undefined);
    expect(args).toEqual(['/.bfwc/workers/api/dist/entry.js']);
    expect(entry).toContain('"root":"/api"');
  });
});
