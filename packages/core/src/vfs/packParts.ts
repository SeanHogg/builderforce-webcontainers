/**
 * A pack built file by file (layout in pack.ts): the index plus one lazily encoded part per file, for a holder that
 * keeps the contents somewhere else (the browser's content store) and so never needs them as one buffer.
 *
 * packFileSystem / buildAppend write every file into one buffer first, which for a view that sees a large
 * `node_modules` is a single allocation of the whole view (and more while it grows); a webview refuses that
 * ("Array buffer allocation failed"). Here only the index is allocated; each file is encoded when the holder asks,
 * so the peak is what the holder keeps at once. The table uses the same offsets and padding as a buffer pack.
 */
import type { VirtualFileSystem } from '../vfs.js';
import { versionsOf, type AppendPlan } from './packAppend.js';
import { heldContentsLength, type FilePart, type PackParts } from './packContents.js';
import { BYTES, checkContentsSize, MAX_PACK_CONTENTS, TEXT, UTF16 } from './packFormat.js';
import { contentOffset, layoutIndex, writeIndex, type IndexLayout } from './packWriter.js';
import { EncodedText, readForPack, utf8Length, wellFormed, writeCodeUnits, type StoredContent } from './textBytes.js';

const encoder = new TextEncoder();

/** One file's part. Bytes are handed over as they are (file contents are replaced, never mutated in place). */
export function filePart(content: StoredContent): FilePart {
  // A holder can mutate the returned bytes. Never expose the VFS's text backing store.
  if (content instanceof EncodedText) return {
    kind: TEXT,
    length: content.byteLength,
    bytes: () => content.bytes.slice(),
    copyTo: (target, offset) => Uint8Array.prototype.set.call(target, content.bytes, offset),
  };
  if (typeof content !== 'string') return { kind: BYTES, length: content.byteLength, bytes: () => content };
  if (wellFormed(content)) return { kind: TEXT, length: utf8Length(content), bytes: () => encoder.encode(content) };
  return {
    kind: UTF16,
    length: content.length * 2,
    bytes: () => {
      const units = new Uint16Array(content.length);
      writeCodeUnits(content, units);
      return new Uint8Array(units.buffer);
    },
  };
}

/** The index alone: header, path table, file table, paths. */
function indexOf(layout: IndexLayout, seq: number, table: Uint32Array): ArrayBuffer {
  const index = new ArrayBuffer(layout.contentsOffset);
  writeIndex(index, layout, seq, table);
  return index;
}

/** {@link packFileSystem} as parts: every file and explicit directory of `fs`, labelled with journal sequence `seq`. */
export function packParts(fs: VirtualFileSystem, seq: number, maxContents: number = MAX_PACK_CONTENTS): PackParts {
  return packListedParts(fs, fs.list(), seq, maxContents);
}

export function packListedParts(fs: VirtualFileSystem, paths: string[], seq: number, maxContents = MAX_PACK_CONTENTS): PackParts {
  const layout = layoutIndex(paths, fs.explicitDirectories());
  const files = paths.map((path) => filePart(fs[readForPack](path)));
  const table = new Uint32Array(paths.length * 3);
  let at = 0;
  files.forEach((file, i) => {
    at = contentOffset(at, file.kind);
    table.set([file.kind, at, file.length], i * 3);
    at += file.length;
  });
  checkContentsSize(at, maxContents);
  return { index: indexOf(layout, seq, table), files, paths };
}

/** {@link buildAppend} as parts: kept files keep their entry (and no part), changed ones follow the previous contents. */
export function appendParts(fs: VirtualFileSystem, seq: number, plan: AppendPlan, maxContents: number = MAX_PACK_CONTENTS): { parts: PackParts; versions: Map<string, number> } {
  const layout = layoutIndex(plan.paths, fs.explicitDirectories());
  const changed = new Map(plan.changed);
  const table = new Uint32Array(plan.paths.length * 3);
  const files: (FilePart | undefined)[] = [];
  const prior = heldContentsLength(plan.state.held);
  let at = 0;
  plan.paths.forEach((path, i) => {
    const kept = plan.kept.get(path);
    if (kept) {
      table.set([kept.kind, kept.offset, kept.length], i * 3);
      files.push(undefined);
      return;
    }
    const file = filePart(changed.get(path)!);
    at = contentOffset(at, file.kind);
    table.set([file.kind, prior + at, file.length], i * 3);
    at += file.length;
    files.push(file);
  });
  checkContentsSize(prior + at, maxContents);
  return { parts: { index: indexOf(layout, seq, table), files, paths: plan.paths }, versions: versionsOf(fs, plan.paths) };
}
