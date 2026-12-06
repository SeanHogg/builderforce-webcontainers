/**
 * Reads a pack (layout in pack.ts) without decoding it: paths come out of the
 * buffer one at a time (binary-searchable, the index is never turned into
 * strings or a map up front) and a file's contents are copied out only when
 * asked for.
 *
 * A reader keeps the pack's buffer alive for its contents only as long as some
 * file has not been read. Whoever consumes a file (reads it, or replaces or
 * removes it unread) calls `settle()` once for it; when every file is settled the
 * contents part of the buffer is dropped and only a copy of the path index
 * (small next to the contents) is kept, so the pack can be garbage-collected.
 */
import type { FileContent } from '../vfs.js';
import { BYTES, FORMAT, HEADER_WORDS, MAGIC, UTF16 } from './packFormat.js';
import { bufferContents, type PackContents } from './packContents.js';

/** `ignoreBOM`: a file that starts with U+FEFF keeps it. */
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/** What a pack holds, contents not yet read: each file's is a function that copies it out. */
export interface UnpackedSnapshot {
  /** The journal sequence the snapshot was taken at. */
  seq: number;
  files: Array<[string, () => FileContent]>;
  /** Explicit directories (`explicitDirectories()`). */
  dirs: string[];
  /** The reader behind `files`: `retained` tells whether the pack's buffer is still held. */
  reader: PackReader;
}

/** Code units → a string, in chunks small enough for `fromCharCode`'s argument limit. */
export function fromUnits(units: Uint16Array): string {
  let text = '';
  for (let i = 0; i < units.length; i += 8192) text += String.fromCharCode.apply(null, units.subarray(i, i + 8192) as unknown as number[]);
  return text;
}

interface Contents {
  source: PackContents;
  table: Uint32Array;
}

export class PackReader {
  readonly seq: number;
  readonly fileCount: number;
  readonly dirCount: number;
  private lengths: Uint32Array;
  private units: Uint16Array;
  /** Where each path starts in `units` (one more entry than there are paths); built on the first lookup. */
  private starts?: Uint32Array;
  private contents?: Contents;
  private waiting: number;

  /**
   * `buffer` is a whole pack, or only its index when `source` is given (the contents then
   * come from `source`, whose offset 0 is the first file's first byte; see packContents.ts).
   */
  constructor(buffer: ArrayBuffer, source?: PackContents) {
    const head = new Uint32Array(buffer, 0, HEADER_WORDS);
    if (head[0] !== MAGIC || head[1] !== FORMAT) throw new Error('Not a file-system pack (or a pack from another runtime version).');
    this.seq = head[2]! + head[3]! * 2 ** 32;
    this.fileCount = head[4]!;
    this.dirCount = head[5]!;
    const pathChars = head[6]!;
    const total = this.fileCount + this.dirCount;
    this.lengths = new Uint32Array(buffer, HEADER_WORDS * 4, total);
    const tableOffset = (HEADER_WORDS + total) * 4;
    this.units = new Uint16Array(buffer, tableOffset + this.fileCount * 12, pathChars);
    this.contents = { source: source ?? bufferContents(buffer, head[7]!), table: new Uint32Array(buffer, tableOffset, this.fileCount * 3) };
    this.waiting = this.fileCount;
  }

  /** Whether the pack's buffer is still held (some file is unread, or `release` has not run). */
  get retained(): boolean {
    return this.contents !== undefined;
  }

  /** Files neither read nor replaced or removed yet. */
  get pending(): number {
    return this.waiting;
  }

  /** Path `i`: files first (`0 … fileCount - 1`), then explicit directories. */
  path(i: number): string {
    const starts = (this.starts ??= this.buildStarts());
    return fromUnits(this.units.subarray(starts[i]!, starts[i + 1]!));
  }

  /** Every path (files, then explicit directories), decoded in one pass. */
  allPaths(): string[] {
    const total = this.fileCount + this.dirCount;
    const joined = fromUnits(this.units);
    const names: string[] = new Array(total);
    let at = 0;
    for (let i = 0; i < total; i++) {
      const end = at + this.lengths[i]!;
      names[i] = joined.slice(at, end);
      at = end;
    }
    return names;
  }

  /** Where file `i`'s bytes sit (kind, offset from the contents, length): what an appended pack reuses. */
  entry(i: number): { kind: number; offset: number; length: number } {
    const table = this.contents?.table;
    if (!table) throw new Error('This pack was released: every file in it was already read, replaced or removed.');
    return { kind: table[i * 3]!, offset: table[i * 3 + 1]!, length: table[i * 3 + 2]! };
  }

  /**
   * File `i`'s size in bytes as `fs.stat` reports it (UTF-8 for text), read off the file table without copying the
   * contents. Undefined when the table cannot tell: the pack was released, or the file is UTF-16 text (its stored
   * length is not its UTF-8 size).
   */
  size(i: number): number | undefined {
    const table = this.contents?.table;
    if (!table || table[i * 3] === UTF16) return undefined;
    return table[i * 3 + 2]!;
  }

  /** Copy file `i`'s contents out of the pack. Throws once the pack was released (every file settled). */
  read(i: number): FileContent {
    const held = this.contents;
    if (!held) throw new Error('This pack was released: every file in it was already read, replaced or removed.');
    const kind = held.table[i * 3]!;
    const bytes = held.source.read(held.table[i * 3 + 1]!, held.table[i * 3 + 2]!);
    if (kind === BYTES) return bytes.slice();
    if (kind === UTF16) return fromUnits(new Uint16Array(bytes.slice().buffer));
    return decoder.decode(bytes);
  }

  /** One file is accounted for (read, or replaced or removed unread). Call once per file; the last one releases the pack. */
  settle(): void {
    if (this.waiting > 0 && --this.waiting === 0) this.release();
  }

  /** Drop the contents: keep a copy of the path index (own buffers) and forget the pack's buffer. */
  release(): void {
    if (!this.contents) return;
    this.lengths = this.lengths.slice();
    this.units = this.units.slice();
    this.contents.source.release?.();
    this.contents = undefined;
  }

  /** The pack as `[path, read]` pairs and directories, for `VirtualFileSystem.seed`. Each `read` settles its file; `drop` settles it unread. */
  unpack(): UnpackedSnapshot {
    const names = this.allPaths();
    const files: Array<[string, () => FileContent]> = new Array(this.fileCount);
    for (let i = 0; i < this.fileCount; i++) files[i] = [names[i]!, lazyFile(this, i)];
    return { seq: this.seq, files, dirs: names.slice(this.fileCount), reader: this };
  }

  private buildStarts(): Uint32Array {
    const total = this.fileCount + this.dirCount;
    const starts = new Uint32Array(total + 1);
    for (let i = 0; i < total; i++) starts[i + 1] = starts[i]! + this.lengths[i]!;
    return starts;
  }
}

/** File `i`'s reader: copies the contents out once and settles the file; `drop` settles it without reading. */
function lazyFile(reader: PackReader, i: number): () => FileContent {
  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    reader.settle();
  };
  const read = (): FileContent => {
    const contents = reader.read(i);
    settle();
    return contents;
  };
  return Object.assign(read, { drop: settle });
}

const noContents: PackContents = {
  byteLength: 0,
  read() {
    throw new Error('Only the index was given: there are no contents to read.');
  },
};

/** Every path a pack's index names (files in table order, then explicit directories); `index` may be the index alone. */
export function packPaths(index: ArrayBuffer): string[] {
  return new PackReader(index, noContents).allPaths();
}
