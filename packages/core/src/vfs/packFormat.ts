/**
 * The constants of the file-system pack format (layout in pack.ts), shared by
 * the writer (pack.ts) and the reader (packReader.ts).
 */

export const MAGIC = 0x4b504642; // 'BFPK'
export const FORMAT = 1;
export const HEADER_WORDS = 8;

/** Content kinds: UTF-8 text, raw bytes, UTF-16 text (a string that is not well-formed Unicode). */
export const TEXT = 0;
export const BYTES = 1;
export const UTF16 = 2;

/** Offsets and lengths are u32: past this many bytes of contents they would wrap silently. */
export const MAX_PACK_CONTENTS = 0xffffffff;

export function checkContentsSize(length: number, maxContents = MAX_PACK_CONTENTS): void {
  if (length > maxContents) throw new RangeError('The file system is too large to pack (over 4 GiB of contents).');
}
