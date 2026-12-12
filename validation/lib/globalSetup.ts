// Starts what every spec shares: the harness origin server, and the REAL `bfwc-package-proxy` CLI that
// the server fronts on `pkg.localhost`. Ports reach the workers through the environment.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DIST } from './paths.mjs';
import { startHarnessServer } from '../server/harnessServer.mjs';

async function startPackageProxy(): Promise<{ child: ChildProcess; port: number }> {
  const cacheDir = await mkdtemp(join(tmpdir(), 'bfwc-validate-pkgcache-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [join(DIST, 'packageProxy/server/cli.js'), '--port', String(port), '--cache-dir', cacheDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('bfwc-package-proxy did not start')), 20_000);
    child.stdout!.on('data', (chunk) => /listening/.test(String(chunk)) && (clearTimeout(timer), ok()));
    child.stderr!.on('data', (chunk) => console.error(`[package-proxy] ${chunk}`));
    child.once('exit', (code) => fail(new Error(`bfwc-package-proxy exited ${code}`)));
  });
  return { child, port };
}

export default async function globalSetup() {
  const server = await startHarnessServer();
  const proxy = await startPackageProxy();
  server.setPackageProxy({ hostname: '127.0.0.1', port: proxy.port });
  process.env.BF_PORT = String(server.port);
  process.env.BF_CA_CERT = server.ca.certPath;
  console.log(`[validate] harness origins on https port ${server.port}; package proxy on ${proxy.port}`);
  return async () => {
    proxy.child.kill();
    await server.close();
  };
}
