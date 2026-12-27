import { normalizePath, join, dirname } from './paths.js';
import { MountedBase, type MountStats } from './vfs/mountedBase.js';
import type { PackReader } from './vfs/packReader.js';
import { EncodedText, TextBytes, DEFAULT_DECODED_CACHE_BYTES, concatBytes, readForPack, utf8Length, type StoredContent } from './vfs/textBytes.js';
import { GrowingBytes } from './vfs/growingBytes.js';

export type FileContent = string | Uint8Array;

/**
 * Throws ENOTDIR when a file sits on `key`'s ancestor path (what `ensureDir` would hit), without
 * changing anything. A module function, not a method: it is not part of the file system's surface.
 */
function assertNoFileAncestor(base: MountedBase, key: string): void {
  for (let dir = dirname(key); dir !== '/'; dir = dirname(dir)) {
    if (base.hasFile(dir)) throw new Error(`ENOTDIR: not a directory, '${dir}'`);
  }
}

const utf8 = new TextEncoder();

/** `before` followed by `added`: text stays text when both are; otherwise the bytes (text as UTF-8). */
export function joinContents(before: FileContent, added: FileContent): FileContent {
  if (typeof before === 'string' && typeof added === 'string') return before + added;
  return concatBytes(typeof before === 'string' ? utf8.encode(before) : before, typeof added === 'string' ? utf8.encode(added) : added);
}

/** A flat `{ 'src/main.tsx': '...' }` map: path → contents. */
export type FlatFiles = Record<string, FileContent>;

/**
 * Files to write: a name maps to contents (a file) or to another tree (a
 * directory). Names may hold slashes, so a {@link FlatFiles} map is a tree too,
 * and the two styles mix freely: `{ src: { 'main.tsx': '…' }, 'public/a.svg': '…' }`.
 */
export interface FileTree {
  [name: string]: FileContent | FileTree;
}

export interface DirectoryEntry {
  name: string;
  kind: 'file' | 'directory';
}

export interface FsChange {
  /** `mkdir` is an explicitly created (possibly empty) directory. */
  type: 'write' | 'remove' | 'mkdir';
  path: string;
  /** For a write: the file did not exist before. A new file can change how imports resolve. */
  created?: boolean;
  /**
   * For a write made by `appendFile` to a file that existed: what was appended (the file is now its old contents
   * followed by this). A mirror replays it as an append, so a growing log costs its new bytes, not the whole file.
   */
  appended?: FileContent;
  /**
   * For a mkdir: the directory already existed because it held files, and is now
   * explicit (it outlives its last file). Only watchers that ask for `promotions`
   * see these; to everyone else `mkdir` of an existing directory is silent.
   */
  promoted?: boolean;
}

/** Options for {@link VirtualFileSystem.watch}. */
export interface WatchOptions {
  /** Only changes at or below this path. */
  under?: string;
  /** Also report an existing directory made explicit by `mkdir` (`promoted: true`). For mirrors that must replay every state change. */
  promotions?: boolean;
}

/** A file's contents, or a function returning them on first read (a snapshot not yet copied out). */
export type SeedContent = FileContent | (() => FileContent);

export type { MountStats } from './vfs/mountedBase.js';

/** Options for {@link VirtualFileSystem}. */
export interface VirtualFileSystemOptions {
  /** Store written text as UTF-8 bytes, off the JS heap (vfs/textBytes.ts); reads still return the string. */
  textAsBytes?: boolean;
  /** With `textAsBytes`: the heap the decoded-string cache may hold (UTF-16 bytes). Default 64 MB. */
  decodedCacheBytes?: number;
}

/** What a file system's map holds, for tests and diagnostics. */
export interface HeldContent {
  /** Characters held as strings. */
  stringChars: number;
  /** Bytes held as text stored as UTF-8 (off the JS heap). */
  encodedBytes: number;
  /** Bytes of binary files (off the JS heap). */
  binaryBytes: number;
  /** Heap the decoded-string cache holds (UTF-16 bytes). */
  cachedBytes: number;
}

const decoder = new TextDecoder();

/**
 * An in-memory file system. Files are the store; a directory exists while it
 * contains something, or because it was created explicitly with `mkdir` (shells
 * and Node programs create empty directories, a preview never needs to).
 *
 * A directory index (dir → child names) is maintained alongside the files, so
 * `isDirectory`/`readdir` stay O(1)/O(children) even with a populated
 * `node_modules` of tens of thousands of files — module resolution probes those
 * constantly.
 *
 * Every write bumps a per-file version, so a transform cache can key on
 * (path, version) instead of hashing contents.
 *
 * Files loaded with `seed` may hold their contents behind a function, called on
 * the first read and replaced by its result (copy-on-read): a process starts
 * from a snapshot without copying the files it never opens. A pack loaded with
 * `mountPack` into an empty file system is not loaded at all: it stays a base
 * layer these maps sit on, answered through `MountedBase` (vfs/mountedBase.ts).
 *
 * With `textAsBytes`, every stored string goes through ONE conversion point (`store`): written, seeded or copied
 * out of a snapshot, text is kept as UTF-8 bytes and read back as the string (vfs/textBytes.ts).
 */
export class VirtualFileSystem {
  private readonly files = new Map<string, SeedContent | EncodedText | GrowingBytes>();
  private readonly versions = new Map<string, number>();
  private readonly mtimes = new Map<string, number>();
  /** dir → names of its direct children (files and directories). */
  private readonly children = new Map<string, Set<string>>([['/', new Set()]]);
  /** Directories created with `mkdir`: they outlive their last file. */
  private readonly explicit = new Set<string>();
  /** The pack mounted below the maps above, if any. */
  private readonly base = new MountedBase(this.files, this.children, this.explicit);
  /** Listener → whether it wants directory promotions too. */
  private readonly listeners = new Map<(change: FsChange) => void, boolean>();
  /** Changes waiting to be reported (with "promotion only"): a change made by a listener waits for the one being reported, so every listener sees one order. */
  private readonly queued: Array<[FsChange, boolean]> = [];
  private dispatching = false;
  private clock = 0;
  /** Set with `textAsBytes`: text is stored as bytes. */
  private readonly text: TextBytes | undefined;

  constructor(options: VirtualFileSystemOptions = {}) {
    this.text = options.textAsBytes ? new TextBytes(options.decodedCacheBytes ?? DEFAULT_DECODED_CACHE_BYTES) : undefined;
  }

  /** A stored file's contents, copying a seeded file out of its snapshot on first read. (A property, not a method: subclasses map methods only.) */
  private readonly content = (key: string): FileContent | undefined => {
    const stored = this.files.get(key);
    if (stored === undefined) return this.base.read(key);
    if (stored instanceof GrowingBytes) {
      // A read ends the growth: the caller gets an exact array no later append writes into (the next append starts afresh).
      const bytes = stored.release();
      this.files.set(key, bytes);
      return bytes;
    }
    if (stored instanceof EncodedText) return this.text!.read(key, stored);
    if (typeof stored !== 'function') return stored;
    const contents = stored();
    this.store(key, contents);
    return contents;
  };

  /** The one place contents enter the map: with `textAsBytes`, a string is stored as its bytes. (A property: subclasses map methods only.) */
  private readonly store = (key: string, contents: SeedContent): void => {
    this.text?.forget(key);
    this.files.set(key, this.text && typeof contents !== 'function' ? this.text.encode(contents) : contents);
  };

  writeFile(path: string, contents: FileContent): void {
    const key = normalizePath(path);
    if (key === '/' || this.base.hasDir(key)) throw new Error(`EISDIR: illegal operation on a directory, open '${key}'`);
    const created = !this.base.hasFile(key);
    if (!this.files.has(key)) this.link(key);
    this.base.retire(key, 'replace');
    this.store(key, contents);
    this.versions.set(key, ++this.clock);
    this.mtimes.set(key, Date.now());
    this.emit({ type: 'write', path: key, created });
  }

  /**
   * Add `contents` to the end of a file (creating it when absent, as `writeFile`). Watchers see a write whose
   * `appended` is what was added, so mirrors and journals carry the new bytes only: appending a log line by
   * line used to resend the whole log per line, which is quadratic in the log's size.
   */
  appendFile(path: string, contents: FileContent): void {
    const key = normalizePath(path);
    if (!this.base.hasFile(key)) {
      this.writeFile(key, contents);
      return;
    }
    // Read before `retire`: a mounted file stops answering once the overlay takes it over.
    const stored = this.files.get(key);
    const next = this.#appended(key, stored, contents);
    if (!this.files.has(key)) this.link(key);
    this.base.retire(key, 'replace');
    if (next instanceof GrowingBytes) {
      this.text?.forget(key);
      this.files.set(key, next);
    } else if (next instanceof EncodedText) this.files.set(key, next);
    else this.store(key, next);
    this.versions.set(key, ++this.clock);
    this.mtimes.set(key, Date.now());
    // Journals and mirrors keep the event's bytes: a copy (not `slice`, a view for a Buffer), so a caller that reuses its chunk cannot rewrite the replay.
    let appended = contents;
    if (typeof contents !== 'string') {
      appended = new Uint8Array(contents.byteLength);
      appended.set(contents, 0);
    }
    this.emit({ type: 'write', path: key, created: false, appended });
  }

  /**
   * What the file at `key` (held as `stored`) becomes with `added` on its end. Bytes added to anything but text-only
   * appends grow a buffer (vfs/growingBytes.ts) instead of copying the file; text onto text is as it always was.
   */
  #appended(key: string, stored: SeedContent | EncodedText | GrowingBytes | undefined, added: FileContent): SeedContent | EncodedText | GrowingBytes {
    if (stored instanceof GrowingBytes) {
      stored.append(typeof added === 'string' ? utf8.encode(added) : added);
      return stored;
    }
    if (typeof added === 'string') return stored instanceof EncodedText ? this.text!.append(key, stored, added) : joinContents(this.content(key)!, added);
    if (stored instanceof EncodedText) {
      this.text!.forget(key);
      return new GrowingBytes(stored.bytes, added);
    }
    const before = this.content(key)!;
    return new GrowingBytes(typeof before === 'string' ? utf8.encode(before) : before, added);
  }

  readFile(path: string): FileContent | undefined {
    return this.content(normalizePath(path));
  }

  /** Called with paths from list(). Keep readFile semantics for lazy files and views. */
  [readForPack](path: string): StoredContent {
    if (this.text) {
      const stored = this.files.get(path);
      if (stored instanceof EncodedText) {
        // The VFS decoder consumes a leading UTF-8 BOM. Pack readers preserve it.
        const b = stored.bytes;
        if (!(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf)) return stored;
      }
    }
    return this.readFile(path)!;
  }

  readText(path: string): string | undefined {
    const contents = this.readFile(path);
    if (contents === undefined) return undefined;
    return typeof contents === 'string' ? contents : decoder.decode(contents);
  }

  isFile(path: string): boolean {
    return this.base.hasFile(normalizePath(path));
  }

  isDirectory(path: string): boolean {
    return this.base.hasDir(normalizePath(path));
  }

  exists(path: string): boolean {
    return this.isFile(path) || this.isDirectory(path);
  }

  /** Create a directory (and its parents). A no-op when it already exists. */
  mkdir(path: string): void {
    const key = normalizePath(path);
    if (this.base.hasFile(key)) throw new Error(`EEXIST: file already exists, mkdir '${key}'`);
    if (key === '/') return;
    const existed = this.base.hasDir(key);
    const promoted = existed && !this.base.isExplicit(key);
    this.ensureDir(key);
    this.base.markExplicit(key);
    if (existed) {
      if (promoted) this.emit({ type: 'mkdir', path: key, promoted: true }, true);
      return;
    }
    this.emit({ type: 'mkdir', path: key });
  }

  /**
   * Load a snapshot without change events: explicit directories, then files. A
   * function is a file's contents, called on its first read (copy-on-read).
   * An existing file at a path is replaced. Built for tens of thousands of files.
   */
  seed(files: Iterable<readonly [string, SeedContent]>, dirs: Iterable<string> = []): void {
    for (const dir of dirs) {
      const key = normalizePath(dir);
      if (key === '/') continue;
      if (this.base.hasFile(key)) throw new Error(`EEXIST: file already exists, mkdir '${key}'`);
      this.ensureDir(key);
      this.base.markExplicit(key);
    }
    const now = Date.now();
    for (const [path, contents] of files) {
      const key = normalizePath(path);
      if (key === '/' || this.base.hasDir(key)) throw new Error(`EISDIR: illegal operation on a directory, open '${key}'`);
      if (!this.files.has(key)) this.link(key);
      this.base.retire(key, 'replace');
      this.store(key, contents);
      this.versions.set(key, ++this.clock);
      this.mtimes.set(key, now);
    }
  }

  /**
   * Load a pack as this file system's base without reading it: O(1) beyond its
   * header while the file system is empty; otherwise it is seeded the eager way.
   */
  mountPack(pack: PackReader): void {
    const mounted = this.base.mount(pack, this.clock);
    if (mounted !== undefined) this.clock += mounted;
    else {
      const { files, dirs } = pack.unpack();
      this.seed(files, dirs);
    }
  }

  /** What is still held from mounted packs. */
  mountStats(): MountStats {
    return this.base.stats();
  }

  /** What the file system's own map holds, by kind (unread seeded copies count as nothing yet). */
  heldContent(): HeldContent {
    const held: HeldContent = { stringChars: 0, encodedBytes: 0, binaryBytes: 0, cachedBytes: this.text?.cachedBytes() ?? 0 };
    for (const stored of this.files.values()) {
      if (typeof stored === 'string') held.stringChars += stored.length;
      else if (stored instanceof GrowingBytes) held.binaryBytes += stored.capacity;
      else if (stored instanceof EncodedText) held.encodedBytes += stored.bytes.byteLength;
      else if (stored instanceof Uint8Array) held.binaryBytes += stored.byteLength;
    }
    return held;
  }

  /** Direct children of a directory (files and sub-directories), sorted. */
  readdir(path: string): string[] {
    const key = normalizePath(path);
    return [...(this.children.get(key) ?? this.base.names(key))].sort();
  }

  /** Direct children with their kind, sorted by name — `readdir` for callers that render a tree. */
  entries(path: string): DirectoryEntry[] {
    const dir = normalizePath(path);
    return this.readdir(dir).map((name) => ({ name, kind: this.base.hasDir(join(dir, name)) ? 'directory' : 'file' }));
  }

  /**
   * Move a file or a directory (with everything under it). Throws when `from` is
   * missing or `to` already exists. Watchers see the old paths removed and the
   * new ones written, which is what every consumer (dev server, process sync) needs.
   */
  rename(from: string, to: string): void {
    const source = normalizePath(from);
    const target = normalizePath(to);
    if (source === target) return;
    if (!this.exists(source)) throw new Error(`ENOENT: no such file or directory, rename '${source}' -> '${target}'`);
    if (this.exists(target)) throw new Error(`EEXIST: file already exists, rename '${source}' -> '${target}'`);
    if (target.startsWith(source + '/')) throw new Error(`EINVAL: cannot move '${source}' into itself`);
    assertNoFileAncestor(this.base, target); // before anything is removed: a failed move leaves the source intact
    if (this.base.hasFile(source)) {
      const contents = this.content(source)!;
      this.removeFile(source);
      this.writeFile(target, contents);
      return;
    }
    const prefix = source + '/';
    const moved = this.base.orderedFiles().filter((path) => path.startsWith(prefix)).map((path) => [path, this.content(path)!] as const);
    const dirs = this.base.orderedExplicit().filter((dir) => dir === source || dir.startsWith(prefix));
    this.rm(source);
    this.mkdir(target);
    for (const dir of dirs) this.mkdir(target + dir.slice(source.length));
    for (const [path, contents] of moved) this.writeFile(target + path.slice(source.length), contents);
  }

  /** Every file path, sorted. */
  list(): string[] {
    return [...this.base.mountedFiles(), ...this.files.keys()].sort();
  }

  /** Directories created explicitly with `mkdir` — what `list()` cannot reproduce. */
  explicitDirectories(): string[] {
    return this.base.orderedExplicit().sort();
  }

  /** Remove a file, or a directory and everything under it. */
  rm(path: string): void {
    const key = normalizePath(path);
    if (this.base.hasFile(key)) {
      this.removeFile(key);
      return;
    }
    const names = this.base.entriesOf(key);
    if (!names) return;
    for (const name of [...names]) this.rm(key === '/' ? '/' + name : `${key}/${name}`);
    if (key === '/') return;
    const wasExplicit = this.base.isExplicit(key);
    if (wasExplicit) this.base.dropExplicit(key);
    if (this.children.has(key)) this.unlinkDir(key);
    if (wasExplicit) this.emit({ type: 'remove', path: key });
  }

  /**
   * The file's size in bytes as `fs.stat` reports it (UTF-8 for text), or undefined when absent. Answered from what
   * the store already holds (stored bytes, the pack's file table) without decoding or encoding the contents.
   */
  size(path: string): number | undefined {
    const key = normalizePath(path);
    const stored = this.files.get(key);
    if (stored === undefined) return this.base.size(key);
    if (stored instanceof GrowingBytes) return stored.byteLength;
    if (stored instanceof EncodedText) return stored.bytes.byteLength;
    const contents = typeof stored === 'function' ? this.content(key)! : stored;
    return typeof contents === 'string' ? utf8Length(contents) : contents.byteLength;
  }

  /** The file's version (bumped on every write), or undefined when absent. */
  version(path: string): number | undefined {
    const key = normalizePath(path);
    return this.versions.get(key) ?? this.base.version(key);
  }

  /** When the file was last written (epoch ms), or undefined when absent. */
  mtime(path: string): number | undefined {
    const key = normalizePath(path);
    return this.mtimes.get(key) ?? this.base.mtime(key);
  }

  /** Write many files at once, under `at` (default `/`). A nested object is a directory, created even when empty. */
  writeTree(files: FileTree, at = '/'): void {
    for (const [name, entry] of Object.entries(files)) {
      const path = join(at, name);
      if (typeof entry === 'string' || entry instanceof Uint8Array) this.writeFile(path, entry);
      else {
        this.mkdir(path);
        this.writeTree(entry, path);
      }
    }
  }

  /** Flat snapshot keyed without the leading slash (`src/main.tsx`). */
  toFlat(): FlatFiles {
    const out: FlatFiles = {};
    for (const path of this.base.orderedFiles()) out[path.slice(1)] = this.content(path)!;
    return out;
  }

  /** Every change, or with `under` only changes at or below that path. */
  watch(listener: (change: FsChange) => void, options: WatchOptions = {}): () => void {
    const root = options.under === undefined ? undefined : normalizePath(options.under);
    const filtered = root === undefined || root === '/'
      ? listener
      : (change: FsChange) => (change.path === root || change.path.startsWith(root + '/')) && listener(change);
    this.listeners.set(filtered, !!options.promotions);
    return () => this.listeners.delete(filtered);
  }

  private removeFile(key: string): void {
    this.base.retire(key, 'remove');
    this.text?.forget(key);
    this.files.delete(key);
    this.versions.delete(key);
    this.mtimes.delete(key);
    this.unlink(key);
    this.emit({ type: 'remove', path: key });
  }

  /** Register `key` under its parent, creating implicit ancestors as needed. */
  private link(key: string): void {
    const parent = dirname(key);
    this.ensureDir(parent);
    this.children.get(parent)!.add(key.slice(key.lastIndexOf('/') + 1));
  }

  private ensureDir(dir: string): void {
    if (this.base.entriesOf(dir)) return;
    if (this.base.hasFile(dir)) throw new Error(`ENOTDIR: not a directory, '${dir}'`);
    this.link(dir); // throws on a file ancestor before anything is recorded
    this.children.set(dir, new Set());
  }

  /** Detach `key` from its parent, pruning implicit ancestors left empty. */
  private unlink(key: string): void {
    const parent = dirname(key);
    const siblings = this.base.entriesOf(parent);
    if (!siblings) return;
    siblings.delete(key.slice(key.lastIndexOf('/') + 1));
    if (siblings.size === 0 && parent !== '/' && !this.base.isExplicit(parent)) this.unlinkDir(parent);
  }

  private unlinkDir(dir: string): void {
    this.children.delete(dir);
    this.base.gone(dir);
    this.unlink(dir);
  }

  /** Report a change (`promotionOnly`: to listeners that asked for promotions). A change made inside a listener is reported after the current one, to everyone. */
  private emit(change: FsChange, promotionOnly = false): void {
    this.queued.push([change, promotionOnly]);
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      for (let next = this.queued.shift(); next; next = this.queued.shift()) {
        const [queued, onlyPromotions] = next;
        for (const [listener, promotions] of this.listeners) if (promotions || !onlyPromotions) listener(queued);
      }
    } finally {
      this.dispatching = false;
      this.queued.length = 0;
    }
  }
}
