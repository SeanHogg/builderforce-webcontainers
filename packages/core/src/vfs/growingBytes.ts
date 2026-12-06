/**
 * A binary file being appended to. `appendFile` used to copy the whole file for every append, which is quadratic for a
 * write stream (Next's webpack workers append chunks to one output file); here the bytes sit in a buffer with spare
 * room and an append copies only what it adds, growing the buffer geometrically.
 *
 * Private to the file system's map, which swaps it for a plain `Uint8Array` the moment the file is read (`release`):
 * what a caller holds is always an exact-length array that no later append touches, never the spare capacity.
 */
export class GrowingBytes {
  private buf: Uint8Array;
  private used: number;

  /** `first` followed by `added`, in a buffer of exactly that size: one append costs what it always did. */
  constructor(first: Uint8Array, added: Uint8Array) {
    this.used = first.byteLength + added.byteLength;
    this.buf = new Uint8Array(this.used);
    this.buf.set(first, 0);
    this.buf.set(added, first.byteLength);
  }

  /** Bytes in the file. */
  get byteLength(): number {
    return this.used;
  }

  /** Bytes allocated, spare room included: what the file system really holds for this file. */
  get capacity(): number {
    return this.buf.byteLength;
  }

  /**
   * Add `added` to the end, growing the buffer to at least twice its size when it is full. When that much memory is
   * refused, the exact size needed is tried before giving up: spare room is an optimisation, never a requirement.
   */
  append(added: Uint8Array): void {
    const needed = this.used + added.byteLength;
    if (needed > this.buf.byteLength) {
      const grown = allocate(needed, this.buf.byteLength * 2);
      grown.set(this.buf.subarray(0, this.used), 0);
      this.buf = grown;
    }
    this.buf.set(added, this.used);
    this.used = needed;
  }

  /** The contents as an exact-length array that owns its buffer; this object must be dropped afterwards. */
  release(): Uint8Array {
    return this.used === this.buf.byteLength ? this.buf : this.buf.slice(0, this.used);
  }
}

/** A buffer of `wanted` bytes (at least `needed`), or of exactly `needed` when `wanted` is more than can be allocated. */
function allocate(needed: number, wanted: number): Uint8Array {
  const size = Math.max(needed, wanted);
  if (size === needed) return new Uint8Array(needed);
  try {
    return new Uint8Array(size);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return new Uint8Array(needed);
  }
}
