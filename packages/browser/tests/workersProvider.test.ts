/**
 * The `workers` runtime: the command and acceptance rules, and a real Worker.
 * `tests/fixtures/worker/` is bundled with the same bundler host the provider uses
 * (real esbuild standing in for esbuild-wasm), then the bundle runs as a Node
 * process — the shims are plain Node code — and is driven over HTTP: KV, R2, a
 * Durable Object with storage and a hibernation WebSocket, `scheduled`, vars,
 * generated secrets, persistence across a restart, and a Container class (503).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VirtualFileSystem, createEsbuildBundler, type EsbuildBuildLike } from '@seanhogg/builderforce-webcontainers-core';
import type { ServiceSpec } from '@seanhogg/builderforce-webcontainers-core/app';
import { bundleWorker } from '../src/runtimes/workers/bundleWorker.js';
import { acceptsWorkersService, parseWorkersCommand, workerEntrySource } from '../src/runtimes/workers/workersProvider.js';
import { readWorkerConfig } from '../src/runtimes/workers/wranglerConfig.js';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'worker');

const service = (command: string | undefined, args?: string[], extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ id: 'api', type: 'application', runtime: 'workers', command, args, port: 8787, readiness: { kind: 'http', path: '/health' }, root: '/', ...extra });

describe('workers command and acceptance', () => {
  it('reads wrangler dev with the flags the runtime knows', () => {
    expect(parseWorkersCommand(service('wrangler', ['dev', '--generate-secret', 'JWT_SECRET', '--generate-secret', 'OTHER', '--crons', '--config', 'x.toml']))).toEqual({
      ok: true,
      invocation: { config: 'x.toml', generateSecrets: ['JWT_SECRET', 'OTHER'], runCrons: true },
    });
    expect(parseWorkersCommand(service(undefined))).toEqual({ ok: true, invocation: { config: 'wrangler.toml', generateSecrets: [], runCrons: false } });
  });

  it('declines a flag it does not know, a missing value and a secret that is not a variable name', () => {
    expect(parseWorkersCommand(service('wrangler', ['dev', '--remote']))).toMatchObject({ ok: false, reason: expect.stringContaining('does not know "--remote"') });
    expect(parseWorkersCommand(service('wrangler', ['dev', '--config']))).toMatchObject({ ok: false, reason: expect.stringContaining('--config needs a value') });
    expect(parseWorkersCommand(service('wrangler', ['dev', '--generate-secret', 'a b']))).toMatchObject({ ok: false });
  });

  it('accepts an application with a port, and declines the rest with a reason', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/wrangler.toml', 'main = "x.js"');
    expect(acceptsWorkersService(service('wrangler', ['dev']), fs)).toEqual({ ok: true });
    expect(acceptsWorkersService(service('wrangler', ['dev'], { port: undefined }))).toMatchObject({ ok: false, reason: expect.stringContaining('needs a port') });
    expect(acceptsWorkersService(service('wrangler', ['dev'], { readiness: { kind: 'exit-zero' } }))).toMatchObject({ ok: false });
    expect(acceptsWorkersService(service('wrangler', ['dev'], { root: '/elsewhere' }), fs)).toMatchObject({ ok: false, reason: expect.stringContaining('/elsewhere/wrangler.toml does not exist') });
    expect(acceptsWorkersService(service('wrangler', ['dev'], { type: 'database' }))).toMatchObject({ ok: false });
  });

  it('reads main and the bindings from wrangler.toml', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/api/wrangler.toml', readFileSync(join(fixture, 'wrangler.toml'), 'utf8'));
    expect(readWorkerConfig(fs, '/api')).toEqual({
      main: '/api/src/index.js',
      bindings: { vars: { GREETING: 'from toml', OVERRIDDEN: 'from toml' }, kv: ['KV'], r2: ['BUCKET'], durable_objects: [{ name: 'COUNTER', className: 'Counter' }, { name: 'SANDBOX', className: 'Sandbox' }] },
      crons: ['* * * * *'],
    });
    expect(() => readWorkerConfig(fs, '/missing')).toThrow('/missing/wrangler.toml; it does not exist');
  });
});

describe('a bundled Worker', () => {
  const work = mkdtempSync(join(tmpdir(), 'bfwc-workers-'));
  const bundleDir = join(work, 'bundle');
  const state = join(work, 'state');
  const root = join(work, 'root');
  let server: ChildProcess | undefined;
  let base = '';

  const freePort = () =>
    new Promise<number>((resolve) => {
      const probe = createServer();
      probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => resolve(port));
      });
    });

  /** The bundle as a process on a free port; resolves once it says it is listening. */
  async function start(entry: string): Promise<void> {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [entry], { env: { ...process.env, PORT: String(port), OVERRIDDEN: 'from process' }, stdio: ['ignore', 'pipe', 'pipe'] });
    server = child;
    await new Promise<void>((resolve, reject) => {
      let output = '';
      child.stdout!.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        if (output.includes('Worker listening')) resolve();
      });
      child.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()));
      child.on('exit', (code) => reject(new Error(`The Worker exited with ${code}: ${output}`)));
    });
  }
  const stop = () =>
    new Promise<void>((resolve) => {
      if (!server) return resolve();
      server.removeAllListeners('exit');
      server.once('exit', () => resolve());
      server.kill();
      server = undefined;
    });
  const get = async (path: string, init?: RequestInit) => (await fetch(base + path, init)).json() as Promise<Record<string, unknown>>;
  let entry = '';

  beforeAll(async () => {
    const fs = new VirtualFileSystem();
    for (const file of ['wrangler.toml', 'src/index.js', 'src/greeting.js']) fs.writeFile(`/${file}`, readFileSync(join(fixture, file), 'utf8'));
    const config = readWorkerConfig(fs, '/');
    const bundler = createEsbuildBundler(esbuild as unknown as EsbuildBuildLike);
    const outDir = '/out';
    const bundle = await bundleWorker({
      fs,
      bundler,
      outDir,
      entrySource: workerEntrySource(config.main, { bindings: config.bindings, crons: config.crons, root, stateDir: state, generateSecrets: ['JWT_SECRET'], runCrons: false }),
    });
    for (const path of fs.list().filter((file) => file.startsWith(`${outDir}/`))) {
      const target = join(bundleDir, path.slice(outDir.length));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, fs.readFile(path) as Uint8Array);
    }
    writeFileSync(join(bundleDir, 'package.json'), '{"type":"module"}');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, '.dev.vars'), '# comment\nFROM_DEV_VARS="dev value"\nOVERRIDDEN=from dev vars\n');
    entry = join(bundleDir, bundle.slice(outDir.length));
    await start(entry);
  }, 60_000);
  afterAll(async () => {
    await stop();
    rmSync(work, { recursive: true, force: true });
  });

  it('serves fetch', async () => {
    expect(await get('/health')).toEqual({ status: 'ok' });
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });

  it('layers [vars], .dev.vars and the process env (the process wins), and generates a secret nothing supplied', async () => {
    expect(await get('/vars')).toEqual({ greeting: 'from toml', overridden: 'from process', devVar: 'dev value', secretLength: 64 });
  });

  it('keeps KV values, with expiry and metadata, and lists them', async () => {
    expect(await get('/kv', { method: 'PUT', body: 'stored' })).toEqual({ value: 'stored', listed: ['k'] });
  });

  it('keeps R2 objects and lists them by prefix', async () => {
    expect(await get('/r2', { method: 'PUT', body: 'object body' })).toEqual({ text: 'object body', listed: ['docs/a.txt'] });
  });

  it('gives a Durable Object persistent storage', async () => {
    expect(await get('/counter')).toEqual({ count: 1 });
    expect(await get('/counter')).toEqual({ count: 2 });
  });

  it('bridges a Durable Object hibernation WebSocket to a real connection', async () => {
    const socket = new WebSocket(`${base.replace('http', 'ws')}/counter-ws`);
    const reply = await new Promise<string>((resolve, reject) => {
      socket.addEventListener('open', () => socket.send('hi'));
      socket.addEventListener('message', (event) => resolve(String(event.data)));
      socket.addEventListener('error', () => reject(new Error('The WebSocket failed.')));
    });
    socket.close();
    expect(reply).toBe('echo:hi');
  });

  it('runs scheduled() on POST /__scheduled', async () => {
    expect((await fetch(`${base}/__scheduled?cron=*%2F5+*+*+*+*`, { method: 'POST' })).status).toBe(200);
    expect(await get('/last-cron')).toEqual({ cron: '*/5 * * * *' });
  });

  it('answers 503 for a Container-backed Durable Object, and the Worker still loads', async () => {
    const response = await fetch(`${base}/sandbox`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Containers are not available in the WebContainer.' });
  });

  it('keeps KV, R2 and Durable Object data across a restart', async () => {
    await stop();
    await start(entry);
    expect(await get('/kv')).toEqual({ value: 'stored', listed: ['k'] });
    expect((await get('/r2')).text).toBe('object body');
    expect(await get('/counter')).toEqual({ count: 3 });
    expect(readdirSync(join(state, 'kv', 'KV', 'v'))).toHaveLength(2); // k and last-cron
  });
});
