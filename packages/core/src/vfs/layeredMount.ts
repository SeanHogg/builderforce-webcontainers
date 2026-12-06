/**
 * The base layer of a file system mounted from a pack: the pack itself, consulted
 * on demand, under the file system's own maps (the overlay, which holds every
 * write). Mounting costs nothing beyond reading the pack's header: no path is
 * turned into a string, no index is built; a path is found by binary search
 * (packs list files and directories in sorted order) and a directory's children
 * are read off the sorted ranges.
 *
 * What the layer answers is what a pack mounted eagerly (`seed`) would have
 * stored, until the file system changes it:
 *
 *   - a file is `removed` or `replaced` once the overlay took it over (a
 *     replaced file keeps the position it was mounted in, as a Map entry does);
 *   - a directory's children are read from the pack only while the file system
 *     has not materialised that directory into its own children map (the first
 *     change under it does, see `VirtualFileSystem.entriesOf`), so a directory
 *     the layer answers for is exactly as mounted.
 *
 * Every file the layer holds counts as pending until it was read, replaced or
 * removed; at zero the pack's buffer is released (see packReader.ts).
 */
import type { FileContent } from '../vfs.js';
import type { PackReader } from './packReader.js';
import { utf8Length } from './textBytes.js';

/** What `VirtualFileSystem` asks of what is mounted below it. */
export interface MountLayer {
  /** A mounted file the overlay has not taken over. */
  file(path: string): boolean;
  /** The mount holds this directory (explicit, or with something below it) as mounted. */
  dir(path: string): boolean;
  /** A mounted explicit directory that was not removed. */
  explicitDir(path: string): boolean;
  /** Children of a mounted directory, in the order an eager mount links them: explicit directories' first, then files'. */
  names(dir: string): string[];
  read(path: string): FileContent | undefined;
  /** A mounted file's size in bytes (UTF-8 for text), without reading it when the pack can tell. */
  size(path: string): number | undefined;
  version(path: string): number | undefined;
  mtime(path: string): number | undefined;
  /** Mounted files the overlay has not taken over (any order). */
  files(): string[];
  /** Mounted files in mount order, replaced ones included (they keep their place), removed ones not. */
  order(): string[];
  /** Mounted explicit directories not removed, in mount order. */
  explicitDirs(): string[];
  /** The overlay now holds this file's new contents. */
  replace(path: string): void;
  /** The file is gone. */
  remove(path: string): void;
  /** The explicit directory is gone. */
  removeExplicit(path: string): void;
  readonly pending: number;
  readonly retained: boolean;
}

/** No mount: every question is "nothing there". */
export const NO_LAYER: MountLayer = {
  file: () => false,
  dir: () => false,
  explicitDir: () => false,
  names: () => [],
  read: () => undefined,
  size: () => undefined,
  version: () => undefined,
  mtime: () => undefined,
  files: () => [],
  order: () => [],
  explicitDirs: () => [],
  replace: () => undefined,
  remove: () => undefined,
  removeExplicit: () => undefined,
  pending: 0,
  retained: false,
};

const REPLACED = 1;
const REMOVED = 2;
/** Lookups remembered (hits and misses), so module resolution's repeated probes cost one search each. */
const MEMO_LIMIT = 65536;
/** Directory listings remembered (each holds its children's names). */
const NAMES_MEMO_LIMIT = 8192;

export class PackLayer implements MountLayer {
  /** File index → REPLACED | REMOVED. Absent: as mounted. */
  private readonly taken = new Map<number, number>();
  private readonly removedDirs = new Set<number>();
  private readonly decoded = new Map<number, FileContent>();
  private memo = new Map<string, number>();
  private dirMemo = new Map<string, boolean>();
  private namesMemo = new Map<string, string[]>();

  /**
   * @param versionBase the file system's version clock when the pack was mounted: file `i` is version `versionBase + i + 1`, as `seed` numbers them.
   * @param mountedAt every mounted file's mtime.
   */
  constructor(
    private readonly pack: PackReader,
    private readonly versionBase: number,
    private readonly mountedAt: number,
  ) {
    if (pack.pending === 0) pack.release();
  }

  get pending(): number {
    return this.pack.pending;
  }

  get retained(): boolean {
    return this.pack.retained;
  }

  file(path: string): boolean {
    return this.liveIndex(path) >= 0;
  }

  /** Remembered like `indexOf`: the answer is the pack's as mounted, which never changes, and resolution asks it for every probe. */
  dir(path: string): boolean {
    const known = this.dirMemo.get(path);
    if (known !== undefined) return known;
    const { fileCount } = this.pack;
    const prefix = path === '/' ? '/' : path + '/';
    const found = this.search(fileCount, this.total, path) >= 0 || this.hasBelow(0, fileCount, prefix) || this.hasBelow(fileCount, this.total, prefix);
    if (this.dirMemo.size >= MEMO_LIMIT) this.dirMemo = new Map();
    this.dirMemo.set(path, found);
    return found;
  }

  explicitDir(path: string): boolean {
    const at = this.search(this.pack.fileCount, this.total, path);
    return at >= 0 && !this.removedDirs.has(at);
  }

  /**
   * Remembered too (a fresh copy each call, the memo's array is never handed out): the children as mounted never
   * change, and a dev server lists the same directories over and over, each listing a walk of the pack's paths.
   */
  names(dir: string): string[] {
    const known = this.namesMemo.get(dir);
    if (known) return known.slice();
    const prefix = dir === '/' ? '/' : dir + '/';
    const out = new Set<string>();
    this.collect(this.pack.fileCount, this.total, prefix, out);
    this.collect(0, this.pack.fileCount, prefix, out);
    const names = [...out];
    if (this.namesMemo.size >= NAMES_MEMO_LIMIT) this.namesMemo = new Map();
    this.namesMemo.set(dir, names);
    return names.slice();
  }

  read(path: string): FileContent | undefined {
    const at = this.liveIndex(path);
    if (at < 0) return undefined;
    let contents = this.decoded.get(at);
    if (contents === undefined) {
      contents = this.pack.read(at);
      this.decoded.set(at, contents);
      this.pack.settle();
    }
    return contents;
  }

  size(path: string): number | undefined {
    const at = this.liveIndex(path);
    if (at < 0) return undefined;
    const sized = this.pack.size(at);
    if (sized !== undefined) return sized;
    const contents = this.read(path)!;
    return typeof contents === 'string' ? utf8Length(contents) : contents.byteLength;
  }

  version(path: string): number | undefined {
    const at = this.liveIndex(path);
    return at < 0 ? undefined : this.versionBase + at + 1;
  }

  mtime(path: string): number | undefined {
    return this.liveIndex(path) < 0 ? undefined : this.mountedAt;
  }

  files(): string[] {
    const names = this.pack.allPaths();
    const out: string[] = [];
    for (let i = 0; i < this.pack.fileCount; i++) if (!this.taken.has(i)) out.push(names[i]!);
    return out;
  }

  order(): string[] {
    const names = this.pack.allPaths();
    const out: string[] = [];
    for (let i = 0; i < this.pack.fileCount; i++) if (this.taken.get(i) !== REMOVED) out.push(names[i]!);
    return out;
  }

  explicitDirs(): string[] {
    const names = this.pack.allPaths();
    const out: string[] = [];
    for (let i = this.pack.fileCount; i < this.total; i++) if (!this.removedDirs.has(i)) out.push(names[i]!);
    return out;
  }

  replace(path: string): void {
    this.take(path, REPLACED);
  }

  remove(path: string): void {
    this.take(path, REMOVED);
  }

  removeExplicit(path: string): void {
    const at = this.search(this.pack.fileCount, this.total, path);
    if (at >= 0) this.removedDirs.add(at);
  }

  private get total(): number {
    return this.pack.fileCount + this.pack.dirCount;
  }

  /** The overlay takes file `path` over: its mounted copy is no longer needed (and a removed one is gone). */
  private take(path: string, how: number): void {
    const at = this.indexOf(path);
    if (at < 0) return;
    const was = this.taken.get(at);
    if (was === REMOVED || (was === REPLACED && how === REPLACED)) return;
    this.taken.set(at, how);
    if (was !== undefined) return; // already settled when it was replaced
    if (!this.decoded.delete(at)) this.pack.settle();
  }

  /** Index of the mounted file `path`, taken over or not; -1 when the mount has none. */
  private indexOf(path: string): number {
    const known = this.memo.get(path);
    if (known !== undefined) return known;
    const at = this.search(0, this.pack.fileCount, path);
    if (this.memo.size >= MEMO_LIMIT) this.memo = new Map();
    this.memo.set(path, at);
    return at;
  }

  /** Index of the mounted file `path` when the overlay has not taken it over, else -1. */
  private liveIndex(path: string): number {
    const at = this.indexOf(path);
    return at >= 0 && !this.taken.has(at) ? at : -1;
  }

  /** Exact lookup of `path` among entries `[from, to)` (sorted). */
  private search(from: number, to: number, path: string): number {
    const at = this.lowerBound(from, to, path);
    return at < to && this.pack.path(at) === path ? at : -1;
  }

  /** First entry in `[from, to)` that sorts at or after `probe`. */
  private lowerBound(from: number, to: number, probe: string): number {
    let lo = from;
    let hi = to;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.pack.path(mid) < probe) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** First entry in `[from, to)` after the run of entries that start with `prefix` (`from` is inside or before the run's end). */
  private endOfRun(from: number, to: number, prefix: string): number {
    let lo = from;
    let hi = to;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.pack.path(mid).startsWith(prefix)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private hasBelow(from: number, to: number, prefix: string): boolean {
    const at = this.lowerBound(from, to, prefix);
    return at < to && this.pack.path(at).startsWith(prefix);
  }

  /** Add to `out` the names of the entries in `[from, to)` directly below `prefix`, in order of first appearance, skipping over each sub-directory's run. */
  private collect(from: number, to: number, prefix: string, out: Set<string>): void {
    let i = this.lowerBound(from, to, prefix);
    while (i < to) {
      const path = this.pack.path(i);
      if (!path.startsWith(prefix)) return;
      const slash = path.indexOf('/', prefix.length);
      if (slash < 0) {
        out.add(path.slice(prefix.length));
        i++;
      } else {
        out.add(path.slice(prefix.length, slash));
        i = this.endOfRun(i, to, path.slice(0, slash + 1));
      }
    }
  }
}
