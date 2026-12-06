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
import { dirname, heldContentsLength, packContentsOffset, packFileTable, packPaths, type HeldPack, type PackAppender, type PackHolder } from '@seanhogg/builderforce-webcontainers-core';
import type { BlobContentStore } from './contentStore.js';

/**
 * Place the files of `table` whose bytes `bytesOf` gives (entry `i`; undefined leaves it as it is) in `store`, one
 * group per run of files in one directory, and rewrite their offsets so they follow `base` back to back. Returns the
 * group Blobs that hold them, in order, and their total length.
 */
function placeFiles(store: BlobContentStore, index: ArrayBuffer, table: Uint32Array, base: number, bytesOf: (i: number) => Uint8Array | undefined): { parts: Blob[]; length: number } {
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
    run.push(bytes);
    table[i * 3 + 1] = at;
    at += bytes.length;
  }
  flush();
  return { parts, length: at - base };
}

/** A holder whose packs' contents are composed from `store` (see the header). */
export function storePackHolder(store: BlobContentStore): PackHolder {
  return (pack): HeldPack => {
    store.maybeRoll();
    const offset = packContentsOffset(pack);
    const index = pack.slice(0, offset);
    const table = packFileTable(index);
    const { parts, length } = placeFiles(store, index, table, 0, (i) => new Uint8Array(pack, offset + table[i * 3 + 1]!, table[i * 3 + 2]!));
    store.composed(length);
    return { index, contents: new Blob(parts), byteLength: index.byteLength + length };
  };
}

/** Pairs with {@link storePackHolder}: the previous Blob by reference, then only the files added after it, through `store`. */
export function storePackAppender(store: BlobContentStore): PackAppender {
  return (previous, index, appended): HeldPack => {
    if (!(previous.contents instanceof Blob)) throw new Error('The previous pack does not keep its contents in a Blob, so it cannot be extended.');
    store.maybeRoll();
    const prior = heldContentsLength(previous);
    const table = packFileTable(index);
    // A file at or past the old contents' end is one buildAppend added: its bytes are in `appended` (an empty one is re-placed at the new end too).
    const { parts, length } = placeFiles(store, index, table, prior, (i) => {
      const offset = table[i * 3 + 1]!;
      return offset >= prior ? appended.subarray(offset - prior, offset - prior + table[i * 3 + 2]!) : undefined;
    });
    store.composed(prior + length);
    const contents = new Blob([previous.contents, ...parts]);
    return { index, contents, byteLength: index.byteLength + contents.size };
  };
}
