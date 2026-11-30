import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { installPackages, type InstallOptions, type InstallProgress } from '../../src/installer/install.js';
import { InstallScriptError, type ScriptRequest } from '../../src/installer/installScripts.js';
import { fakeRegistry, REGISTRY, type FixturePackage } from './fakeRegistry.js';

const withScripts = (scripts: Record<string, string>, extra: Record<string, unknown> = {}) => ({ hasInstallScript: true, pkg: { scripts }, ...extra });

async function setup(packages: Record<string, FixturePackage>, pkg: object) {
  const registry = await fakeRegistry(packages);
  const fs = new VirtualFileSystem();
  fs.writeTree({ 'package.json': JSON.stringify(pkg) });
  const run = (extra: Partial<InstallOptions> = {}) => installPackages({ fs, fetch: registry.fetch, registry: REGISTRY, ...extra });
  return { fs, run };
}

const runner = (exit: (r: ScriptRequest) => number = () => 0) => {
  const calls: ScriptRequest[] = [];
  return {
    calls,
    run: async (request: ScriptRequest) => {
      calls.push(request);
      request.onOutput('stdout', `ran ${request.stage}\n`);
      return exit(request);
    },
  };
};

const fixture: Record<string, FixturePackage> = {
  app: { versions: { '1.0.0': { dependencies: { dep: '^1.0.0' }, ...withScripts({ preinstall: 'echo pre', install: 'echo inst', postinstall: 'echo post' }) } } },
  dep: { versions: { '1.0.0': withScripts({ postinstall: 'echo dep' }) } },
  quiet: { versions: { '1.0.0': {} } },
};

describe('install scripts', () => {
  it('regression: by default they are skipped and reported, even when a runner is supplied', async () => {
    const { run } = await setup(fixture, { dependencies: { app: '1.0.0' } });
    const r = runner();
    const result = await run({ scriptRunner: r.run });
    expect(r.calls).toEqual([]);
    expect(result.warnings.join('\n')).toMatch(/skipped install scripts of app@1.0.0/);
  });

  it("scripts: 'run' runs the stages in order, dependencies first, in the package directory", async () => {
    const { run } = await setup(fixture, { dependencies: { app: '1.0.0' } });
    const r = runner();
    const result = await run({ scripts: 'run', scriptRunner: r.run });
    expect(r.calls.map((c) => `${c.package}:${c.stage}`)).toEqual(['dep@1.0.0:postinstall', 'app@1.0.0:preinstall', 'app@1.0.0:install', 'app@1.0.0:postinstall']);
    expect(r.calls[1]).toMatchObject({ cwd: '/node_modules/app', command: 'echo pre' });
    expect(result.warnings.join('\n')).not.toMatch(/skipped install scripts/);
  });

  it('streams output to the install log channel and reports script progress', async () => {
    const { run } = await setup(fixture, { dependencies: { app: '1.0.0' } });
    const out: string[] = [];
    const phases: InstallProgress['phase'][] = [];
    await run({ scripts: 'run', scriptRunner: runner().run, onScriptOutput: (id, stream, data) => out.push(`${id} ${stream} ${data.trim()}`), onProgress: (p) => phases.push(p.phase) });
    expect(out).toContain('dep@1.0.0 stdout ran postinstall');
    expect(phases).toContain('script');
  });

  it('the allowlist limits which packages run scripts', async () => {
    const { run } = await setup(fixture, { dependencies: { app: '1.0.0' } });
    const r = runner();
    await run({ scripts: 'run', scriptRunner: r.run, scriptAllowlist: ['dep'] });
    expect(r.calls.map((c) => c.package)).toEqual(['dep@1.0.0']);
  });

  it('a failing script fails the install; an optional package only warns', async () => {
    const failing = await setup(fixture, { dependencies: { app: '1.0.0' } });
    await expect(failing.run({ scripts: 'run', scriptRunner: runner(() => 1).run })).rejects.toBeInstanceOf(InstallScriptError);

    const optional = await setup(fixture, { optionalDependencies: { dep: '1.0.0' } });
    const result = await optional.run({ scripts: 'run', scriptRunner: runner(() => 2).run });
    expect(result.warnings.join('\n')).toMatch(/optional dep@1.0.0: postinstall script failed with exit code 2/);
  });

  it('only packages unpacked this run run their scripts', async () => {
    const { run } = await setup(fixture, { dependencies: { app: '1.0.0' } });
    const r = runner();
    await run({ scripts: 'run', scriptRunner: r.run });
    const before = r.calls.length;
    await run({ scripts: 'run', scriptRunner: r.run });
    expect(r.calls.length).toBe(before);
  });

  it("scripts: 'run' without a runner warns and skips", async () => {
    const { run } = await setup(fixture, { dependencies: { app: '1.0.0' } });
    const result = await run({ scripts: 'run' });
    expect(result.warnings.join('\n')).toMatch(/needs a scriptRunner/);
  });
});
