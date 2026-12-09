/**
 * What the .NET runtime bundle holds, declared once: read by the runtime (the
 * project planner accepts exactly these NuGet packages) and by
 * scripts/build-dotnet-runtime.mjs, which loads this file directly (Node strips
 * the types) — so it imports nothing.
 *
 * The bundle is a URL artifact the host serves, never part of this npm package:
 * Mono's browser-wasm runtime and the host program (dotnet-host/), ASP.NET
 * Core's assemblies, Roslyn, the patched Npgsql, and the reference assemblies
 * builds compile against. Each release publishes it on its own as
 * {@link DOTNET_BUNDLE.npmPackage} at this package's exact version
 * (scripts/pack-dotnet-runtime.mjs, .github/workflows/release.yml): the immutable,
 * versioned source a host mirrors to serve the bundle beside its preview (npm never
 * accepts a version twice, so a version's bytes never change).
 */

/** A NuGet package the bundle carries: a project may reference it (any version; the bundled one is used). */
export interface BundledPackage {
  /** The package id as NuGet spells it. */
  readonly name: string;
  readonly version: string;
  /** Where its source is built from (patched for browser-wasm). */
  readonly repository: string;
  /** The release tag `commit` is (for people; the build fetches the commit, never the tag, which can be moved). */
  readonly tag: string;
  /** The exact commit built, checked after the fetch (`git rev-parse HEAD`). */
  readonly commit: string;
}

export const DOTNET_BUNDLE = {
  /** The manifest format the loader reads (2: every file's SHA-256, per packed reference too). */
  format: 2,
  /** The root file indexing the framework bundles (frameworks.json): framework → its directory relative to the root (net10.0 → ".", the root being a plain net10.0 bundle, so older runtimes load it as is). */
  index: 'frameworks.json',
  /** The format of the index. */
  indexFormat: 1,
  /** The framework bundles, one per runtime major: each has its own manifest.json, `_framework/` and `refs/`: net10.0 at the root, the others in a directory named for the framework. */
  frameworks: ['net10.0', 'net11.0'] as readonly string[],
  /** The bundle a project built for net5.0–net10.0 runs on, and what new projects target (net8.0 and net9.0 projects compile against it). */
  targetFramework: 'net10.0',
  /** The host program's assembly (dotnet-host/BfwcDotnetHost.csproj), whose exports the Worker calls. */
  hostAssembly: 'Bfwc.DotnetHost',
  /** The npm package each release publishes the built bundle as, at the browser package's version. */
  npmPackage: '@seanhogg/builderforce-webcontainers-dotnet',
  /** Lower-cased package id → package. */
  packages: {
    npgsql: { name: 'Npgsql', version: '9.0.3', repository: 'https://github.com/npgsql/npgsql.git', tag: 'v9.0.3', commit: '97dc1739c6cf5890acf450f20f04e64c14c7ffd5' },
  } as Readonly<Record<string, BundledPackage>>,
} as const;

/**
 * The framework bundle that builds and runs a project's target framework: net5.0–net10.0 on the net10.0 bundle,
 * net11.0 on the net11.0 one. Anything else (net12.0 and later, net48, garbage) throws, naming what is supported:
 * there is no silent fallback to a runtime the project was not written for. Surrounding whitespace is trimmed (a
 * project file's `<TargetFramework> net10.0 </TargetFramework>` is read that way by MSBuild); net10.5 and the like are refused.
 */
export function bundleFrameworkFor(targetFramework: string): string {
  const match = /^net(\d+)\.0$/i.exec(targetFramework.trim());
  const major = match ? Number(match[1]) : 0;
  if (major >= 5 && major <= 10) return 'net10.0';
  if (major === 11) return 'net11.0';
  throw new Error(`Target framework "${targetFramework || '(none)'}" is not supported by the browser .NET runtime; it supports net5.0 through net10.0 (run as net10.0) and net11.0.`);
}

/** Where a framework's bundle lives relative to the bundle root: the root itself for the default framework (a plain net10.0 bundle, as before .NET 11), else a directory named for it. */
export const bundleDirOf = (framework: string): string => (framework === DOTNET_BUNDLE.targetFramework ? '.' : framework);

/** Where a host gets the bundle, as messages tell it: the npm package first, building from source as the alternative. */
export const DOTNET_BUNDLE_SOURCE = `install ${DOTNET_BUNDLE.npmPackage} at the same version as @seanhogg/builderforce-webcontainers and serve its directory (or build it from source with scripts/build-dotnet-runtime.mjs)`;
