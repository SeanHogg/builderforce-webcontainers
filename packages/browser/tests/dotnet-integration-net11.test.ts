/**
 * .NET 11 on the real bundle, beside the net10.0 integration test (dotnet-integration.test.ts; same skip conditions:
 * until the bundle exists, scripts/build-dotnet-runtime.mjs, or BFWC_DOTNET_BUNDLE). A net11.0 console project is
 * built in the runtime by Roslyn (C# 15 by default, using C# 14 constructs) and run: the runtime it runs on reports
 * major version 11. The build's runtimeconfig.json names net11.0, and `dotnet bin/Debug/net11.0/app.dll` then runs
 * the built assembly on the net11.0 runtime again.
 *
 * Mono is a singleton of a realm, so the second process gets a fresh instance of dotnet.js (a cache-busting query on
 * its URL) instead of the one the first process started.
 */
import { describe, expect, it } from 'vitest';
import type { DotnetLoadOptions } from '../src/runtimes/dotnet/index.js';
import { DOTNET_BUNDLE_DIR, DOTNET_BUNDLE_URL, dotnetHost, loadBundledDotnet } from './dotnet-helpers.js';
import { readAll, until } from './php-helpers.js';

const CSPROJ = `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net11.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
</Project>
`;

// C# 14 constructs: the `field` keyword and null-conditional compound assignment (C# 14 is also net10.0's default; net8.0's is 12).
const PROGRAM = String.raw`var counter = new Counter();
counter.Value = 10;
Counter? maybe = counter;
maybe?.Value += 1;
Console.WriteLine($"major={Environment.Version.Major} value={counter.Value} lang={LangVersion.Name}");

class Counter
{
    public int Value { get; set { field = value; } }
}

static class LangVersion
{
#if NET11_0_OR_GREATER
    public const string Name = "net11";
#else
    public const string Name = "older";
#endif
}
`;

/** A second dotnet.js instance for the second process: the realm's first Mono is the first process's. */
let loads = 0;
const loadFresh = (options: DotnetLoadOptions) => {
  const suffix = `process=${++loads}`;
  // The same query on dotnet.js and on the runtime/native modules it imports itself.
  return loadBundledDotnet({ ...options, moduleUrlSuffix: suffix, importModule: (url) => import(/* @vite-ignore */ `${url}?${suffix}`) });
};

describe.skipIf(!DOTNET_BUNDLE_DIR)('.NET 11 console project (real bundle, offline)', () => {
  it('builds a net11.0 project and runs it on the .NET 11 runtime, then runs its dll by path', { timeout: 600_000 }, async () => {
    const { fs, processes } = dotnetHost({ 'app/app.csproj': CSPROJ, 'app/Program.cs': PROGRAM }, loadFresh, { bundleUrl: DOTNET_BUNDLE_URL });
    const run = processes.run('dotnet', ['run'], { cwd: '/app' });
    const output = await readAll(run.combinedOutput);
    expect(output).toContain('major=11 value=11 lang=net11');
    expect(await run.wait()).toBe(0);
    await until(() => fs.readText('/app/bin/Debug/net11.0/app.dll') !== undefined);
    await until(() => fs.readText('/app/bin/Debug/net11.0/app.runtimeconfig.json') !== undefined);
    expect(JSON.parse(fs.readText('/app/bin/Debug/net11.0/app.runtimeconfig.json')!)).toMatchObject({ runtimeOptions: { tfm: 'net11.0' } });

    const exec = processes.run('dotnet', ['bin/Debug/net11.0/app.dll'], { cwd: '/app' });
    expect(await readAll(exec.combinedOutput)).toContain('major=11 value=11 lang=net11');
    expect(await exec.wait()).toBe(0);
    processes.dispose();
  });
});
