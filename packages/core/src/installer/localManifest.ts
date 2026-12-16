/**
 * The manifest of a local directory dependency (a `link:`/`file:` path, a `workspace:` project, a lockfile
 * `link:`), read from its package.json on disk. Its `localDir` tells the installer to copy the directory instead of
 * fetching a tarball; its own dependencies resolve through the normal tree.
 */
import type { VirtualFileSystem } from '../vfs.js';
import { join } from '../paths.js';
import type { PackageManifest } from './registry.js';
import type { PackageJson } from './spec.js';

/** `name`'s manifest from `dir`/package.json; rejects (with `label`, the dependency as declared) when there is none or it is not JSON. */
export function readLocalManifest(fs: VirtualFileSystem, name: string, dir: string, label: string, tarball: string): Promise<PackageManifest> {
  let local: PackageJson | undefined;
  try {
    local = JSON.parse(fs.readText(join(dir, 'package.json')) ?? 'null') ?? undefined;
  } catch {
    local = undefined;
  }
  if (!local) return Promise.reject(new Error(`${label}: no package.json at ${dir}.`));
  return Promise.resolve({
    name,
    version: local.version ?? '0.0.0',
    dependencies: local.dependencies,
    optionalDependencies: local.optionalDependencies,
    peerDependencies: local.peerDependencies,
    peerDependenciesMeta: local.peerDependenciesMeta as PackageManifest['peerDependenciesMeta'],
    bin: local.bin,
    os: local.os as string[] | undefined,
    cpu: local.cpu as string[] | undefined,
    engines: local.engines as Record<string, string> | undefined,
    dist: { tarball },
    localDir: dir,
  });
}
