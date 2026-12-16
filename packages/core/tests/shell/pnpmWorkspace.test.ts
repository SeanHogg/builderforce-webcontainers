/** `pnpm` in the shell on a workspace: the Builderforce-style setup lines, --dir run, and errors that name the problem. */
import { describe, expect, it } from 'vitest';
import { exec, kernelWith } from '../node/helpers.js';
import { fakeRegistry, REGISTRY } from '../installer/fakeRegistry.js';
import { workspaceFiles, WORKSPACE_PACKAGES } from '../installer/workspaceFixture.js';

async function workspaceKernel(options: Parameters<typeof workspaceFiles>[1] = {}) {
  const registry = await fakeRegistry(WORKSPACE_PACKAGES);
  const kernel = kernelWith(await workspaceFiles(registry, options), { fetch: registry.fetch as never, registry: REGISTRY });
  return { kernel, registry };
}

const sh = (kernel: Awaited<ReturnType<typeof workspaceKernel>>['kernel'], script: string, cwd?: string) => exec(kernel, 'bfsh', ['-c', script], { cwd });

describe('pnpm in a workspace', () => {
  it('regression: runs the setup install line: frozen, no scripts, filtered by {./path}... selectors', async () => {
    const { kernel, registry } = await workspaceKernel();
    const { output, code } = await sh(kernel, 'pnpm install --frozen-lockfile --ignore-scripts --filter "{./api}..." --filter "{./frontend}..."');
    expect(code).toBe(0);
    expect(output).toContain('api: installing');
    expect(output).toContain('frontend: installing');
    expect(output).toMatch(/added \d+ packages/);
    expect(kernel.fs.readText('/api/node_modules/@acme/tools/index.js')).toBe('module.exports = "tools source";');
    expect(JSON.parse(kernel.fs.readText('/frontend/node_modules/react-dom/package.json')!).version).toBe('18.3.1');
    expect(registry.packumentRequests()).toEqual([]); // no `{./api}...` was ever asked for as a package
  });

  it('regression: pnpm --dir api run <script> runs the script in api', async () => {
    const { kernel } = await workspaceKernel();
    const { output, code } = await sh(kernel, 'pnpm --dir api run hello && pnpm -C api hello && pnpm run --dir=api hello');
    expect(code).toBe(0);
    // regression: count the script's own output lines only; each run also prints its header `> echo hello from api`.
    expect(output.match(/^hello from api\r?$/gm)).toHaveLength(3);
  });

  it('finds the workspace from a project directory', async () => {
    const { kernel } = await workspaceKernel();
    const { code } = await sh(kernel, 'pnpm install --filter @acme/api', '/api');
    expect(code).toBe(0);
    expect(kernel.fs.exists('/api/node_modules/zod/package.json')).toBe(true);
  });

  it('a frozen install whose lock is out of date fails, naming the dependency', async () => {
    const { kernel } = await workspaceKernel({ apiSpecifierForZod: '^3.0.0' });
    const { output, code } = await sh(kernel, 'pnpm install --frozen-lockfile');
    expect(code).toBe(1);
    expect(output).toContain('pnpm error pnpm-lock.yaml is not up to date');
    expect(output).toContain('api: dependencies.zod is "^3.23.0" in package.json but "^3.0.0" in pnpm-lock.yaml');
  });

  it('regression: an unknown option is an error naming it, and nothing is fetched', async () => {
    const { kernel, registry } = await workspaceKernel();
    const { output, code } = await sh(kernel, 'pnpm install --bogus');
    expect(code).toBe(1);
    expect(output).toContain('pnpm: unknown option "--bogus" for install');
    expect(registry.requests).toEqual([]);
  });

  it('names a --dir that does not exist', async () => {
    const { kernel } = await workspaceKernel();
    const { output, code } = await sh(kernel, 'pnpm --dir nope run hello');
    expect(code).toBe(1);
    expect(output).toContain('pnpm: --dir nope: no such directory (/nope)');
  });
});

describe('pnpm install --frozen-lockfile in a lone project', () => {
  /** The fixture's root alone: its pnpm-lock.yaml (importer `.` is empty) and no pnpm-workspace.yaml. */
  async function loneKernel(rootManifest: Record<string, unknown>) {
    const registry = await fakeRegistry(WORKSPACE_PACKAGES);
    const files = await workspaceFiles(registry);
    delete files['pnpm-workspace.yaml'];
    files['package.json'] = JSON.stringify(rootManifest);
    return { kernel: kernelWith(files, { fetch: registry.fetch as never, registry: REGISTRY }), registry };
  }

  it('regression: --frozen-lockfile is not dropped: a lone project installs as a workspace of one, checked against its lock', async () => {
    const { kernel, registry } = await loneKernel({ name: 'app', dependencies: { zod: '^3.23.0' } });
    const { output, code } = await sh(kernel, 'pnpm install --frozen-lockfile');
    expect(code).toBe(1);
    expect(output).toContain('.: dependencies.zod ("^3.23.0") is not in pnpm-lock.yaml');
    expect(registry.requests).toEqual([]);
  });

  it('a lone project whose lock matches installs from it', async () => {
    const { kernel } = await loneKernel({ name: 'app' });
    const { output, code } = await sh(kernel, 'pnpm install --frozen-lockfile');
    expect(code).toBe(0);
    expect(output).toContain('up to date');
  });

  it('regression: without a pnpm-lock.yaml, --frozen-lockfile fails naming the flag', async () => {
    const kernel = kernelWith({ 'package.json': '{"name":"app"}' });
    const { output, code } = await exec(kernel, 'pnpm', ['install', '--frozen-lockfile']);
    expect(code).toBe(1);
    expect(output).toContain('pnpm: --frozen-lockfile needs a pnpm-lock.yaml: there is none in /');
  });
});

describe('pnpm outside a workspace', () => {
  it('--filter needs a workspace', async () => {
    const kernel = kernelWith({ 'package.json': '{"name":"app"}' });
    const { output, code } = await exec(kernel, 'pnpm', ['install', '--filter', 'x']);
    expect(code).toBe(1);
    expect(output).toContain('pnpm: --filter needs a pnpm workspace: no pnpm-workspace.yaml at or above /');
  });

  it('still installs and adds as npm does', async () => {
    const registry = await fakeRegistry(WORKSPACE_PACKAGES);
    const kernel = kernelWith({ 'package.json': '{"name":"app"}' }, { fetch: registry.fetch as never, registry: REGISTRY });
    const { code } = await exec(kernel, 'pnpm', ['add', 'zod']);
    expect(code).toBe(0);
    expect(JSON.parse(kernel.fs.readText('/package.json')!).dependencies).toEqual({ zod: '^3.24.0' });
  });
});
