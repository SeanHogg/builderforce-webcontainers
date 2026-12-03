/**
 * Does the Builderforce frontend start inside this runtime's own kernel? (needs the network)
 * Prints, never asserts: which is why it is a script and not a test (it sits outside the vitest glob).
 *
 *   cd packages/core
 *   node <esbuild> scripts/builderforce-diag.ts --bundle --platform=node --format=esm --outfile=<tmp>/diag.mjs  *     "--banner:js=import {createRequire as r} from 'node:module'; const require = r(import.meta.url);"
 *   node <tmp>/diag.mjs <path to the Builderforce.ai repo>
 * (esbuild resolves the `.js` specifiers of the sources; vite-node is not a dependency of this package.)
 *
 * Stages, each printed with its result and time: manifest -> spec -> install -> start (gen + next dev)
 * -> listening -> first 200 at `/`. Environment: BUILDERFORCE_DIAG_SECONDS (default 600) bounds start and first response.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { kernelWith } from '../tests/node/helpers.js';
import { createMemoryCache } from '../src/installer/registry.js';
import { toApplicationSpec, type AppManifest } from '../src/manifest/index.js';
import type { Kernel } from '../src/system/kernel.js';
import type { FlatFiles } from '../src/vfs.js';

const SKIPPED = new Set(['node_modules', '.next', 'dist', '.git', '.wrangler', '.vercel', 'coverage']);
const HOSTED_API = 'https://api.builderforce.ai';
/** `link:` dependencies of the frontend that live outside it. */
const LINK = /^link:(.+)$/;
/** Sources the frontend reaches without a dependency: tsconfig `paths` (`@webdit/torch/*`, bundled by `build-training-extension.mjs`) and a relative import in `publish-manifest-schema.mjs`. */
const EXTRA_MOUNTS = ['webdit', 'packages/app-detect'];

/**
 * The manifest edit that is waiting for a release of this runtime (the published `additionalProperties: false`
 * schema would reject `enabled`): the `local` environment without `api`, calling the hosted API. Applied here, in memory.
 */
const STAGED_EGRESS = [HOSTED_API];
const STAGED_LOCAL = {
  target: 'browser',
  tier: 'non-production',
  debug: true,
  overrides: {
    services: {
      'install-api': { enabled: false },
      api: { enabled: false },
      web: { env: { NEXT_PUBLIC_WORKER_URL: HOSTED_API, NEXT_PUBLIC_AUTH_API_URL: HOSTED_API } },
    },
  },
} as const;

const started = Date.now();
const stamp = () => `[${((Date.now() - started) / 1000).toFixed(0)}s]`;
const settle = (ms: number) => new Promise((resolveLater) => setTimeout(resolveLater, ms));
const stage = (name: string, result: string) => console.log(`${stamp()} STAGE ${name}: ${result}`);

/** Every file under `dir` (host path) as `/<mount>/...` entries, leaving out build output and dependencies. */
function collectFiles(repo: string, dir: string, into: FlatFiles): void {
  for (const name of readdirSync(dir)) {
    if (SKIPPED.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) collectFiles(repo, path, into);
    else into['/' + relative(repo, path).split('\\').join('/')] = new Uint8Array(readFileSync(path));
  }
}

async function pump(stream: ReadableStream<string>, onChunk: (text: string) => void): Promise<void> {
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    onChunk(value);
  }
}

async function runToExit(kernel: Kernel, command: string, args: string[], cwd: string, env: Record<string, string>): Promise<number> {
  let tail = '';
  const proc = kernel.run(command, args, { cwd, env });
  const reading = pump(proc.combinedOutput, (text) => (tail = (tail + text).slice(-3000)));
  const code = await proc.wait();
  await reading;
  console.log(`--- ${command} ${args.join(' ')} in ${cwd}: exit ${code}\n${tail}`);
  return code;
}

async function main(): Promise<void> {
  const repoArg = process.argv[2];
  if (!repoArg) throw new Error('usage: builderforce-diag.ts <path to the Builderforce.ai repo>');
  const repo = resolve(repoArg);

  const manifest = JSON.parse(readFileSync(join(repo, '.builderforce', 'builderforce.json'), 'utf8')) as AppManifest & { environments: Record<string, unknown> };
  manifest.environments.local = STAGED_LOCAL;
  (manifest as { egress?: string[] }).egress = STAGED_EGRESS;
  stage('manifest', `read ${manifest.name}, staged local environment applied`);

  const result = toApplicationSpec(manifest as AppManifest, 'local', { projectId: 'builderforce' });
  console.log(JSON.stringify({ services: result.spec?.services.map((service) => ({ id: service.id, command: service.command, args: service.args, root: service.root, port: service.port, env: service.env && Object.keys(service.env) })), declined: result.declined, issues: result.issues }, null, 2));
  if (!result.spec) return stage('spec', 'FAILED (no spec)');
  stage('spec', `${result.spec.services.map((service) => service.id).join(', ')}; declined ${result.declined.length}; issues ${result.issues.length}`);

  const frontend = join(repo, 'frontend');
  const files: FlatFiles = {};
  collectFiles(repo, frontend, files);
  const frontendPackage = JSON.parse(readFileSync(join(frontend, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
  for (const range of Object.values(frontendPackage.dependencies ?? {})) {
    const link = LINK.exec(range);
    if (link) collectFiles(repo, resolve(frontend, link[1]!), files);
  }
  for (const dir of EXTRA_MOUNTS) collectFiles(repo, join(repo, dir), files);
  stage('mount', `${Object.keys(files).length} files`);

  const kernel = kernelWith({}, { packageCache: createMemoryCache(), fetch: (input, init) => globalThis.fetch(input, init) });
  kernel.fs.writeTree(files, '/');
  let listening: number | undefined;
  kernel.servers.onListening(({ port }) => {
    if (listening === undefined) stage('listening', `port ${port}`);
    listening ??= port;
  });

  const baseEnv = { NEXT_TELEMETRY_DISABLED: '1' };
  const web = result.spec.services.find((service) => service.port !== undefined)!;
  for (const service of result.spec.services.filter((service) => service.id !== web.id)) {
    const code = await runToExit(kernel, service.command!, service.args ?? [], service.root ?? '/', { ...baseEnv, ...service.env });
    stage(service.id, code === 0 ? 'exit 0' : `FAILED exit ${code}`);
    if (code !== 0) return;
  }

  const dev = kernel.run(web.command!, web.args ?? [], { cwd: web.root ?? '/', env: { ...baseEnv, ...web.env } });
  let sawGenDone = false;
  const reading = pump(dev.combinedOutput, (text) => {
    console.log(`${stamp()} ${text.trimEnd()}`);
    if (!sawGenDone && /next|ready|compil/i.test(text)) {
      sawGenDone = true;
      stage('gen', 'finished (next printed output)');
    }
  });
  const deadline = Number(process.env.BUILDERFORCE_DIAG_SECONDS ?? 600) * 1000;
  let first = 'no response';
  let requested = false;
  while (Date.now() - started < deadline && first === 'no response') {
    await settle(5_000);
    if (listening === undefined || requested) continue;
    requested = true;
    void kernel
      .request(listening, { url: '/' })
      .then((res) => {
        console.log(`${stamp()} GET / -> ${res?.status}`);
        if (res?.status === 200) first = `200 at ${stamp()}`;
        else requested = false;
      })
      .catch((error: unknown) => {
        console.log(`${stamp()} GET / failed: ${error instanceof Error ? error.stack : String(error)}`);
        requested = false;
      });
  }
  stage('first-200', first);
  dev.kill();
  await Promise.race([reading, settle(5_000)]);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
