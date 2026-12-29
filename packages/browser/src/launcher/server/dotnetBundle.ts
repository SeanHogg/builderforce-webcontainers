/**
 * The .NET runtime bundle for the launcher. `createDotnetProvider` needs
 * `dotnet.bundleUrl`; the release publishes the bundle as
 * `@seanhogg/builderforce-webcontainers-dotnet` (a directory holding `manifest.json`,
 * `_framework/` and `refs/` — the net10.0 bundle at its root — and `frameworks.json` with
 * the other frameworks' directories, such as `net11.0/`). The launcher serves it from `dotnetBundleDir`, else
 * from that package when it resolves (beside the project, then beside this package);
 * with neither, the page declines .NET services with the reason below.
 */
import { extname } from 'node:path';
// The bundle's declaration imports nothing (scripts load it directly), so the Node-side launcher may import it.
import { DOTNET_BUNDLE } from '../../runtimes/dotnet/dotnetBundle.js';
import { findPackageDir, holdsFile, readBundleFile } from './packageBundle.js';

/** The bundle's npm package: spelled once, in `DOTNET_BUNDLE.npmPackage`. */
export const DOTNET_BUNDLE_PACKAGE = DOTNET_BUNDLE.npmPackage;

export type DotnetBundleSource = { dir: string } | { dir: null; reason: string };

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.json': 'application/json',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.dll': 'application/octet-stream',
  '.pdb': 'application/octet-stream',
  '.dat': 'application/octet-stream',
  '.blat': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
};

/** Where the bundle is: `explicit`, else the package beside `projectDir`, else beside this module. */
export async function resolveDotnetBundle(projectDir: string, explicit?: string): Promise<DotnetBundleSource> {
  if (explicit) {
    return await holdsFile(explicit, 'manifest.json')
      ? { dir: explicit }
      : { dir: null, reason: `dotnetBundleDir (${explicit}) holds no manifest.json.` };
  }
  const dir = await findPackageDir(DOTNET_BUNDLE_PACKAGE, projectDir, 'manifest.json');
  return dir ? { dir } : { dir: null, reason: `${DOTNET_BUNDLE_PACKAGE} is not installed (install it, or pass dotnetBundleDir).` };
}

/** A file of the bundle at `relativePath` (`_framework/dotnet.js`, `net11.0/_framework/dotnet.js`); null when it is missing or outside the bundle. */
export async function readDotnetBundleFile(dir: string, relativePath: string): Promise<{ body: Buffer; contentType: string } | null> {
  const file = await readBundleFile(dir, relativePath);
  return file && { body: file.body, contentType: CONTENT_TYPES[extname(file.path).toLowerCase()] ?? 'application/octet-stream' };
}
