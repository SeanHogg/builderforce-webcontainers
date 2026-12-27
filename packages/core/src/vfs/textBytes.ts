/**
 * Text held off the JS heap. A file system built with `textAsBytes` (vfs.ts) stores a written string as its UTF-8
 * bytes: a Uint8Array's backing store lives outside the V8 heap, a string inside it, and the page's file system holds
 * every installed package's text (a gigabyte and more for a large workspace, past the heap's limit).
 *
 * Reads give the string back, so no caller sees the difference: `readFile` returns what was written. Webpack and the
 * module loader read the same files over and over, so the decoded strings sit in a small LRU bounded by bytes: a hot
 * file pays TextDecoder once, and the cache never holds more than its budget on the heap.
 *
 * A string that is not well-formed UTF-16 (a lone surrogate) has no exact UTF-8 form; it is kept as the string, so a
 * read still returns exactly what was written.
 */
import type { FileContent } from '../vfs.js';

/** Text stored as its UTF-8 bytes; read back as the string. */
export class EncodedText {
  constructor(readonly bytes: Uint8Array) {}

  get byteLength(): number {
    return this.bytes.byteLength;
  }
}

/** Internal snapshot access. Stored UTF-8 can be copied without filling the decoded cache. */
export const readForPack = Symbol('readForPack');

/** What a file system's map holds for a file once written. */
export type StoredContent = FileContent | EncodedText;

/** The decoded-string cache's default budget (UTF-16 bytes: two per character). */
export const DEFAULT_DECODED_CACHE_BYTES = 64 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Whether `text` is well-formed UTF-16 (no lone surrogate), so it round-trips through UTF-8. */
export function wellFormed(text: string): boolean {
  const check = (text as { isWellFormed?: () => boolean }).isWellFormed;
  return check ? check.call(text) : !LONE_SURROGATE.test(text);
}

/** Preserve the exact native-endian UTF-16 units, including lone surrogates. */
export function writeCodeUnits(text: string, units: Uint16Array): void {
  for (let c = 0; c < text.length; c++) units[c] = text.charCodeAt(c);
}

/**
 * How many bytes `TextEncoder` would make of `text`, without encoding it: a lone surrogate counts as U+FFFD (three
 * bytes), as the encoder replaces it. `fs.stat` asks every file's size, and encoding a file only to measure it cost a
 * copy of the file per call.
 */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i++;
    } else bytes += 3; // the rest of the BMP, and a lone surrogate (written as U+FFFD)
  }
  return bytes;
}

/** `a` followed by `b`, in a new array. */
export function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

/** The heap a cached string costs: two bytes per UTF-16 unit. */
const heapBytes = (text: string): number => text.length * 2;

export class TextBytes {
  /** path → decoded string, least recently read first. */
  private readonly decoded = new Map<string, string>();
  private cached = 0;

  constructor(private readonly budget = DEFAULT_DECODED_CACHE_BYTES) {}

  /** What to store for `contents`: a well-formed string as its bytes, anything else as it is. */
  encode(contents: FileContent): StoredContent {
    return typeof contents === 'string' && wellFormed(contents) ? new EncodedText(encoder.encode(contents)) : contents;
  }

  /** The string `stored` holds, from the cache when `key` was read recently. */
  read(key: string, stored: EncodedText): string {
    const hit = this.decoded.get(key);
    if (hit !== undefined) {
      this.decoded.delete(key);
      this.decoded.set(key, hit);
      return hit;
    }
    const text = decoder.decode(stored.bytes);
    this.remember(key, text);
    return text;
  }

  /**
   * What to store for `stored` (the file at `key`) followed by `added`, joined as bytes without decoding the file:
   * well-formed text stays stored text, bytes make the file bytes. Text that is not well-formed is joined as strings
   * (kept as the string, as `encode` keeps it).
   */
  append(key: string, stored: EncodedText, added: FileContent): StoredContent {
    this.forget(key);
    if (typeof added !== 'string') return concatBytes(stored.bytes, added);
    if (!wellFormed(added)) return decoder.decode(stored.bytes) + added;
    return new EncodedText(concatBytes(stored.bytes, encoder.encode(added)));
  }

  /** `key` was rewritten or removed: its cached string is stale. */
  forget(key: string): void {
    const hit = this.decoded.get(key);
    if (hit === undefined) return;
    this.decoded.delete(key);
    this.cached -= heapBytes(hit);
  }

  /** The heap the cache holds now (UTF-16 bytes). */
  cachedBytes(): number {
    return this.cached;
  }

  private remember(key: string, text: string): void {
    const size = heapBytes(text);
    if (size > this.budget) return;
    for (const [oldest, held] of this.decoded) {
      if (this.cached + size <= this.budget) break;
      this.decoded.delete(oldest);
      this.cached -= heapBytes(held);
    }
    this.decoded.set(key, text);
    this.cached += size;
  }
}
