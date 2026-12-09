/**
 * `moduleUrlSuffix`: a host that boots several .NET runtimes in one realm gives each boot fresh dotnet.runtime.js and
 * dotnet.native.js module instances (dotnet.js imports those itself, by the URL the resource loader names). Driven
 * through the resource-loader callback the loader installs on Mono's builder.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DOTNET_BUNDLE } from '../src/runtimes/dotnet/dotnetBundle.js';
import { loadDotnetRuntime, sha256Hex, type DotnetBundleManifest, type DotnetLoadOptions } from '../src/runtimes/dotnet/dotnetLoader.js';

type Loader = (type: string, name: string, uri: string, integrity: string, behavior: string) => string | Promise<Response> | null | undefined;

const text = (value: string) => new TextEncoder().encode(value);
const BASE = 'https://b.test/x/';
const globals = globalThis as { caches?: unknown };
const originalCaches = globals.caches;

/** Boot against an in-memory bundle with a fake Mono builder; the resource loader it was given (undefined when none was installed). */
async function bootedLoader(extra: Partial<DotnetLoadOptions>): Promise<Loader | undefined> {
  const entry = text('export const dotnet = {};');
  const manifest: DotnetBundleManifest = {
    format: DOTNET_BUNDLE.format,
    sdkVersion: '10.0.100',
    runtimeVersion: '10.0.0',
    targetFramework: 'net10.0',
    entry: '_framework/dotnet.js',
    assembly: 'Bfwc.DotnetHost',
    references: {},
    packages: {},
    files: { '_framework/dotnet.js': await sha256Hex(entry) },
  };
  const fetchFn: typeof fetch = async (input) => {
    const path = String(input).replace(BASE, '');
    if (path === 'manifest.json') return new Response(JSON.stringify(manifest));
    return path === '_framework/dotnet.js' ? new Response(entry as Uint8Array<ArrayBuffer>) : new Response('missing', { status: 404 });
  };
  let installed: Loader | undefined;
  const builder = {
    withEnvironmentVariables: () => builder,
    withModuleConfig: () => builder,
    withResourceLoader: (loader: Loader) => ((installed = loader), builder),
    create: async () => ({ Module: { FS: {} }, setModuleImports() {}, getAssemblyExports: async () => ({ Bfwc: { Host: { Exports: {} } } }) }),
  };
  await loadDotnetRuntime({ bundleUrl: BASE, env: {}, imports: {} as DotnetLoadOptions['imports'], fetch: fetchFn, importModule: async () => ({ dotnet: builder }), ...extra });
  return installed;
}

afterEach(() => {
  if (originalCaches === undefined) delete globals.caches;
  else globals.caches = originalCaches;
});

describe('moduleUrlSuffix', () => {
  it('regression: moduleUrlSuffix gives each in-realm boot fresh runtime and native module URLs', async () => {
    delete globals.caches;
    const loader = (await bootedLoader({ moduleUrlSuffix: 'process=2' }))!;
    expect(loader('dotnetjs', 'dotnet.runtime.js', 'https://b.test/x/dotnet.runtime.js', '', 'js-module-runtime')).toBe('https://b.test/x/dotnet.runtime.js?process=2');
    expect(loader('dotnetjs', 'dotnet.native.js', 'https://b.test/x/dotnet.native.js?v=1', '', 'js-module-native')).toBe('https://b.test/x/dotnet.native.js?v=1&process=2');
  });

  it('accepts a suffix written with its leading question mark', async () => {
    delete globals.caches;
    const loader = (await bootedLoader({ moduleUrlSuffix: '?process=3' }))!;
    expect(loader('dotnetjs', 'dotnet.runtime.js', 'https://b.test/x/dotnet.runtime.js', '', 'js-module-runtime')).toBe('https://b.test/x/dotnet.runtime.js?process=3');
  });

  it('with a suffix and no Cache API, non-JS assets are left to Mono (no cache path)', async () => {
    delete globals.caches;
    const loader = (await bootedLoader({ moduleUrlSuffix: 'process=2' }))!;
    expect(loader('assembly', 'System.Runtime.dll', 'https://b.test/x/System.Runtime.dll', 'sha256-x', 'assembly')).toBeUndefined();
  });

  it('without the option and without the Cache API, no resource loader is installed (unchanged)', async () => {
    delete globals.caches;
    expect(await bootedLoader({})).toBeUndefined();
  });

  it('without the option, with the Cache API: dotnetjs stays a plain URL and other assets go through the bundle cache', async () => {
    const store = { open: async () => ({ match: async () => undefined, put: async () => undefined }), keys: async () => [], delete: async () => true };
    globals.caches = store;
    const loader = (await bootedLoader({}))!;
    expect(loader('dotnetjs', 'dotnet.runtime.js', 'https://b.test/x/dotnet.runtime.js', '', 'js-module-runtime')).toBeUndefined();
    expect(loader('assembly', 'System.Runtime.dll', 'https://b.test/x/System.Runtime.dll', '', 'assembly')).toBeInstanceOf(Promise);
  });
});
