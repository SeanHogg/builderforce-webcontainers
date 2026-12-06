/**
 * What `VirtualFileSystem` keeps for a pack mounted below it (vfs/layeredMount.ts):
 * the layer, and the bookkeeping that lets the file system's own maps (the
 * overlay) and the layer answer as one.
 *
 * The maps are the file system's; this class only reads and changes them
 * through the rules below, which keep every answer identical to an eager `seed`:
 *
 *   - A directory the layer holds gets its children map (read from the layer)
 *     the first time something under it changes (`entriesOf`). Until then the
 *     layer answers for it.
 *   - A directory that was taken over and is gone is marked (`gone`), so the
 *     layer never answers for it again.
 *   - A file the overlay replaced keeps its mounted place in listings; a removed
 *     one loses it (`orderedFiles`).
 *   - An unread seeded copy that is replaced or removed is dropped (`retire`),
 *     so its pack can be released.
 */
import type { FileContent } from '../vfs.js';
import { NO_LAYER, PackLayer, type MountLayer } from './layeredMount.js';
import type { PackReader } from './packReader.js';

/** What is still held from the packs mounted into a file system. */
export interface MountStats {
  /** Mounted files not read, replaced or removed yet. */
  pendingLazy: number;
  /** The pack's buffer is still held (some mounted file is unread). */
  packRetained: boolean;
}

export class MountedBase {
  private layer: MountLayer = NO_LAYER;
  /** Directories whose children map is the truth, present or gone, once the layer's copy was taken over. */
  private readonly materialised = new Set<string>();

  constructor(
    /** Only asked what it holds (and, for an unread seeded copy, to drop it): the file system alone writes the map. */
    private readonly files: ReadonlyMap<string, unknown>,
    private readonly children: Map<string, Set<string>>,
    /** Explicit directories made after the mount (mounted ones live in the layer until removed). */
    private readonly explicit: Set<string>,
  ) {}

  /**
   * Make `pack` the layer when the file system is still empty. Returns how many
   * files it holds (the caller advances its version clock by that many), or
   * undefined when the file system is not empty and the caller must seed instead.
   */
  mount(pack: PackReader, versionBase: number): number | undefined {
    const empty = this.layer === NO_LAYER && this.files.size === 0 && this.explicit.size === 0 && this.children.size === 1 && this.children.get('/')!.size === 0;
    if (!empty) return undefined;
    this.layer = new PackLayer(pack, versionBase, Date.now());
    this.children.set('/', new Set(this.layer.names('/')));
    this.materialised.add('/');
    return pack.fileCount;
  }

  stats(): MountStats {
    let pendingLazy = this.layer.pending;
    for (const stored of this.files.values()) if (typeof stored === 'function') pendingLazy++;
    return { pendingLazy, packRetained: this.layer.retained };
  }

  hasFile = (key: string): boolean => this.files.has(key) || this.layer.file(key);

  hasDir = (key: string): boolean => this.children.has(key) || (!this.materialised.has(key) && this.layer.dir(key));

  isExplicit = (key: string): boolean => this.explicit.has(key) || this.layer.explicitDir(key);

  /** Make `key` explicit (a no-op when it already is). */
  markExplicit(key: string): void {
    if (!this.isExplicit(key)) this.explicit.add(key);
  }

  /** `key` stops being explicit. */
  dropExplicit(key: string): void {
    this.explicit.delete(key);
    this.layer.removeExplicit(key);
  }

  /**
   * The children of `dir` for changing them: its own map, or (a directory the
   * layer holds, not yet touched) a map made from the layer's children, which
   * the file system owns from then on. Undefined when there is no such directory.
   */
  entriesOf = (dir: string): Set<string> | undefined => {
    const own = this.children.get(dir);
    if (own || this.materialised.has(dir) || !this.layer.dir(dir)) return own;
    const names = new Set(this.layer.names(dir));
    this.children.set(dir, names);
    this.materialised.add(dir);
    return names;
  };

  /** `dir` was taken over and is gone: the layer must not answer for it again. */
  gone(dir: string): void {
    if (this.layer !== NO_LAYER) this.materialised.add(dir);
  }

  /** Children of a directory nobody has changed: its own map's, or the layer's. */
  names(dir: string): string[] {
    return this.materialised.has(dir) ? [] : this.layer.names(dir);
  }

  /** `key` is about to be replaced or removed: an unread seeded copy is dropped, the layer's copy retired. */
  retire(key: string, how: 'replace' | 'remove'): void {
    const stored = this.files.get(key);
    if (typeof stored === 'function') (stored as unknown as { drop?: () => void }).drop?.();
    if (how === 'remove') this.layer.remove(key);
    else this.layer.replace(key);
  }

  read(key: string): FileContent | undefined {
    return this.layer.read(key);
  }

  size(key: string): number | undefined {
    return this.layer.size(key);
  }

  version(key: string): number | undefined {
    return this.layer.version(key);
  }

  mtime(key: string): number | undefined {
    return this.layer.mtime(key);
  }

  /** Mounted files the overlay has not taken over (any order). */
  mountedFiles(): string[] {
    return this.layer.files();
  }

  /** Every file path in the order a Map holding them would iterate: mount order, then writes. */
  orderedFiles(): string[] {
    if (this.layer === NO_LAYER) return [...this.files.keys()];
    const mounted = this.layer.order();
    const seen = new Set(mounted);
    return [...mounted, ...[...this.files.keys()].filter((path) => !seen.has(path))];
  }

  /** Explicit directories in the order a Set holding them would iterate. */
  orderedExplicit(): string[] {
    return [...this.layer.explicitDirs(), ...this.explicit];
  }
}
