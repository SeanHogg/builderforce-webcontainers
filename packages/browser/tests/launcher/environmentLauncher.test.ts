/**
 * `createLocalLauncher(...).environment` end to end over real HTTP: a page's command stream and frames, a command
 * resolved by the page's ack, and `close()` rejecting what is still waiting. Needs the built package, like server.test.ts.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createLocalLauncher } from '../../src/launcher/server/index.js';
import { LAUNCH_PATHS, LAUNCH_TOKEN_HEADER } from '../../src/launcher/protocol.js';
import { NODE_MANIFEST, launcherRequest, tempProject, tokenOf, trustCa } from './launcherHelpers.js';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const CA_DIR = mkdtempSync(join(tmpdir(), 'bfwc-launch-env-ca-'));
afterAll(() => rmSync(CA_DIR, { recursive: true, force: true }));

async function launch() {
  const project = tempProject({ 'builderforce.json': NODE_MANIFEST });
  cleanups.push(project.cleanup);
  const launcher = await createLocalLauncher({ projectDir: project.dir, tls: { storeDir: CA_DIR }, environmentCommandTimeoutMs: 5_000 });
  trustCa(launcher.caCertPath ? readFileSync(launcher.caCertPath, 'utf8') : undefined);
  cleanups.push(() => launcher.close());
  return { launcher, port: launcher.port, token: tokenOf(launcher.url) };
}

/** A page's command stream: resolves with the response once the server accepted it, collecting what it sends. */
function openCommands(port: number, token: string, pageId: string): Promise<{ response: IncomingMessage; text: () => string; commandIds: () => string[] }> {
  return new Promise((resolve, reject) => {
    const req = launcherRequest({ host: '127.0.0.1', port, path: `${LAUNCH_PATHS.commands}?page=${pageId}`, method: 'GET', headers: { Host: `localhost:${port}`, [LAUNCH_TOKEN_HEADER]: token } });
    req.on('response', (response) => {
      let received = '';
      response.on('data', (chunk: Buffer) => void (received += chunk.toString('utf8')));
      response.on('error', () => undefined);
      resolve({ response, text: () => received, commandIds: () => [...received.matchAll(/^data: (.*)$/gm)].map((m) => (JSON.parse(m[1]!) as { id: string }).id) });
    });
    req.on('error', reject);
    req.end();
    cleanups.push(() => req.destroy());
  });
}

function postEnvironment(port: number, token: string, body: unknown): Promise<number> {
  const text = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = launcherRequest({ host: '127.0.0.1', port, path: LAUNCH_PATHS.environment, method: 'POST', headers: { Host: `localhost:${port}`, [LAUNCH_TOKEN_HEADER]: token, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) } });
    req.on('response', (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end(text);
  });
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(check()).toBe(true);
};

describe('LocalLauncher.environment', () => {
  it('is exposed with the control shape, and nothing is known before a page connects', async () => {
    const { launcher } = await launch();
    const control = launcher.environment;
    expect(control.view()).toBeNull();
    for (const name of ['onChange', 'restart', 'stopService', 'startService', 'stopAll'] as const) expect(typeof control[name]).toBe('function');
    await expect(control.restart('web')).rejects.toThrow('not connected');
  });

  it('a command goes to the connected page and resolves with its ack; a frame becomes the view', async () => {
    const { launcher, port, token } = await launch();
    const commands = await openCommands(port, token, 'page-a');
    expect(commands.response.statusCode).toBe(200);
    const view = { id: 'p', name: 'p', environment: null, tier: null, services: [], edges: [], issues: [], freshness: { updatedAt: 1 } };
    expect(await postEnvironment(port, token, { kind: 'frame', pageId: 'page-a', seq: 1, view })).toBe(204);
    expect(launcher.environment.view()?.id).toBe('p');
    const done = launcher.environment.restart('web');
    await until(() => commands.commandIds().length === 1);
    expect(await postEnvironment(port, token, { kind: 'ack', pageId: 'page-a', id: commands.commandIds()[0], ok: true })).toBe(204);
    await expect(done).resolves.toBeUndefined();
  });

  it('regression: close() rejects a command still waiting for the page', async () => {
    const { launcher, port, token } = await launch();
    const commands = await openCommands(port, token, 'page-a');
    const waiting = launcher.environment.stopAll();
    await until(() => commands.commandIds().length === 1);
    const outcome = expect(waiting).rejects.toThrow('stopped');
    await launcher.close();
    await outcome;
    await expect(launcher.environment.startService('web')).rejects.toThrow('stopped');
  });
});
