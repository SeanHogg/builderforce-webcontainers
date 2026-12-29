/**
 * A minimal tar reader and writer: enough for npm tarballs and container image layers. Reads ustar headers with the
 * `prefix` field, pax extended headers (`path`, `linkpath`, `size`, `uid`, `gid`, `mtime`) and GNU long names.
 * Everything else (devices, fifos) is skipped. Symlinks are surfaced as entries
 * so the caller can decide; npm tarballs essentially never contain them.
 */

import { concatBytes } from '../system/httpHead.js';

export interface TarEntry {
  path: string;
  type: 'file' | 'directory' | 'symlink';
  data: Uint8Array;
  mode: number;
  linkpath?: string;
  /** Owner; absent for root (0). */
  uid?: number;
  gid?: number;
  /** Seconds since the epoch; absent for 0. */
  mtime?: number;
  /** A hard link to `linkpath`. Its `type` is `symlink`, as npm installs treat it. */
  hardlink?: true;
}

const BLOCK = 512;
const decoder = new TextDecoder();

function str(bytes: Uint8Array, start: number, length: number): string {
  const slice = bytes.subarray(start, start + length);
  const nul = slice.indexOf(0);
  return decoder.decode(nul < 0 ? slice : slice.subarray(0, nul));
}

function octal(bytes: Uint8Array, start: number, length: number): number {
  // GNU base-256 encoding for sizes over 8 GiB: top bit of the first byte set.
  if (bytes[start]! & 0x80) {
    let value = 0;
    for (let i = start + 1; i < start + length; i++) value = value * 256 + bytes[i]!;
    return value;
  }
  const text = str(bytes, start, length).trim();
  return text ? parseInt(text, 8) : 0;
}

/** Parse pax `"<len> key=value\n"` records. */
function parsePax(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  const text = decoder.decode(data);
  let i = 0;
  while (i < text.length) {
    const space = text.indexOf(' ', i);
    if (space < 0) break;
    const length = parseInt(text.slice(i, space), 10);
    if (!length) break;
    // The length counts bytes, but these records are ASCII in practice; fall back
    // to the newline when a multi-byte path makes the count disagree.
    let record = text.slice(space + 1, i + length);
    if (!record.endsWith('\n')) record = text.slice(space + 1, text.indexOf('\n', space) + 1);
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1).replace(/\n$/, '');
    i = space + 1 + record.length;
  }
  return out;
}

function isZeroBlock(bytes: Uint8Array, at: number): boolean {
  for (let i = at; i < at + BLOCK; i++) if (bytes[i] !== 0) return false;
  return true;
}

/** The owner and time fields worth keeping: zero is the default, so it is left out. */
function ownerOf(uid: number, gid: number, mtime: number): Pick<TarEntry, 'uid' | 'gid' | 'mtime'> {
  return { ...(uid ? { uid } : {}), ...(gid ? { gid } : {}), ...(mtime > 0 ? { mtime } : {}) };
}

export function untar(bytes: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  let pax: Record<string, string> = {};
  let globalPax: Record<string, string> = {};
  let longName: string | undefined;
  let longLink: string | undefined;

  while (offset + BLOCK <= bytes.length) {
    if (isZeroBlock(bytes, offset)) break;
    const name = str(bytes, offset, 100);
    const mode = octal(bytes, offset + 100, 8);
    const uid = octal(bytes, offset + 108, 8);
    const gid = octal(bytes, offset + 116, 8);
    const mtime = octal(bytes, offset + 136, 12);
    const headerSize = octal(bytes, offset + 124, 12);
    const typeflag = String.fromCharCode(bytes[offset + 156] || 48);
    const linkname = str(bytes, offset + 157, 100);
    const magic = str(bytes, offset + 257, 6);
    const prefix = magic.startsWith('ustar') ? str(bytes, offset + 345, 155) : '';
    const merged = { ...globalPax, ...pax };
    const size = merged.size ? Number(merged.size) : headerSize;
    const dataStart = offset + BLOCK;
    const data = bytes.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (typeflag === 'x') {
      pax = parsePax(data);
      continue;
    }
    if (typeflag === 'g') {
      globalPax = { ...globalPax, ...parsePax(data) };
      continue;
    }
    if (typeflag === 'L') {
      longName = str(data, 0, data.length);
      continue;
    }
    if (typeflag === 'K') {
      longLink = str(data, 0, data.length);
      continue;
    }

    const path = merged.path ?? longName ?? (prefix ? `${prefix}/${name}` : name);
    const linkpath = merged.linkpath ?? longLink ?? linkname;
    const owner = ownerOf(Number(merged.uid ?? uid), Number(merged.gid ?? gid), Math.floor(Number(merged.mtime ?? mtime)));
    pax = {};
    longName = undefined;
    longLink = undefined;

    const empty = new Uint8Array(0);
    if (typeflag === '0' || typeflag === '\0' || typeflag === '7') entries.push({ path, type: 'file', data, mode, ...owner });
    else if (typeflag === '5') entries.push({ path, type: 'directory', data: empty, mode, ...owner });
    else if (typeflag === '2') entries.push({ path, type: 'symlink', data: empty, mode, linkpath, ...owner });
    else if (typeflag === '1') entries.push({ path, type: 'symlink', data: empty, mode, linkpath, hardlink: true, ...owner });
  }
  return entries;
}

const encoder = new TextEncoder();
const NAME_BYTES = 100;
const TYPE_FLAGS = { file: '0', directory: '5', symlink: '2' } as const;
const HARD_LINK_FLAG = '1';
/** GNU's long-name records rather than pax ones: BusyBox `tar` reads the first and skips the second. */
const LONG_NAME_FLAG = 'L';
const LONG_LINK_FLAG = 'K';

function headerBlock(name: Uint8Array, link: Uint8Array, typeflag: string, size: number, entry: Pick<TarEntry, 'mode' | 'uid' | 'gid' | 'mtime'>): Uint8Array {
  const header = new Uint8Array(BLOCK);
  const put = (value: string | Uint8Array, at: number, length: number) => header.set((typeof value === 'string' ? encoder.encode(value) : value).subarray(0, length), at);
  const octalField = (value: number, at: number, length: number) => put(`${value.toString(8).padStart(length - 1, '0')}\0`, at, length);
  put(name, 0, NAME_BYTES);
  octalField(entry.mode & 0o7777, 100, 8);
  octalField(entry.uid ?? 0, 108, 8);
  octalField(entry.gid ?? 0, 116, 8);
  octalField(size, 124, 12);
  octalField(entry.mtime ?? 0, 136, 12);
  put('        ', 148, 8);
  put(typeflag, 156, 1);
  put(link, 157, NAME_BYTES);
  put('ustar\u000000', 257, 8);
  let sum = 0;
  for (const byte of header) sum += byte;
  put(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return header;
}

const padding = (length: number) => new Uint8Array((BLOCK - (length % BLOCK)) % BLOCK);

function longRecord(typeflag: string, value: Uint8Array): Uint8Array[] {
  const data = new Uint8Array(value.length + 1); // NUL-terminated
  data.set(value);
  return [headerBlock(encoder.encode('././@LongLink'), new Uint8Array(0), typeflag, data.length, { mode: 0 }), data, padding(data.length)];
}

/** Write a tar archive: modes, owners, times, symbolic and hard links, and names of any length. */
export function writeTar(entries: Iterable<TarEntry>): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const entry of entries) {
    const name = encoder.encode(entry.type === 'directory' && !entry.path.endsWith('/') ? `${entry.path}/` : entry.path);
    const link = encoder.encode(entry.linkpath ?? '');
    if (name.length > NAME_BYTES) chunks.push(...longRecord(LONG_NAME_FLAG, name));
    if (link.length > NAME_BYTES) chunks.push(...longRecord(LONG_LINK_FLAG, link));
    const data = entry.type === 'file' ? entry.data : new Uint8Array(0);
    chunks.push(headerBlock(name, link, entry.hardlink ? HARD_LINK_FLAG : TYPE_FLAGS[entry.type], data.length, entry), data, padding(data.length));
  }
  chunks.push(new Uint8Array(BLOCK * 2));
  return concatBytes(chunks);
}

/** Write a tar archive of plain files. */
export function tar(files: Record<string, string | Uint8Array>): Uint8Array {
  return writeTar(
    Object.entries(files).map(([path, contents]) => ({ path, type: 'file' as const, mode: 0o644, data: typeof contents === 'string' ? encoder.encode(contents) : contents })),
  );
}
