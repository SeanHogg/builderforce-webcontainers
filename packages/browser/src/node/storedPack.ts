/**
 * Packs whose contents are composed from the page's shared content store (contentStore.ts), so the browser's blob
 * store holds each directory's bytes once however many snapshot owners (the workspace, each fsScope view) pack
 * them, and each pack's Blob still reaches only the files of its own index.
 *
 * The pack format is unchanged (pack.ts): the holder re-lays the contents out as the store's group Blobs back to
 * back (one group per run of files in one directory) and rewrites the offsets in the index's file table; the
 * appender keeps the previous Blob as the prefix and adds only the changed files, also through the store. The
 * process side reads the Blob as before (blobPack.ts).
 */
import { dirname, heldContentsLength, packContentsOffset, packFileTable, packPaths, type FilePart, type HeldPack, type PackAppender, type PackHolder, type PackPartsAppender, type PackPartsHolder } from '@seanhogg/builderforce-webcontainers-core';
import type { BlobContentStore } from './contentStore.js';

/**
 * Place the files of `index` whose bytes `bytesOf` gives (entry `i`; undefined leaves it as it is) in `store`, one
 * group per run of files in one directory, and rewrite their offsets so they follow `base` back to back. Returns the
 * group Blobs that hold them, in order, and their total length.
 */
function placeFiles(store: BlobContentStore, index: ArrayBuffer, base: number, bytesOf: (i: number) => Uint8Array | undefined): { parts: Blob[]; length: number } {
  const table = packFileTable(index);
  const paths = packPaths(index);
  const parts: Blob[] = [];
  let at = base;
  let run: Uint8Array[] = [];
  let runDir: string | undefined;
  const flush = () => {
    if (run.length) parts.push(store.group(run));
    run = [];
  };
  for (let i = 0; i * 3 < table.length; i++) {
    const bytes = bytesOf(i);
    if (!bytes) continue;
    const dir = dirname(paths[i]!);
    if (dir !== runDir) {
      flush();
      runDir = dir;
    }
    // Blob parts require fixed, unshared buffers. Snapshot other views before hashing and storing them.
    const buffer = bytes.buffer;
    run.push(buffer instanceof ArrayBuffer && !('resizable' in buffer && buffer.resizable) ? bytes : new Uint8Array(bytes));
    table[i * 3 + 1] = at;
    at += bytes.length;
  }
  flush();
  return { parts, length: at - base };
}

/** The part of table entry `i` whose bytes sit in `source` at `base` + its offset (a buffer pack's, or an append's). */
function viewPart(table: Uint32Array, i: number, source: ArrayBuffer, base: number): FilePart {
  const offset = base + table[i * 3 + 1]!;
  const length = table[i * 3 + 2]!;
  return { kind: table[i * 3]!, length, bytes: () => new Uint8Array(source, offset, length) };
}

/**
 * A holder whose packs' contents are composed from `store` (see the header), given file by file: the store copies
 * one directory's files at a time, so no buffer of the whole pack is ever allocated (REL: "Array buffer allocation
 * failed" for a view that sees a large node_modules).
 */
export function storePartsHolder(store: BlobContentStore): PackPartsHolder {
  return ({ index, files }): HeldPack => {
    store.maybeRoll();
    const { parts, length } = placeFiles(store, index, 0, (i) => files[i]!.bytes());
    store.composed(length);
    return { index, contents: new Blob(parts), byteLength: index.byteLength + length };
  };
}

/** Pairs with {@link storePartsHolder}: the previous Blob by reference, then only the changed files (those with a part), through `store`. */
export function storePartsAppender(store: BlobContentStore): PackPartsAppender {
  return (previous, { index, files }): HeldPack => {
    if (!(previous.contents instanceof Blob)) throw new Error('The previous pack does not keep its contents in a Blob, so it cannot be extended.');
    store.maybeRoll();
    const prior = heldContentsLength(previous);
    const { parts, length } = placeFiles(store, index, prior, (i) => files[i]?.bytes());
    store.composed(prior + length);
    const contents = new Blob([previous.contents, ...parts]);
    return { index, contents, byteLength: index.byteLength + contents.size };
  };
}

/** {@link storePartsHolder} for a pack built as one buffer (its index is cut off, its files read in place). */
export function storePackHolder(store: BlobContentStore): PackHolder {
  const hold = storePartsHolder(store);
  return (pack): HeldPack => {
    const offset = packContentsOffset(pack);
    const index = pack.slice(0, offset);
    const table = packFileTable(index);
    return hold({ index, files: Array.from({ length: table.length / 3 }, (_, i) => viewPart(table, i, pack, offset)) });
  };
}

/** {@link storePartsAppender} for an append built as one buffer: a file at or past the old contents' end is one buildAppend added (an empty one too). */
export function storePackAppender(store: BlobContentStore): PackAppender {
  const append = storePartsAppender(store);
  return (previous, index, appended): HeldPack => {
    const prior = heldContentsLength(previous);
    const table = packFileTable(index);
    const source = appended.buffer as ArrayBuffer;
    const files = Array.from({ length: table.length / 3 }, (_, i) => (table[i * 3 + 1]! >= prior ? viewPart(table, i, source, appended.byteOffset - prior) : undefined));
    return append(previous, { index, files });
  };
}
