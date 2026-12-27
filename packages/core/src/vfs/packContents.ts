/**
 * Where a pack's file contents are read from, and how a pack is held between
 * snapshots (layout in pack.ts).
 *
 * A pack is an index (header, path table, file table: small) and the contents
 * (every file, back to back: the project's size). The index is always an
 * ArrayBuffer. The contents are read through {@link PackContents}: by default
 * from the pack's own buffer, but a host may keep them somewhere cheaper to hand
 * to many processes (the browser keeps them in a Blob, which structured clone
 * shares by reference) by supplying a {@link PackHolder}. This module names no
 * host type: the handle a holder returns is opaque here.
 */
import { HEADER_WORDS } from './packFormat.js';

/** A pack's contents, read synchronously by byte range (offsets are from the first file's first byte). */
export interface PackContents {
  readonly byteLength: number;
  /**
   * `length` bytes at `offset`. The result may alias the source's memory and is only valid until the next
   * call: copy it to keep it. A range outside the contents throws.
   */
  read(offset: number, length: number): Uint8Array;
  /** The reader no longer needs the contents (every file was consumed): drop any cache. Optional. */
  release?(): void;
}

/** A pack as a holder keeps it: the index to clone normally, and where the contents live. */
export interface HeldPack {
  /** The whole pack when `contents` is undefined; otherwise only the index (everything before the contents). */
  index: ArrayBuffer;
  /** An opaque handle the host can open as {@link PackContents} in the process that mounts the snapshot. */
  contents?: unknown;
  /** The whole pack's size in bytes (index plus contents): what the journal's limit is measured against. */
  byteLength: number;
}

/** Decides how a freshly built pack is held (and so what a snapshot carries). The holder owns `pack` from then on: nothing else keeps it. */
export type PackHolder = (pack: ArrayBuffer) => HeldPack;

/** Opens the handle a snapshot carries as readable contents (throws when this host cannot). */
export type PackContentsOpener = (handle: unknown) => PackContents;

/**
 * Extends a held pack without copying its contents: the new pack is `previous`'s contents followed by `appended`
 * (its offsets already account for that), with `index` as its index (the whole-pack header's contents offset is
 * `index.byteLength`). Returns the new held pack; `previous` stays valid for whoever still holds it.
 */
export type PackAppender = (previous: HeldPack, index: ArrayBuffer, appended: Uint8Array) => HeldPack;

/** One file of a pack, encoded only when asked, so building a pack allocates nothing project-sized. */
export interface FilePart {
  kind: number;
  /** Byte length of what {@link FilePart.bytes} returns. */
  length: number;
  bytes(): Uint8Array;
  /** Copy directly into a holder's batch without allocating a temporary file. */
  copyTo?(target: Uint8Array, offset: number): void;
}

/**
 * A pack as its index plus one part per file in table order, never one buffer (packParts.ts). `undefined` is a file
 * an appended pack keeps from the previous contents. Offsets include UTF-16 alignment padding in the new payload
 * and are relative to the start of the combined contents.
 */
export interface PackParts {
  index: ArrayBuffer;
  /** Already sorted file paths, when available, so the holder need not decode the index. */
  paths?: readonly string[];
  files: (FilePart | undefined)[];
}

/** Like {@link PackHolder}, for a pack given as parts: the holder copies each file where it keeps the contents. */
export type PackPartsHolder = (parts: PackParts) => HeldPack;

/** Like {@link PackAppender}, for appended files given as parts. `previous` stays valid for whoever still holds it. */
export type PackPartsAppender = (previous: HeldPack, parts: PackParts) => HeldPack;

/** The bytes of a held pack's contents (what an appended pack's offsets continue from). */
export function heldContentsLength(held: HeldPack): number {
  return held.byteLength - (held.contents === undefined ? packContentsOffset(held.index) : held.index.byteLength);
}

/** The default holder: the pack stays one ArrayBuffer, cloned whole. */
export const bufferHolder: PackHolder = (pack) => ({ index: pack, byteLength: pack.byteLength });

/** The default appender (pairs with {@link bufferHolder}): the new pack is one buffer holding the index, the old contents, then `appended`. */
export const bufferAppender: PackAppender = (previous, index, appended) => {
  const oldAt = packContentsOffset(previous.index);
  const out = new Uint8Array(index.byteLength + (previous.index.byteLength - oldAt) + appended.byteLength);
  out.set(new Uint8Array(index), 0);
  out.set(new Uint8Array(previous.index, oldAt), index.byteLength);
  out.set(appended, out.byteLength - appended.byteLength);
  return { index: out.buffer as ArrayBuffer, byteLength: out.byteLength };
};

/** The default opener: a snapshot with a contents handle needs a host that can read it. */
export const noContentsOpener: PackContentsOpener = () => {
  throw new Error('This snapshot carries its file contents as a host handle, and no opener for it was given.');
};

/** Contents read from `buffer` starting at byte `base` (a whole pack, or any buffer holding only contents at 0). */
export function bufferContents(buffer: ArrayBuffer, base = 0): PackContents {
  let held: ArrayBuffer | undefined = buffer;
  return {
    byteLength: buffer.byteLength - base,
    read(offset, length) {
      if (!held) throw new Error('These pack contents were released.');
      return new Uint8Array(held, base + offset, length);
    },
    release() {
      held = undefined;
    },
  };
}

/**
 * The file table of a pack's index, as a live view: kind, offset (from the contents), byte length per file, in path
 * order. A holder that lays the contents out elsewhere (the browser's shared content store) rewrites the offsets here.
 */
export function packFileTable(pack: ArrayBuffer): Uint32Array {
  const head = new Uint32Array(pack, 0, HEADER_WORDS);
  const files = head[4]!;
  return new Uint32Array(pack, (HEADER_WORDS + files + head[5]!) * 4, files * 3);
}

/** Where the contents start in a whole pack (the header's last word): what a holder cuts the index at. */
export function packContentsOffset(pack: ArrayBuffer): number {
  return new Uint32Array(pack, 0, HEADER_WORDS)[HEADER_WORDS - 1]!;
}
