/**
 * The writing half of the pack format (layout in pack.ts), shared by a whole
 * pack (pack.ts) and an appended one (packAppend.ts): the byte buffer, one
 * file's encoding, and the index (header, path table, file table, paths).
 */
import type { FileContent } from '../vfs.js';
import { BYTES, FORMAT, HEADER_WORDS, MAGIC, TEXT, UTF16 } from './packFormat.js';

const encoder = new TextEncoder();

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function isWellFormed(text: string): boolean {
  const native = (text as { isWellFormed?: () => boolean }).isWellFormed;
  return native ? native.call(text) : !LONE_SURROGATE.test(text);
}

const align = (n: number, to: number) => Math.ceil(n / to) * to;

/** A byte buffer that grows by doubling. */
export class Writer {
  bytes: Uint8Array;
  end: number;

  constructor(start: number, capacity: number) {
    this.end = start;
    this.bytes = new Uint8Array(Math.max(capacity, start));
  }

  ensure(extra: number): void {
    if (this.end + extra <= this.bytes.length) return;
    const grown = new Uint8Array(Math.max(this.bytes.length * 2, this.end + extra));
    grown.set(this.bytes.subarray(0, this.end));
    this.bytes = grown;
  }
}

/** Where one file's bytes landed in the writer's buffer. */
export interface Placed {
  kind: number;
  /** Absolute position in the writer's buffer. */
  offset: number;
  length: number;
}

/** Append one file's contents to `writer` (text as UTF-8, a string that is not well-formed as code units, bytes as they are). */
export function encodeContent(writer: Writer, content: FileContent): Placed {
  const start = writer.end;
  let kind: number;
  if (typeof content !== 'string') {
    kind = BYTES;
    writer.ensure(content.byteLength);
    writer.bytes.set(content, writer.end);
    writer.end += content.byteLength;
  } else if (isWellFormed(content)) {
    kind = TEXT;
    // Sized for ASCII; grow only when a string's UTF-8 turns out longer than the room left.
    for (let rest = content; ; ) {
      const { read, written } = encoder.encodeInto(rest, writer.bytes.subarray(writer.end));
      writer.end += written;
      if (read === rest.length) break;
      rest = rest.slice(read);
      writer.ensure(rest.length * 3);
    }
  } else {
    kind = UTF16;
    writer.ensure(content.length * 2 + 1);
    if (writer.end % 2) writer.end++;
    const units = new Uint16Array(writer.bytes.buffer, writer.end, content.length);
    for (let c = 0; c < content.length; c++) units[c] = content.charCodeAt(c);
    writer.end += content.length * 2;
  }
  const offset = kind === UTF16 ? align(start, 2) : start;
  return { kind, offset, length: writer.end - offset };
}

/** Where the parts of an index sit, and so where the contents start. */
export interface IndexLayout {
  paths: string[];
  dirs: string[];
  all: string[];
  pathChars: number;
  tableOffset: number;
  pathsOffset: number;
  contentsOffset: number;
}

export function layoutIndex(paths: string[], dirs: string[]): IndexLayout {
  const all = [...paths, ...dirs];
  let pathChars = 0;
  for (const path of all) pathChars += path.length;
  const tableOffset = (HEADER_WORDS + all.length) * 4;
  const pathsOffset = tableOffset + paths.length * 12;
  return { paths, dirs, all, pathChars, tableOffset, pathsOffset, contentsOffset: align(pathsOffset + pathChars * 2, 8) };
}

/** Write the index into the first `layout.contentsOffset` bytes of `buffer`. `table` is kind, offset, length per file. */
export function writeIndex(buffer: ArrayBuffer, layout: IndexLayout, seq: number, table: Uint32Array): void {
  const { all, paths, dirs } = layout;
  const header = new Uint32Array(buffer, 0, HEADER_WORDS + all.length);
  header.set([MAGIC, FORMAT, seq % 2 ** 32, Math.floor(seq / 2 ** 32), paths.length, dirs.length, layout.pathChars, layout.contentsOffset]);
  all.forEach((path, i) => (header[HEADER_WORDS + i] = path.length));
  new Uint32Array(buffer, layout.tableOffset, paths.length * 3).set(table);
  const units = new Uint16Array(buffer, layout.pathsOffset, layout.pathChars);
  let at = 0;
  for (const path of all) for (let c = 0; c < path.length; c++) units[at++] = path.charCodeAt(c);
}
