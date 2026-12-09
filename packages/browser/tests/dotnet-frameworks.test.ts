/**
 * The .NET runtime bundle's two frameworks: which bundle a target framework runs on, what a net11.0 project is
 * planned with, and the pinned runtime versions (dotnet-host/runtimes.json).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { planBuild, type ProjectFiles } from '../src/runtimes/dotnet/dotnetBuildPlan.js';
import { DOTNET_BUNDLE, bundleFrameworkFor } from '../src/runtimes/dotnet/dotnetBundle.js';
import { frameworkOfAssembly } from '../src/runtimes/dotnet/dotnetProgram.js';

const project = (tfm: string): ProjectFiles => {
  const files: Record<string, string> = {
    '/p/p.csproj': `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><OutputType>Exe</OutputType></PropertyGroup></Project>`,
    '/p/Program.cs': '',
  };
  return { readText: (path) => files[path], list: () => Object.keys(files), isDirectory: (path) => path === '/p' || path === '/' };
};

describe('bundleFrameworkFor', () => {
  it('runs net5.0 through net10.0 on the net10.0 bundle and net11.0 on the net11.0 one', () => {
    for (const tfm of ['net5.0', 'net6.0', 'net8.0', 'net9.0', 'net10.0']) expect(bundleFrameworkFor(tfm)).toBe('net10.0');
    expect(bundleFrameworkFor('net11.0')).toBe('net11.0');
    expect(bundleFrameworkFor('NET11.0')).toBe('net11.0');
  });

  it('refuses net12.0 and anything unknown, naming the supported frameworks', () => {
    for (const tfm of ['net12.0', 'net48', 'netstandard2.0', 'net4.0', 'net10.5', 'garbage', '']) {
      expect(() => bundleFrameworkFor(tfm), tfm).toThrow(/net5\.0 through net10\.0 \(run as net10\.0\) and net11\.0/);
    }
    expect(() => bundleFrameworkFor('net12.0')).toThrow('"net12.0"');
  });

  it('every framework it returns is one the bundle carries', () => {
    for (const tfm of ['net5.0', 'net10.0', 'net11.0']) expect(DOTNET_BUNDLE.frameworks).toContain(bundleFrameworkFor(tfm));
  });
});

describe('planning by framework', () => {
  it('regression: a net11.0 project plans with LangVersion 15, NET11_0_OR_GREATER, and the net11.0 bundle', () => {
    const planned = planBuild(project('net11.0'), '/p/p.csproj', 'Debug');
    if (!planned.ok) throw new Error(planned.reason);
    expect(planned.plan.langVersion).toBe('15');
    expect(planned.plan.defines).toEqual(expect.arrayContaining(['NET11_0', 'NET11_0_OR_GREATER', 'NET10_0_OR_GREATER']));
    expect(planned.plan.bundleFramework).toBe('net11.0');
    expect(planned.plan.outputPath).toBe('/p/bin/Debug/net11.0/p.dll');
  });

  it('keeps net10.0 and older on the net10.0 bundle', () => {
    for (const tfm of ['net8.0', 'net10.0']) {
      const planned = planBuild(project(tfm), '/p/p.csproj', 'Debug');
      expect(planned).toMatchObject({ ok: true, plan: { bundleFramework: 'net10.0' } });
    }
    const net10 = planBuild(project('net10.0'), '/p/p.csproj', 'Debug');
    expect(net10).toMatchObject({ ok: true, plan: { langVersion: '14' } });
    if (net10.ok) expect(net10.plan.defines).not.toContain('NET11_0_OR_GREATER');
  });

  it('declines net12.0 with the supported list', () => {
    expect(planBuild(project('net12.0'), '/p/p.csproj', 'Debug')).toMatchObject({ ok: false, reason: expect.stringContaining('net11.0') });
  });

  it('runs a built assembly on the framework in its output path', () => {
    expect(frameworkOfAssembly('/p/bin/Debug/net11.0/p.dll')).toBe('net11.0');
    expect(frameworkOfAssembly('/p/bin/Debug/net8.0/p.dll')).toBe('net10.0');
    expect(frameworkOfAssembly('/tmp/dotnet-run/app/app.dll')).toBe('net10.0');
  });
});

describe('dotnet-host/runtimes.json', () => {
  const runtimes = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'dotnet-host', 'runtimes.json'), 'utf8')) as Record<string, string>;

  it('has exactly the bundle frameworks as keys', () => {
    expect(Object.keys(runtimes).sort()).toEqual(['net10.0', 'net11.0']);
    expect(Object.keys(runtimes).sort()).toEqual([...DOTNET_BUNDLE.frameworks].sort());
  });

  it("pins each framework to a runtime of that framework's major", () => {
    for (const [framework, version] of Object.entries(runtimes)) {
      expect(version, framework).toMatch(/^\d+\.\d+\.\d+$/);
      expect(Number(version.split('.')[0]), framework).toBe(Number(/^net(\d+)\./.exec(framework)![1]));
    }
  });
});
