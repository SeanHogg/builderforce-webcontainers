/**
 * Which framework bundle runs `dotnet <assembly>`: the assembly's runtimeconfig.json first, then the nearest target
 * framework folder of its (cwd-resolved) path, else net10.0 with a note on stderr; a framework the runtime does not
 * support is an error, never a fallback.
 */
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { describe, expect, it } from 'vitest';
import { frameworkOfAssembly, tfmOfRuntimeConfig } from '../src/runtimes/dotnet/dotnetAssemblyFramework.js';
import { prepareInvocation } from '../src/runtimes/dotnet/dotnetProgram.js';

const config = (runtimeOptions: unknown) => JSON.stringify({ runtimeOptions });
const filesOf = (files: Record<string, string>) => ({ readText: (path: string) => files[path] });
const UNSUPPORTED = /net5\.0 through net10\.0 \(run as net10\.0\) and net11\.0/;

describe('tfmOfRuntimeConfig', () => {
  it('reads tfm, else the major of the framework version (one or a list)', () => {
    expect(tfmOfRuntimeConfig(config({ tfm: 'net11.0' }))).toBe('net11.0');
    expect(tfmOfRuntimeConfig(config({ framework: { name: 'Microsoft.NETCore.App', version: '11.0.0' } }))).toBe('net11.0');
    expect(tfmOfRuntimeConfig(config({ frameworks: [{ name: 'Microsoft.NETCore.App', version: '8.0.0' }] }))).toBe('net8.0');
    expect(tfmOfRuntimeConfig(config({}))).toBeUndefined();
  });
});

describe('frameworkOfAssembly', () => {
  it('regression: a runtimeconfig.json next to the dll decides, also in a -o directory with no tfm folder', () => {
    const files = filesOf({ '/out/p.runtimeconfig.json': config({ tfm: 'net11.0', framework: { name: 'Microsoft.NETCore.App', version: '11.0.0' } }) });
    expect(frameworkOfAssembly('/out/p.dll', files)).toBe('net11.0');
    expect(frameworkOfAssembly('/out/p.dll', filesOf({ '/out/p.runtimeconfig.json': config({ framework: { version: '11.0.0' } }) }))).toBe('net11.0');
    expect(frameworkOfAssembly('/out/p.dll', filesOf({ '/out/p.runtimeconfig.json': config({ tfm: 'net8.0' }) }))).toBe('net10.0');
  });

  it('regression: the runtimeconfig outranks a misleading path', () => {
    const files = filesOf({ '/p/bin/Debug/net8.0/p.runtimeconfig.json': config({ tfm: 'net11.0' }) });
    expect(frameworkOfAssembly('/p/bin/Debug/net8.0/p.dll', files)).toBe('net11.0');
  });

  it('falls back to the nearest tfm-looking path segment', () => {
    expect(frameworkOfAssembly('/p/bin/Debug/net11.0/p.dll', filesOf({}))).toBe('net11.0');
    expect(frameworkOfAssembly('/net11.0/work/bin/Debug/net8.0/p.dll', filesOf({}))).toBe('net10.0');
  });

  it('regression: a tfm the runtime does not support throws the supported-frameworks error, from the path or the runtimeconfig', () => {
    expect(() => frameworkOfAssembly('/p/bin/Debug/net12.0/p.dll', filesOf({}))).toThrow(UNSUPPORTED);
    expect(() => frameworkOfAssembly('/p/bin/Debug/net4.0/p.dll')).toThrow(UNSUPPORTED);
    expect(() => frameworkOfAssembly('/out/p.dll', filesOf({ '/out/p.runtimeconfig.json': config({ tfm: 'net12.0' }) }))).toThrow(UNSUPPORTED);
  });

  it('regression: with no signal it runs on net10.0 and says so once on stderr', () => {
    const lines: string[] = [];
    expect(frameworkOfAssembly('/tmp/dotnet-run/app/app.dll', filesOf({}), (text) => lines.push(text))).toBe('net10.0');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/running it on net10\.0/);
  });

  it('a runtimeconfig that is not JSON is reported, then the path decides', () => {
    const lines: string[] = [];
    expect(frameworkOfAssembly('/p/net11.0/p.dll', filesOf({ '/p/net11.0/p.runtimeconfig.json': '{ nope' }), (text) => lines.push(text))).toBe('net11.0');
    expect(lines.join('')).toContain('p.runtimeconfig.json is not valid JSON');
  });
});

describe('dotnet <assembly> (prepareInvocation)', () => {
  const run = async (files: Record<string, string>, cwd: string, assembly: string) => {
    const fs = new VirtualFileSystem();
    fs.writeTree(files);
    const err: string[] = [];
    const prepared = await prepareInvocation({ kind: 'exec', assembly, appArgs: [] }, { files: fs, cwd, env: {}, io: { stdout: () => {}, stderr: (text) => err.push(text) }, sendOps: () => {}, manifest: () => Promise.reject(new Error('unused')) });
    return { prepared, err: err.join('') };
  };

  it('regression: a relative dll from a net11.0 output folder runs on the net11.0 runtime', async () => {
    const { prepared } = await run({ 'p/bin/Debug/net11.0/p.dll': 'x' }, '/p/bin/Debug/net11.0', 'p.dll');
    expect(prepared).toMatchObject({ kind: 'runtime', work: { framework: 'net11.0' } });
  });

  it('regression: a relative dll below the project follows its own net11.0 path', async () => {
    const { prepared } = await run({ 'p/bin/Debug/net11.0/p.dll': 'x' }, '/p', 'bin/Debug/net11.0/p.dll');
    expect(prepared).toMatchObject({ kind: 'runtime', work: { framework: 'net11.0' } });
  });

  it('regression: an unsupported framework in the path stops the command with the supported list', async () => {
    const { prepared, err } = await run({ 'p/bin/Debug/net12.0/p.dll': 'x' }, '/p/bin/Debug/net12.0', 'p.dll');
    expect(prepared).toEqual({ kind: 'done', code: 1 });
    expect(err).toMatch(UNSUPPORTED);
  });

  it('regression: a dll with no signal runs on net10.0 and notes it on stderr', async () => {
    const { prepared, err } = await run({ 'tmp/app.dll': 'x' }, '/tmp', 'app.dll');
    expect(prepared).toMatchObject({ kind: 'runtime', work: { framework: 'net10.0' } });
    expect(err).toContain('net10.0');
  });
});
