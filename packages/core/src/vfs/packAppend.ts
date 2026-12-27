/**
 * Extend a held pack instead of copying the project again (layout in pack.ts).
 *
 * A new pack is the previous contents untouched plus only what changed: an
 * unchanged file keeps its old (offset, length) in the new index, a added or
 * rewritten file's bytes go after the old contents, a removed file drops out of
 * the index. What the previous contents hold for replaced or removed files is
 * dead: counted, so the caller can compact (build a whole pack) once it is too much.
 *
 * What changed is decided from the file system's own per-file versions (bumped on
 * every write), compared with the versions recorded when the previous pack was
 * built. That needs no journal, so it is the same whether the journal still holds
 * the ops or overflowed and dropped them.
 */
import type { VirtualFileSystem } from '../vfs.js';
import { readForPack, type StoredContent } from './textBytes.js';
import { heldContentsLength, type HeldPack } from './packContents.js';
import { checkContentsSize } from './packFormat.js';
import { PackReader } from './packReader.js';
import { Writer, encodeContent, layoutIndex, writeIndex } from './packWriter.js';

/** A pack as the snapshot owner tracks it: how it is held, the version of every file it was built from, and its dead bytes. */
export interface HeldState {
  held: HeldPack;
  versions: Map<string, number>;
  /** Bytes in the contents that no file in the index uses any more. */
  dead: number;
}

/** What an append needs, decided before any bytes are encoded. */
export interface AppendPlan {
  state: HeldState;
  paths: string[];
  /** Files to encode: added, or written since the previous pack. */
  changed: Array<[string, StoredContent]>;
  /** Where each unchanged file already sits. */
  kept: Map<string, { kind: number; offset: number; length: number }>;
  /** The previous contents' length, plus the dead bytes the append adds (`dead`), plus a lower bound of the new bytes. */
  dead: number;
  contentsLowerBound: number;
}

export interface AppendedPack {
  index: ArrayBuffer;
  appended: Uint8Array;
  versions: Map<string, number>;
}

/** Every file's current version: recorded with each pack, the baseline the next append compares against. */
export function versionsOf(fs: VirtualFileSystem, paths: string[] = fs.list()): Map<string, number> {
  const versions = new Map<string, number>();
  for (const path of paths) versions.set(path, fs.version(path) ?? 0);
  return versions;
}

const refused = () => {
  throw new Error('The previous pack has no contents to read here.');
};

/** Work out which files changed since `state`'s pack and how many dead bytes appending would leave. */
export function planAppend(fs: VirtualFileSystem, state: HeldState): AppendPlan {
  const reader = new PackReader(state.held.index, { byteLength: 0, read: refused });
  const previous = reader.allPaths().slice(0, reader.fileCount);
  const entries = new Map<string, { kind: number; offset: number; length: number }>();
  previous.forEach((path, i) => entries.set(path, reader.entry(i)));

  const paths = fs.list();
  const kept = new Map<string, { kind: number; offset: number; length: number }>();
  const changed: Array<[string, StoredContent]> = [];
  let lowerBound = heldContentsLength(state.held);
  for (const path of paths) {
    const entry = entries.get(path);
    if (entry && state.versions.get(path) === fs.version(path)) {
      kept.set(path, entry);
      continue;
    }
    const content = fs[readForPack](path);
    changed.push([path, content]);
    lowerBound += typeof content === 'string' ? content.length : content.byteLength;
  }
  let dead = state.dead;
  for (const [path, entry] of entries) if (!kept.has(path)) dead += entry.length;
  return { state, paths, changed, kept, dead, contentsLowerBound: lowerBound };
}

/** Encode the plan: the new index, and the bytes to put after the previous contents. */
export function buildAppend(fs: VirtualFileSystem, seq: number, plan: AppendPlan): AppendedPack {
  const layout = layoutIndex(plan.paths, fs.explicitDirectories());
  const priorLength = heldContentsLength(plan.state.held);
  let estimate = 0;
  for (const [, content] of plan.changed) estimate += typeof content === 'string' ? content.length : content.byteLength;
  const writer = new Writer(layout.contentsOffset, layout.contentsOffset + estimate);

  const placed = new Map<string, { kind: number; offset: number; length: number }>();
  for (const [path, content] of plan.changed) {
    const at = encodeContent(writer, content);
    placed.set(path, { kind: at.kind, offset: priorLength + at.offset - layout.contentsOffset, length: at.length });
  }
  const table = new Uint32Array(plan.paths.length * 3);
  plan.paths.forEach((path, i) => {
    const entry = plan.kept.get(path) ?? placed.get(path)!;
    table.set([entry.kind, entry.offset, entry.length], i * 3);
  });

  checkContentsSize(priorLength + writer.end - layout.contentsOffset);
  const buffer = writer.bytes.buffer as ArrayBuffer;
  writeIndex(buffer, layout, seq, table);
  return {
    index: buffer.slice(0, layout.contentsOffset),
    appended: writer.bytes.subarray(layout.contentsOffset, writer.end),
    versions: versionsOf(fs, plan.paths),
  };
}
