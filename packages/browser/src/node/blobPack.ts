/**
 * A pack's file contents held in a Blob, so the project is NOT copied once per process.
 *
 * Every process is a Worker, and the `start` message used to carry the whole pack
 * (the project, megabytes of it) as an ArrayBuffer that structured clone copies
 * for each Worker. A Blob is cloned by reference: the browser's blob store holds one
 * copy however many Workers (or relays, or other origins) receive it, and a Worker
 * reads any byte range of it synchronously with `FileReaderSync`. With the pack
 * reader's lazy reads (core vfs/packReader.ts) a process holds only the files it
 * opens. Only the pack's index (paths and offsets, small) is cloned normally.
 *
 * Host side: {@link hostPackHolder} (a Blob when the page can have Workers, else the
 * default ArrayBuffer). Worker side: {@link openPackContents}.
 */
import { bufferAppender, bufferHolder, packContentsOffset, type HeldPack, type PackAppender, type PackContents, type PackHolder, type PackPartsAppender, type PackPartsHolder } from '@seanhogg/builderforce-webcontainers-core';
import { BlobContentStore } from './contentStore.js';
import { storePackAppender, storePackHolder, storePartsAppender, storePartsHolder } from './storedPack.js';

/** The one method of `FileReaderSync` used (it is not in the DOM lib; it exists only in Workers). */
export interface SyncBlobReader {
  readAsArrayBuffer(blob: Blob): ArrayBuffer;
}

const MB = 1024 * 1024;

/** One window of the Blob is read at a time: big enough that neighbouring small files (a package's) share a read, small enough to stay cheap. */
export const WINDOW_BYTES = 2 * 1024 * 1024;

/** Windows kept after being read (least recently used go first): bounds what a process holds of the pack, whatever its size. */
export const MAX_CACHED_BYTES = 32 * 1024 * 1024;

/** {@link PackContents} over a Blob, read through `reader` in aligned windows kept in a small LRU. */
export class BlobPackContents implements PackContents {
  readonly byteLength: number;
  /** Window number → bytes, oldest first (Map order). */
  private readonly windows = new Map<number, Uint8Array>();
  private cached = 0;
  private blob: Blob | undefined;

  constructor(blob: Blob, private readonly reader: SyncBlobReader) {
    this.blob = blob;
    this.byteLength = blob.size;
  }

  read(offset: number, length: number): Uint8Array {
    if (!this.blob) throw new Error('These pack contents were released.');
    if (offset < 0 || offset + length > this.byteLength) throw new RangeError('Read outside the pack contents.');
    if (length === 0) return new Uint8Array(0);
    // A file larger than a window is read exactly, once, and not cached: it would only evict the small files.
    if (length > WINDOW_BYTES) return this.fetch(offset, offset + length);
    const first = Math.floor(offset / WINDOW_BYTES);
    const last = Math.floor((offset + length - 1) / WINDOW_BYTES);
    if (first === last) {
      const start = offset - first * WINDOW_BYTES;
      return this.window(first).subarray(start, start + length);
    }
    // Straddles two windows: join the two parts.
    const out = new Uint8Array(length);
    const head = this.window(first).subarray(offset - first * WINDOW_BYTES);
    out.set(head);
    out.set(this.window(last).subarray(0, length - head.length), head.length);
    return out;
  }

  release(): void {
    this.windows.clear();
    this.cached = 0;
    this.blob = undefined;
  }

  private fetch(start: number, end: number): Uint8Array {
    try {
      return new Uint8Array(this.reader.readAsArrayBuffer(this.blob!.slice(start, end)));
    } catch (cause) {
      // The browser's own error ("The requested file could not be read, typically due to permission problems") names no cause.
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`The project files could not be read: the browser could not store the project files (${(this.byteLength / MB).toFixed(1)} MB) in its file store, so this process cannot open them. Free browser storage or reduce the project size. (${reason})`, { cause });
    }
  }

  private window(index: number): Uint8Array {
    const hit = this.windows.get(index);
    if (hit) {
      this.windows.delete(index); // re-insert: most recently used last
      this.windows.set(index, hit);
      return hit;
    }
    const bytes = this.fetch(index * WINDOW_BYTES, Math.min((index + 1) * WINDOW_BYTES, this.byteLength));
    this.windows.set(index, bytes);
    this.cached += bytes.length;
    // Never evict the window just read (a straddling read holds the other one).
    for (const [old, held] of this.windows) {
      if (this.cached <= MAX_CACHED_BYTES || old === index) break;
      this.windows.delete(old);
      this.cached -= held.length;
    }
    return bytes;
  }
}

/** What the capability decisions look at (injectable for tests). */
export interface PackEnvironment {
  Blob?: unknown;
  Worker?: unknown;
  FileReaderSync?: unknown;
}

/**
 * Whether this page should keep packs in a Blob: it has Blob, and Workers to hand it to (Workers always
 * have `FileReaderSync`). Without Workers (Node, tests with in-process fakes) the ArrayBuffer is kept.
 */
export function canShareContents(env: PackEnvironment = globalThis as PackEnvironment): boolean {
  return typeof env.Blob === 'function' && typeof env.Worker === 'function';
}

/** The holder for a pack handed to Workers: contents in a Blob (the big buffer is dropped once the Blob exists), else the default. */
export function blobPackHolder(): PackHolder {
  return (pack): HeldPack => {
    const offset = packContentsOffset(pack);
    const contents = new Blob([new Uint8Array(pack, offset)]);
    return { index: pack.slice(0, offset), contents, byteLength: pack.byteLength };
  };
}

/**
 * Pairs with {@link blobPackHolder}: the new contents are the old Blob and the appended bytes. A Blob is composed by
 * reference, so no project-sized buffer is allocated and the browser keeps one copy of the old contents.
 * (The snapshot API is synchronous, so a Blob the browser failed to store is only seen at the first read:
 * {@link BlobPackContents} then says so.)
 */
export function blobPackAppender(): PackAppender {
  return (previous, index, appended): HeldPack => {
    if (!(previous.contents instanceof Blob)) throw new Error('The previous pack does not keep its contents in a Blob, so it cannot be extended.');
    const contents = new Blob([previous.contents, appended as BlobPart]);
    return { index, contents, byteLength: index.byteLength + contents.size };
  };
}

/** How a page's snapshot owners hold and extend their packs: one pair per page, so every owner shares one content store. */
export interface HostPacks {
  holder: PackHolder;
  appender: PackAppender;
  /** Preferred by snapshot owners when set: packs handed over file by file, never as one project-sized buffer. */
  partsHolder?: PackPartsHolder;
  partsAppender?: PackPartsAppender;
}

/**
 * THE decision for the host: where the page can share Blobs, packs composed from ONE content store
 * (storedPack.ts: each file's bytes stored once for every owner that packs them, REL-G017); else the ArrayBuffer pair.
 * Give the same pair to every snapshot owner of a page (the workspace's and each view's).
 */
export function hostPacks(env: PackEnvironment = globalThis as PackEnvironment): HostPacks {
  if (!canShareContents(env)) return { holder: bufferHolder, appender: bufferAppender };
  const store = new BlobContentStore();
  return { holder: storePackHolder(store), appender: storePackAppender(store), partsHolder: storePartsHolder(store), partsAppender: storePartsAppender(store) };
}

/** The appender of a {@link hostPacks} pair of its own (an owner that shares no store with another). */
export function hostPackAppender(env: PackEnvironment = globalThis as PackEnvironment): PackAppender {
  return hostPacks(env).appender;
}

/** The holder of a {@link hostPacks} pair of its own (an owner that shares no store with another). */
export function hostPackHolder(env: PackEnvironment = globalThis as PackEnvironment): PackHolder {
  return hostPacks(env).holder;
}

/** Worker side: the contents a snapshot's handle names. Throws when it is not a Blob or this scope cannot read one synchronously. */
export function openPackContents(handle: unknown, env: PackEnvironment = globalThis as PackEnvironment): PackContents {
  if (typeof env.Blob !== 'function' || !(handle instanceof (env.Blob as typeof Blob))) throw new Error('The snapshot carries its file contents in a form this process cannot read (expected a Blob).');
  if (typeof env.FileReaderSync !== 'function') throw new Error('This process cannot read the project files: it has no FileReaderSync (only a Worker does).');
  return new BlobPackContents(handle, new (env.FileReaderSync as new () => SyncBlobReader)());
}

/** A snapshot's bytes as one buffer (for a checkpoint that stores it whole): the index followed by the contents. */
export async function wholePack(snapshot: { pack: ArrayBuffer; contents?: unknown }): Promise<Uint8Array> {
  if (snapshot.contents === undefined) return new Uint8Array(snapshot.pack);
  if (!(snapshot.contents instanceof Blob)) throw new Error('The snapshot carries its file contents in a form that cannot be stored (expected a Blob).');
  return new Uint8Array(await new Blob([snapshot.pack, snapshot.contents]).arrayBuffer());
}

/** How many bytes a snapshot's message is (index plus contents), for error messages. */
export function snapshotBytes(snapshot: { pack?: ArrayBuffer; contents?: unknown } | undefined): number {
  if (!snapshot?.pack) return 0;
  const contents = snapshot.contents;
  return snapshot.pack.byteLength + (typeof Blob === 'function' && contents instanceof Blob ? contents.size : 0);
}
