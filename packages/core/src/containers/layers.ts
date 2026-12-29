/**
 * An image's root file system from its layers. Files that are hard links of each
 * other share ONE `data` array, which is how {@link rootfsArchive} writes them as links again (BusyBox is one program
 * under hundreds of names).
 */
import { writeTar, type TarEntry } from '../installer/tar.js';

/** Entries by path, without a leading slash. A `hardlink` entry never appears: it is a file sharing its target's data. */
export type RootFs = Map<string, TarEntry>;

const WHITEOUT = '.wh.';
const OPAQUE = '.wh..wh..opq';
const MAX_LINKS = 40;
const PAGE = 4096;

export class ImageLayerError extends Error {
  override readonly name = 'ImageLayerError';
}

/** `path` as a rootfs key. A path that names its way out of the root is refused. */
function keyOf(path: string): string {
  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.includes('..') || path.includes('\0')) throw new ImageLayerError(`The image has a path that leaves its root: ${JSON.stringify(path)}.`);
  return segments.join('/');
}

const parentOf = (key: string) => key.slice(0, Math.max(key.lastIndexOf('/'), 0));
const nameOf = (key: string) => key.slice(key.lastIndexOf('/') + 1);
const joinKey = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);

/** Where `path` really is: symbolic links followed inside the root, `..` stopping at it, as in a chroot. */
export function resolveInRootfs(rootfs: RootFs, path: string): string {
  const pending = path.split('/').filter(Boolean).reverse();
  let current = '';
  let links = 0;
  while (pending.length > 0) {
    const segment = pending.pop()!;
    if (segment === '.') continue;
    if (segment === '..') {
      current = parentOf(current);
      continue;
    }
    const next = joinKey(current, segment);
    const entry = rootfs.get(next);
    if (entry?.type !== 'symlink') {
      current = next;
      continue;
    }
    if (++links > MAX_LINKS) throw new ImageLayerError(`The image has a loop of symbolic links at /${next}.`);
    const target = entry.linkpath ?? '';
    if (target.startsWith('/')) current = '';
    pending.push(...target.split('/').filter(Boolean).reverse());
  }
  return current;
}

/** The key `path` is stored under: its directory's links followed, its own name kept. */
function storedKey(rootfs: RootFs, path: string): string {
  const key = keyOf(path);
  const parent = parentOf(key);
  return parent ? joinKey(resolveInRootfs(rootfs, parent), nameOf(key)) : key;
}

/** Drop every path for which `gone` holds of the path or, unless `selfOnly`, of a directory above it. */
function removeTrees(rootfs: RootFs, trees: ReadonlySet<string>, contentsOnly: ReadonlySet<string>): void {
  if (trees.size === 0 && contentsOnly.size === 0) return;
  for (const key of [...rootfs.keys()]) {
    let removed = trees.has(key);
    for (let above = parentOf(key); !removed; above = parentOf(above)) {
      removed = trees.has(above) || contentsOnly.has(above);
      if (above === '') break;
    }
    if (removed) rootfs.delete(key);
  }
}

/** Put one entry in place, following its directory's links. */
export function placeEntry(rootfs: RootFs, entry: TarEntry): void {
  const key = storedKey(rootfs, entry.path);
  if (key === '') return;
  const existing = rootfs.get(key);
  if (entry.hardlink) {
    const target = rootfs.get(storedKey(rootfs, entry.linkpath ?? ''));
    if (!target) throw new ImageLayerError(`The image links /${key} to a file it does not have: ${entry.linkpath}.`);
    rootfs.set(key, { ...target, path: key });
    return;
  }
  if (existing?.type === 'directory' && entry.type !== 'directory') removeTrees(rootfs, new Set([key]), new Set());
  rootfs.set(key, { ...entry, path: key });
}

export function applyLayer(rootfs: RootFs, layer: readonly TarEntry[]): void {
  const trees = new Set<string>();
  const contentsOnly = new Set<string>();
  const added: TarEntry[] = [];
  for (const entry of layer) {
    const key = keyOf(entry.path);
    const name = nameOf(key);
    if (name === OPAQUE) contentsOnly.add(resolveInRootfs(rootfs, parentOf(key)));
    else if (name.startsWith(WHITEOUT)) trees.add(joinKey(resolveInRootfs(rootfs, parentOf(key)), name.slice(WHITEOUT.length)));
    else added.push(entry);
  }
  // A whiteout hides what lower layers hold, never what this one adds.
  removeTrees(rootfs, trees, contentsOnly);
  for (const entry of added) placeEntry(rootfs, entry);
}

export function applyLayers(layers: Iterable<readonly TarEntry[]>): RootFs {
  const rootfs: RootFs = new Map();
  for (const layer of layers) applyLayer(rootfs, layer);
  return rootfs;
}

/** The entries in path order, so a directory precedes its contents, with files that share data as hard links. */
function* archiveEntries(rootfs: RootFs): Generator<TarEntry> {
  const firstWith = new Map<Uint8Array, string>();
  for (const key of [...rootfs.keys()].sort()) {
    const entry = rootfs.get(key)!;
    if (entry.type === 'file' && entry.data.length > 0) {
      const first = firstWith.get(entry.data);
      if (first !== undefined) {
        yield { ...entry, type: 'symlink', hardlink: true, linkpath: first };
        continue;
      }
      firstWith.set(entry.data, key);
    }
    yield entry;
  }
}

export const rootfsArchive = (rootfs: RootFs): Uint8Array => writeTar(archiveEntries(rootfs));

/** The memory the files take once unpacked into a memory file system. */
export function rootfsBytes(rootfs: RootFs): number {
  const counted = new Set<Uint8Array>();
  let bytes = 0;
  for (const { data } of rootfs.values()) {
    if (data.length === 0 || counted.has(data)) continue;
    counted.add(data);
    bytes += Math.ceil(data.length / PAGE) * PAGE;
  }
  return bytes;
}
