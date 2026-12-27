/**
 * The page's ONE store of file contents for process snapshots (REL-G017): the files of one directory are written
 * once into a Blob of their own, and every pack the page hands a process (the workspace's, each fsScope view's:
 * storedPack.ts) is a Blob COMPOSED by reference of WHOLE group Blobs, holding only the files of its own index.
 *
 * Why: each view used to build its own Blob of everything it sees, and every view sees the shared dependencies,
 * so a 1.5 GB project was one copy per view in the browser's blob store. A fresh (in-memory) profile caps that
 * store at about 2 GB with no disk to page to: the Blob past the cap is stored broken and every read of it fails
 * (`FileReaderSync`: "The requested file could not be read"). A Blob composed of other WHOLE Blobs shares their
 * bytes; a SLICE of a Blob does not (the browser copies the sliced bytes), so the store never slices: its unit is
 * a group of files (one directory's, in pack order), stored whole. Views that see the same directory with the
 * same contents share its Blob; a directory a view sees only part of is a different group, stored for that view.
 * With a disk-backed profile the browser pages these Blobs to disk.
 *
 * A group is keyed by its files' bytes (per file: length and two independent 32-bit hashes). Dead groups
 * (rewritten files) stay until the store moves to a new generation: once it holds more than {@link ROLL_FACTOR}
 * times the largest pack composed from it, new groups start afresh and the browser frees the old ones once the
 * last pack using them is dropped.
 */

import type { FilePart } from '@seanhogg/builderforce-webcontainers-core';

const MB = 1024 * 1024;

// Passing thousands of tiny views through the browser's Blob constructor is
// expensive. Coalesce small directory runs only, never a project-sized copy.
const MAX_BATCH = 256 * 1024;

/** The store starts a new generation once it holds more than this many times the largest pack composed from it (plus {@link ROLL_SLACK_BYTES}). */
export const ROLL_FACTOR = 2;
export const ROLL_SLACK_BYTES = 64 * MB;

/** Two independent 32-bit hashes of `bytes` (FNV-1a and a multiply-xorshift mix): with the length, the content's key. */
export function contentKey(bytes: Uint8Array): string {
  let fnv = 0x811c9dc5;
  let mix = 0x9e3779b9 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    fnv = Math.imul(fnv ^ byte, 0x01000193);
    mix = Math.imul((mix ^ byte) + 0x7f4a7c15, 0x85ebca6b);
    mix ^= mix >>> 15;
  }
  return `${bytes.length}:${(fnv >>> 0).toString(36)}:${(mix >>> 0).toString(36)}`;
}

export class BlobContentStore {
  private groups = new Map<string, Blob>();
  private stored = 0;
  private largest = 0;
  /** Generations started so far (the first is 0). */
  generation = 0;

  constructor(private readonly rollSlackBytes = ROLL_SLACK_BYTES) {}

  /** Bytes held in this generation. */
  get bytes(): number {
    return this.stored;
  }

  /** The Blob holding `files` back to back, stored first when no group of equal contents is. Never a slice of another Blob. */
  group(files: readonly Uint8Array[]): Blob {
    return this.intern(files.map(contentKey).join('|'), files);
  }

  /** Use the same per-file keys whether the directory is copied in one batch or file by file. */
  groupParts(files: readonly FilePart[], length: number): Blob {
    if (files.length < 4 || length > MAX_BATCH) return this.group(files.map(fixedBytes));
    const batch = new Uint8Array(length);
    const keys: string[] = [];
    let at = 0;
    for (const file of files) {
      if (file.copyTo) file.copyTo(batch, at);
      else batch.set(file.bytes(), at);
      keys.push(contentKey(batch.subarray(at, at + file.length)));
      at += file.length;
    }
    return this.intern(keys.join('|'), [batch]);
  }

  private intern(key: string, parts: readonly Uint8Array[]): Blob {
    const known = this.groups.get(key);
    if (known) return known;
    const blob = new Blob(parts as unknown as BlobPart[]);
    this.groups.set(key, blob);
    this.stored += blob.size;
    return blob;
  }

  /** A pack of `contentsBytes` was composed from the store: what the generation rule measures against. */
  composed(contentsBytes: number): void {
    this.largest = Math.max(this.largest, contentsBytes);
  }

  /** Before a pack is composed: start a new generation when this one is mostly dead contents (see the header). */
  maybeRoll(): void {
    if (this.largest === 0 || this.stored <= ROLL_FACTOR * this.largest + this.rollSlackBytes) return;
    this.groups = new Map();
    this.stored = 0;
    this.largest = 0;
    this.generation++;
  }
}

/** Snapshot shared or resizable buffers before hashing and storing them. */
function fixedBytes(file: FilePart): Uint8Array {
  const bytes = file.bytes();
  const buffer = bytes.buffer;
  return buffer instanceof ArrayBuffer && !('resizable' in buffer && buffer.resizable) ? bytes : new Uint8Array(bytes);
}
