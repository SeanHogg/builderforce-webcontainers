/**
 * Service bindings (`[[services]]`): read from the wrangler config, resolved to the sibling service that runs the named Worker
 * (a clear error when none does), and served as a Fetcher that reaches that sibling. The end-to-end case bundles two Workers
 * with the provider's own bundler host (real esbuild standing in for esbuild-wasm) and runs both as Node processes.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as esbuild from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { VirtualFileSystem, createEsbuildBundler, type EsbuildBuildLike } from '@seanhogg/builderforce-webcontainers-core';
import type { ServiceSpec } from '@seanhogg/builderforce-webcontainers-core/app';
import { bundleWorker } from '../src/runtimes/workers/bundleWorker.js';
import { resolveServiceBindings } from '../src/runtimes/workers/serviceBindings.js';
import { bindableServices, withServiceBindings, workerEntrySource } from '../src/runtimes/workers/workersProvider.js';
import { readWorkerConfig, readWorkerLinks } from '../src/runtimes/workers/wranglerConfig.js';

const worker = (id: string, root: string, port: number | undefined, extra: Partial<ServiceSpec> = {}): ServiceSpec =>
  ({ id, type: 'application', runtime: 'workers', command: 'wrangler', args: ['dev'], root, ...(port === undefined ? {} : { port }), readiness: { kind: 'http', path: '/health' }, ...extra });

const API = worker('api', '/api', 8787, { dependsOn: ['documents'] });
const DOCUMENTS = worker('documents', '/documents', 8788);

function project(): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  fs.writeFile('/api/wrangler.toml', [
    'name = "app-api"', 'main = "src/index.js"',
    '[[services]]', 'binding = "DOCUMENTS"', 'service = "app-documents"',
    '[[services]]', 'binding = "BILLING"', 'service = "app-billing"', 'entrypoint = "Invoices"',
    '[[services]]', 'binding = "BROKEN"',
  ].join('\n'));
  fs.writeFile('/documents/wrangler.toml', 'name = "app-documents"\nmain = "src/index.js"\n');
  return fs;
}

describe('reading [[services]]', () => {
  it('reads the Worker name and each binding, with its entrypoint; an entry without a service is not a binding', () => {
    expect(readWorkerLinks(project(), '/api')).toEqual({
      name: 'app-api',
      services: [
        { binding: 'DOCUMENTS', service: 'app-documents' },
        { binding: 'BILLING', service: 'app-billing', entrypoint: 'Invoices' },
      ],
    });
  });

  it('a Worker with neither has no name and no bindings', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/wrangler.toml', 'main = "x.js"');
    expect(readWorkerLinks(fs, '/')).toEqual({ services: [] });
  });

  it('the Worker config itself is unchanged by them', () => {
    expect(readWorkerConfig(project(), '/api').bindings.services).toBeUndefined();
  });
});

describe('resolving a binding to a sibling service', () => {
  const siblings = bindableServices(project(), [API, DOCUMENTS, { id: 'db', type: 'database', runtime: 'pglite' } as ServiceSpec]);

  it('knows each workers service by its Worker name, and every other service by none', () => {
    expect(siblings.map((sibling) => [sibling.spec.id, sibling.workerName])).toEqual([['api', 'app-api'], ['documents', 'app-documents'], ['db', undefined]]);
  });

  it('routes the binding to the service that runs the named Worker, on its port', () => {
    expect(resolveServiceBindings(API, [{ binding: 'DOCUMENTS', service: 'app-documents' }], siblings)).toEqual([{ binding: 'DOCUMENTS', serviceId: 'documents', port: 8788 }]);
  });

  it('fails the start, naming the binding and the Worker, when no service of the application runs it', () => {
    expect(() => resolveServiceBindings(API, [{ binding: 'PAYMENTS', service: 'app-payments' }], siblings)).toThrow(
      'Service "api": its service binding PAYMENTS names the Worker "app-payments", which no workers service of this application runs. Add the service whose wrangler config has name = "app-payments" to the manifest.');
    // A Worker never binds to itself by name: that is not a sibling.
    expect(() => resolveServiceBindings(API, [{ binding: 'SELF', service: 'app-api' }], siblings)).toThrow(/SELF names the Worker "app-api", which no workers service/);
  });

  it('fails when the service does not depend on the target, when the target has no port, and for a named entrypoint', () => {
    expect(() => resolveServiceBindings({ ...API, dependsOn: [] }, [{ binding: 'DOCUMENTS', service: 'app-documents' }], siblings)).toThrow(/Add "documents" to the dependsOn of "api"/);
    const portless = bindableServices(project(), [API, worker('documents', '/documents', undefined)]);
    expect(() => resolveServiceBindings(API, [{ binding: 'DOCUMENTS', service: 'app-documents' }], portless)).toThrow(/runs without a port/);
    expect(() => resolveServiceBindings(API, [{ binding: 'BILLING', service: 'app-billing', entrypoint: 'Invoices' }], siblings)).toThrow(/entrypoint "Invoices"/);
  });

  it('a Worker without bindings keeps its config as it is, and its siblings are never read', () => {
    const config = readWorkerConfig(project(), '/documents');
    expect(withServiceBindings(DOCUMENTS, config, [], () => { throw new Error('read'); })).toBe(config);
    expect(withServiceBindings(API, readWorkerConfig(project(), '/api'), [{ binding: 'DOCUMENTS', service: 'app-documents' }], () => siblings).bindings.services).toEqual([{ binding: 'DOCUMENTS', serviceId: 'documents', port: 8788 }]);
  });
});

describe('a bound Worker reached through env.DOCUMENTS', () => {
  const work = mkdtempSync(join(tmpdir(), 'bfwc-service-bindings-'));
  const children: ChildProcess[] = [];
  afterAll(() => {
    for (const child of children) child.kill();
    rmSync(work, { recursive: true, force: true });
  });

  const freePort = () =>
    new Promise<number>((resolve) => {
      const probe = createServer();
      probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => resolve(port));
      });
    });

  /** Bundle `source` as a Worker with `services` bound, write it to disk and run it on `port`; resolves once it listens. */
  async function run(name: string, source: string, port: number, services: Array<{ binding: string; serviceId: string; port: number }> = []): Promise<void> {
    const fs = new VirtualFileSystem();
    fs.writeFile('/src/index.js', source);
    const outDir = '/out';
    const bundle = await bundleWorker({
      fs,
      bundler: createEsbuildBundler(esbuild as unknown as EsbuildBuildLike),
      outDir,
      entrySource: workerEntrySource('/src/index.js', { bindings: { vars: {}, kv: [], r2: [], durable_objects: [], ...(services.length ? { services } : {}) }, crons: [], root: join(work, name), stateDir: join(work, name, 'state'), generateSecrets: [], runCrons: false }),
    });
    const dir = join(work, name, 'bundle');
    for (const path of fs.list().filter((file) => file.startsWith(`${outDir}/`))) {
      const target = join(dir, path.slice(outDir.length));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, fs.readFile(path) as Uint8Array);
    }
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    const child = spawn(process.execPath, [join(dir, bundle.slice(outDir.length))], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    await new Promise<void>((resolve, reject) => {
      let output = '';
      child.stdout!.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        if (output.includes('Worker listening')) resolve();
      });
      child.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()));
      child.on('exit', (code) => reject(new Error(`${name} exited with ${code}: ${output}`)));
    });
  }

  it('regression: env.DOCUMENTS.fetch() reaches the sibling service with its method, path, query, headers and body', async () => {
    const documentsPort = await freePort();
    await run('documents', `export default { async fetch(request) {
      const url = new URL(request.url);
      return Response.json({ method: request.method, path: url.pathname + url.search, header: request.headers.get('x-document-request'), body: await request.text() });
    } };`, documentsPort);
    const apiPort = await freePort();
    await run('api', `export default { async fetch(request, env) {
      const reply = await env.DOCUMENTS.fetch('https://documents.internal/render?format=pdf', { method: 'POST', headers: { 'x-document-request': '{"format":"pdf"}' }, body: 'markdown' });
      return new Response(await reply.text(), { status: reply.status, headers: { 'content-type': 'application/json' } });
    } };`, apiPort, [{ binding: 'DOCUMENTS', serviceId: 'documents', port: documentsPort }]);
    const response = await fetch(`http://127.0.0.1:${apiPort}/export`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ method: 'POST', path: '/render?format=pdf', header: '{"format":"pdf"}', body: 'markdown' });
  }, 60_000);
});
