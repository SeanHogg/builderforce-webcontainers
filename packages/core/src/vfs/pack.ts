/**
 * A file-system snapshot as ONE ArrayBuffer: handing it to a process Worker is
 * a single memcpy, not a structured clone of thousands of strings, and the
 * Worker reads a file's contents out of it only when the file is first opened.
 *
 * Layout (native byte order: a pack never leaves the machine that built it):
 *
 *   header      u32 × 8   magic, format, seq low, seq high, files, dirs, path chars, contents offset
 *   pathLengths u32 × (files + dirs)   UTF-16 length of each path, files first
 *   fileTable   u32 × files × 3        kind, offset (from contents), byte length
 *   paths       u16 × path chars       every path's UTF-16 code units, back to back
 *   contents    bytes                   each file, in table order
 *
 * Kinds: 0 UTF-8 text, 1 bytes, 2 UTF-16 text (a string that is not well-formed
 * Unicode — lone surrogates do not survive UTF-8, so those keep their code units).
 * Paths are stored as code units for the same reason. Every value round-trips
 * exactly, a leading BOM included.
 */
import type { VirtualFileSystem } from '../vfs.js';
import { BYTES, FORMAT, HEADER_WORDS, MAGIC, MAX_PACK_CONTENTS, TEXT, UTF16 } from './packFormat.js';
import { PackReader, type UnpackedSnapshot } from './packReader.js';

export type { UnpackedSnapshot } from './packReader.js';

const encoder = new TextEncoder();

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function isWellFormed(text: string): boolean {
  const native = (text as { isWellFormed?: () => boolean }).isWellFormed;
  return native ? native.call(text) : !LONE_SURROGATE.test(text);
}

const align = (n: number, to: number) => Math.ceil(n / to) * to;

/** A byte buffer that grows by doubling. */
class Writer {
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

/**
 * Pack `fs` (every file and explicit directory) as it is now, labelled with journal sequence `seq`.
 * `maxContents` is the most bytes of contents a pack may hold: always the format's u32 limit in
 * production, a parameter only so a test can reach the guard without allocating 4 GiB.
 */
export function packFileSystem(fs: VirtualFileSystem, seq: number, maxContents: number = MAX_PACK_CONTENTS): ArrayBuffer {
  const paths = fs.list();
  const dirs = fs.explicitDirectories();
  const contents = paths.map((path) => fs.readFile(path)!);
  const fileCount = paths.length;
  const all = [...paths, ...dirs];
  let pathChars = 0;
  for (const path of all) pathChars += path.length;

  const tableOffset = (HEADER_WORDS + all.length) * 4;
  const pathsOffset = tableOffset + fileCount * 12;
  const contentsOffset = align(pathsOffset + pathChars * 2, 8);
  let estimate = 0;
  for (const content of contents) estimate += typeof content === 'string' ? content.length : content.byteLength;
  // Exact for ASCII text and bytes, so the common pack needs no growth and no final copy.
  const writer = new Writer(contentsOffset, contentsOffset + estimate);

  const kinds = new Uint32Array(fileCount * 3);
  contents.forEach((content, i) => {
    const start = writer.end;
    if (typeof content !== 'string') {
      kinds[i * 3] = BYTES;
      writer.ensure(content.byteLength);
      writer.bytes.set(content, writer.end);
      writer.end += content.byteLength;
    } else if (isWellFormed(content)) {
      kinds[i * 3] = TEXT;
      // Sized for ASCII; grow only when a string's UTF-8 turns out longer than the room left.
      for (let rest = content; ; ) {
        const { read, written } = encoder.encodeInto(rest, writer.bytes.subarray(writer.end));
        writer.end += written;
        if (read === rest.length) break;
        rest = rest.slice(read);
        writer.ensure(rest.length * 3);
      }
    } else {
      kinds[i * 3] = UTF16;
      writer.ensure(content.length * 2 + 1);
      if (writer.end % 2) writer.end++;
      const units = new Uint16Array(writer.bytes.buffer, writer.end, content.length);
      for (let c = 0; c < content.length; c++) units[c] = content.charCodeAt(c);
      writer.end += content.length * 2;
    }
    const offset = kinds[i * 3] === UTF16 ? align(start, 2) : start;
    kinds[i * 3 + 1] = offset - contentsOffset;
    kinds[i * 3 + 2] = writer.end - offset;
  });

  // Offsets and lengths are u32: past 4 GiB of contents they would wrap silently.
  if (writer.end - contentsOffset > maxContents) throw new RangeError('The file system is too large to pack (over 4 GiB of contents).');
  const out = writer.end === writer.bytes.length ? writer.bytes : writer.bytes.slice(0, writer.end);
  const buffer = out.buffer as ArrayBuffer;
  const header = new Uint32Array(buffer, 0, HEADER_WORDS + all.length);
  header.set([MAGIC, FORMAT, seq % 2 ** 32, Math.floor(seq / 2 ** 32), fileCount, dirs.length, pathChars, contentsOffset]);
  all.forEach((path, i) => (header[HEADER_WORDS + i] = path.length));
  new Uint32Array(buffer, tableOffset, fileCount * 3).set(kinds);
  const units = new Uint16Array(buffer, pathsOffset, pathChars);
  let at = 0;
  for (const path of all) for (let c = 0; c < path.length; c++) units[at++] = path.charCodeAt(c);
  return buffer;
}

/** Read a pack's index. Contents stay in `buffer` until each file's function is called (see {@link PackReader}). */
export function readPack(buffer: ArrayBuffer): UnpackedSnapshot {
  return new PackReader(buffer).unpack();
}
