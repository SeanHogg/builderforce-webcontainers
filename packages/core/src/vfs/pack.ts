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
 *
 * Offsets are only "from contents", not "in table order": an appended pack
 * (packAppend.ts) keeps the previous contents as they are and adds changed files
 * after them, so a file's bytes may sit anywhere and some bytes may belong to
 * no file (replaced or removed ones). A reader needs nothing more than the table.
 */
import type { VirtualFileSystem } from '../vfs.js';
import { MAX_PACK_CONTENTS } from './packFormat.js';
import { PackReader, type UnpackedSnapshot } from './packReader.js';
import { Writer, encodeContent, layoutIndex, writeIndex } from './packWriter.js';

export type { UnpackedSnapshot } from './packReader.js';

/**
 * Pack `fs` (every file and explicit directory) as it is now, labelled with journal sequence `seq`.
 * `maxContents` is the most bytes of contents a pack may hold: always the format's u32 limit in
 * production, a parameter only so a test can reach the guard without allocating 4 GiB.
 */
export function packFileSystem(fs: VirtualFileSystem, seq: number, maxContents: number = MAX_PACK_CONTENTS): ArrayBuffer {
  const paths = fs.list();
  const layout = layoutIndex(paths, fs.explicitDirectories());
  const contents = paths.map((path) => fs.readFile(path)!);
  let estimate = 0;
  for (const content of contents) estimate += typeof content === 'string' ? content.length : content.byteLength;
  // Exact for ASCII text and bytes, so the common pack needs no growth and no final copy.
  const writer = new Writer(layout.contentsOffset, layout.contentsOffset + estimate);

  const table = new Uint32Array(paths.length * 3);
  contents.forEach((content, i) => {
    const placed = encodeContent(writer, content);
    table.set([placed.kind, placed.offset - layout.contentsOffset, placed.length], i * 3);
  });

  // Offsets and lengths are u32: past 4 GiB of contents they would wrap silently.
  if (writer.end - layout.contentsOffset > maxContents) throw new RangeError('The file system is too large to pack (over 4 GiB of contents).');
  const out = writer.end === writer.bytes.length ? writer.bytes : writer.bytes.slice(0, writer.end);
  const buffer = out.buffer as ArrayBuffer;
  writeIndex(buffer, layout, seq, table);
  return buffer;
}

/** Read a pack's index. Contents stay in `buffer` until each file's function is called (see {@link PackReader}). */
export function readPack(buffer: ArrayBuffer): UnpackedSnapshot {
  return new PackReader(buffer).unpack();
}
