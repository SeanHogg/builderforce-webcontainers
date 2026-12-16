/**
 * The project on disk as a core `WorkspaceReader`, so the launcher server resolves `workspace:` links with the same
 * code the page's views use (`shared/workspaceProjectLinks.ts`). Paths are in the reader's own space: the project
 * root is `/`, so the workspace lookup (`findWorkspaceRoot`, which walks up to `/`) never leaves the project.
 *
 * Contained like every other project read: a path is followed only through real directories (any symlinked segment,
 * file or directory, is treated as absent), and a file over `MAX_MANIFEST_BYTES` is an error naming it, which the
 * resolver reports. Synchronous because core's workspace reader is; it reads only `pnpm-workspace.yaml`, the
 * directories its `packages` globs can reach, and their `package.json` files.
 */
import { lstatSync, readdirSync, readFileSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import type { DirectoryEntry, WorkspaceReader } from '@seanhogg/builderforce-webcontainers-core';
import { MAX_MANIFEST_BYTES } from '../../shared/localLinks.js';

/** The reader-space path `/a/b` → its absolute path under `root`, or null when a segment is `..`. */
function onDisk(root: string, path: string): string | null {
  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.includes('..')) return null;
  return join(root, ...segments);
}

/** The lstat of `path` (reader space) when every segment of it is real (no symlink anywhere); null otherwise. */
function realStat(root: string, path: string): Stats | null {
  if (onDisk(root, path) === null) return null;
  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.');
  let at = root;
  let stat: Stats | null = null;
  for (const segment of segments) {
    at = join(at, segment);
    stat = lstatSync(at, { throwIfNoEntry: false }) ?? null;
    if (!stat || stat.isSymbolicLink()) return null;
  }
  return stat ?? lstatSync(root, { throwIfNoEntry: false }) ?? null;
}

export function projectWorkspaceReader(root: string): WorkspaceReader {
  return {
    isFile: (path) => realStat(root, path)?.isFile() ?? false,
    readText: (path) => {
      const stat = realStat(root, path);
      if (!stat?.isFile()) return undefined;
      if (stat.size > MAX_MANIFEST_BYTES) throw new Error(`${path.replace(/^\//, '')} is larger than ${MAX_MANIFEST_BYTES} bytes`);
      return readFileSync(onDisk(root, path)!, 'utf8');
    },
    entries: (path): DirectoryEntry[] => {
      if (!realStat(root, path)?.isDirectory()) return [];
      return readdirSync(onDisk(root, path)!, { withFileTypes: true })
        .filter((entry) => entry.isFile() || entry.isDirectory()) // a symlink is neither: never followed
        .map((entry): DirectoryEntry => ({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    },
  };
}
