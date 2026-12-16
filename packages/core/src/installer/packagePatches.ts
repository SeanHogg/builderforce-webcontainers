/**
 * A pnpm workspace's `patchedDependencies`: which packages are patched, with which patch file, and how an installed
 * copy records the patch it carries.
 *
 * - The declarations come from `pnpm-workspace.yaml`, with the root lock's `patchedDependencies` as the fallback
 *   (a key the YAML has wins). Each maps `name@version` (or `name`, or `name@<range>`) to a patch file relative to the
 *   workspace root; every declared file is read once, up front, so a missing one fails before anything installs.
 * - Each patch has a hash (sha256 hex of its text, CRLF read as LF), as pnpm's `patch_hash`. A patched copy's identity
 *   is `name@version(patch_hash=<hash>)`, never the plain `name@version` of an unpatched copy of the same version, so
 *   an install never takes one for the other. The package cache only ever holds the published tarball (keyed by its
 *   integrity); the patch is applied to the unpacked files.
 * - Which installed copies carry which patch is recorded in `node_modules/.bfwc-patches.json` (location → hash):
 *   package.json alone cannot say, since a patch need not touch it.
 */
import { join } from '../paths.js';
import type { VirtualFileSystem } from '../vfs.js';
import { hashAlgorithm } from '../node/hashes.js';
import type { ResolvedPackage } from './tree.js';
import { patchFor } from './workspaceLinks.js';
import { applyPatch } from './applyPatch.js';

export interface PackagePatch {
  /** The `patchedDependencies` key (`name@version`). */
  key: string;
  /** The patch file, relative to the workspace root, as declared. */
  path: string;
  /** The patch's text. */
  text: string;
  /** sha256 hex of the text (CRLF read as LF). */
  hash: string;
}

/** The record of patched copies, inside a project's node_modules. */
export const APPLIED_PATCHES_FILE = 'node_modules/.bfwc-patches.json';

const encoder = new TextEncoder();

/** pnpm's `patch_hash`: sha256 hex of the patch text, line endings normalized. */
export function patchHash(text: string): string {
  const digest = hashAlgorithm('sha256').digest(encoder.encode(text.replace(/\r\n/g, '\n')));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Read every declared patch (`declared`: key → path relative to `root`). A declared file that does not exist is an
 * error naming the key and the path.
 */
export function loadPackagePatches(fs: VirtualFileSystem, root: string, declared: Readonly<Record<string, string>>): Record<string, PackagePatch> {
  const out: Record<string, PackagePatch> = {};
  for (const [key, path] of Object.entries(declared)) {
    const file = join(root, path);
    const text = fs.isFile(file) ? fs.readText(file) : undefined;
    if (text === undefined) throw new Error(`patchedDependencies: the patch for ${key}, ${path}, does not exist (${file}).`);
    out[key] = { key, path, text, hash: patchHash(text) };
  }
  return out;
}

/** The patch each registry package of the tree gets, by location. The workspace's own (local) copies are never patched. */
export function patchesForTree(nodes: Iterable<ResolvedPackage>, patches: Readonly<Record<string, PackagePatch>> | undefined): Map<string, PackagePatch> {
  const out = new Map<string, PackagePatch>();
  if (!patches || Object.keys(patches).length === 0) return out;
  for (const node of nodes) {
    if (node.manifest.localDir) continue;
    const patch = patchFor(patches, node.manifest.name, node.manifest.version);
    if (patch) out.set(node.location, patch);
  }
  return out;
}

/** A copy's identity: `name@version`, plus `(patch_hash=<hash>)` when it is patched. */
export const patchedId = (id: string, hash: string | undefined): string => (hash ? `${id}(patch_hash=${hash})` : id);

/** The installed copies that carry a patch: location → hash. */
export function readAppliedPatches(fs: VirtualFileSystem, base: string): Map<string, string> {
  const text = fs.readText(join(base, APPLIED_PATCHES_FILE));
  if (text === undefined) return new Map();
  try {
    const doc = JSON.parse(text) as unknown;
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return new Map();
    return new Map(Object.entries(doc).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch {
    return new Map(); // an unreadable record: every patched copy is reinstalled, never trusted
  }
}

/**
 * Record the copies that now carry a patch (none: the record is removed). A location with no installed package left
 * (pruned, or removed after a failed patch) is dropped.
 */
export function writeAppliedPatches(fs: VirtualFileSystem, base: string, applied: ReadonlyMap<string, string>): void {
  const file = join(base, APPLIED_PATCHES_FILE);
  const present = [...applied].filter(([location]) => fs.isFile(join(base, location, 'package.json')));
  if (present.length === 0) {
    if (fs.exists(file)) fs.rm(file);
    return;
  }
  fs.writeFile(file, JSON.stringify(Object.fromEntries(present.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), null, 2) + '\n');
}

/**
 * Apply `patch` to the package unpacked at `dir`. When it does not apply, the package is removed before the error
 * goes on, so it is never left installed unpatched: the next install unpacks it again.
 */
export function applyPackagePatch(fs: VirtualFileSystem, dir: string, patch: PackagePatch): void {
  try {
    applyPatch(fs, dir, patch.text, patch.path);
  } catch (error) {
    fs.rm(dir);
    throw error;
  }
}
