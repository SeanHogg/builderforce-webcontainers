/**
 * How the installer picks a dependency that lives on disk, not on the registry: a `link:`/`file:` directory (relative
 * to the package that declares it), a `workspace:` project, or a dependency the importer's lock block links
 * (`version: link:../x`). Each one's manifest is read from its package.json (localManifest.ts); its `localDir` tells
 * the installer to copy the directory (`copyLocalPackage`) instead of fetching a tarball.
 */
import type { VirtualFileSystem } from '../vfs.js';
import { join } from '../paths.js';
import type { PackageManifest } from './registry.js';
import type { ParsedSpec } from './spec.js';
import type { ResolvedPackage } from './tree.js';
import { readLocalManifest } from './localManifest.js';
import { workspaceDirOf, type WorkspaceInstallContext } from './workspaceLinks.js';

export interface LocalPicks {
  /** A `link:` / `file:` directory, relative to the package that declares it (`owner`; none: the project). */
  pickLocal(spec: ParsedSpec, owner?: ResolvedPackage): Promise<PackageManifest>;
  /** A `workspace:` dependency, or one the project's lock block links: the workspace project's directory. */
  pickWorkspace(spec: ParsedSpec, lockedLink: string | undefined): Promise<PackageManifest>;
}

const LOCAL_SKIPPED = new Set(['node_modules', '.git']);

/**
 * Copy a local directory dependency into `dest`, as npm's `install-links` does: the package's own
 * dependencies resolve through the normal tree. What an earlier copy left is replaced, but the
 * `node_modules` the tree placed inside `dest` stays. package.json goes last, as in `unpackTarball`.
 */
export function copyLocalPackage(fs: VirtualFileSystem, src: string, dest: string): void {
  for (const name of fs.readdir(dest)) if (name !== 'node_modules') fs.rm(join(dest, name));
  const walk = (from: string, to: string, top: boolean) => {
    for (const { name, kind } of fs.entries(from)) {
      if (LOCAL_SKIPPED.has(name) || (top && name === 'package.json')) continue;
      if (kind === 'directory') walk(join(from, name), join(to, name), false);
      else fs.writeFile(join(to, name), fs.readFile(join(from, name)) ?? '');
    }
  };
  walk(src, dest, true);
  fs.writeFile(join(dest, 'package.json'), fs.readFile(join(src, 'package.json')) ?? '{}');
}

/** The local picks of the install of the project at `base` (one of `workspace`, when it is a pnpm workspace importer). */
export function localPicks(fs: VirtualFileSystem, base: string, workspace: WorkspaceInstallContext | undefined): LocalPicks {
  /** A local directory: its package.json is read from disk. `dir` itself must not be the project. */
  const pickDir = (spec: ParsedSpec, dir: string, label: string, tarball: string): Promise<PackageManifest> => {
    if (dir === base) return Promise.reject(new Error(`${label}: points back at the project itself.`));
    return readLocalManifest(fs, spec.name, dir, label, tarball);
  };
  return {
    pickLocal(spec, owner) {
      const label = `"${spec.name}@link:${spec.local}"`;
      const from = owner ? owner.manifest.localDir : base;
      if (!from) return Promise.reject(new Error(`${label}: a registry package cannot depend on a local directory.`));
      return pickDir(spec, join(from, spec.local!), label, spec.local!);
    },
    pickWorkspace(spec, lockedLink) {
      try {
        const dir = workspaceDirOf(spec, workspace, lockedLink, base);
        const declared = lockedLink !== undefined ? `link:${lockedLink}` : `workspace:${spec.workspace}`;
        return pickDir(spec, dir, `"${spec.name}@${declared}"`, lockedLink ?? declared);
      } catch (error) {
        return Promise.reject(error);
      }
    },
  };
}
