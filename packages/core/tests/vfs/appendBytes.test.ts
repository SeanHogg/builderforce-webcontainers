/**
 * Appending bytes to a binary file grows a buffer instead of copying the file (vfs/growingBytes.ts). A webpack worker
 * writing one output through a stream appends chunk after chunk, and every append copied the whole prefix. The basic
 * API (text, events, packs, directories) is covered by appendFile.test.ts; this file holds the byte-specific behaviour.
 */
import { describe, expect, it, vi } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { GrowingBytes } from '../../src/vfs/growingBytes.js';
import { applyOps, VfsJournal } from '../../src/vfs/journal.js';

const bytes = (...values: number[]) => new Uint8Array(values);
const asArray = (value: unknown) => Array.from(value as Uint8Array);

/** Bytes copied by `Uint8Array.prototype.set` while `run` executes. */
function bytesCopiedBy(run: () => void): number {
  const original = Uint8Array.prototype.set;
  let copied = 0;
  const spy = vi.spyOn(Uint8Array.prototype, 'set').mockImplementation(function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
    copied += source.length;
    return original.call(this, source, offset);
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return copied;
}

describe('GrowingBytes', () => {
  it('keeps every byte across growth and releases an exact-length array that owns its buffer', () => {
    const grown = new GrowingBytes(new Uint8Array(0), new Uint8Array(0));
    const expected: number[] = [];
    for (let i = 0; i < 300; i++) {
      const chunk = new Uint8Array(i % 7).fill(i & 0xff);
      expected.push(...chunk);
      grown.append(chunk);
      expect(grown.byteLength).toBe(expected.length);
    }
    const released = grown.release();
    expect(released.buffer.byteLength).toBe(expected.length);
    expect(asArray(released)).toEqual(expected);
  });

  it('grows geometrically, and reports the capacity it really holds', () => {
    const grown = new GrowingBytes(bytes(1, 2), bytes(3));
    expect(grown.capacity).toBe(3);
    grown.append(bytes(4));
    expect(grown.capacity).toBe(6);
    grown.append(bytes(5, 6));
    expect(grown.capacity).toBe(6);
    grown.append(bytes(7));
    expect(grown.capacity).toBe(12);
    expect(grown.byteLength).toBe(7);
  });

  it('regression: when the doubled buffer is refused (RangeError) it allocates exactly what is needed', () => {
    const grown = new GrowingBytes(bytes(1, 2), bytes(3)); // capacity 3; the next growth asks for 6
    const Real = Uint8Array;
    const refusing = new Proxy(Real, {
      construct(target, args) {
        if (args[0] === 6) throw new RangeError('Array buffer allocation failed');
        return new target(...(args as [number]));
      },
    });
    vi.stubGlobal('Uint8Array', refusing);
    try {
      grown.append(bytes(4));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(grown.capacity).toBe(4);
    expect(asArray(grown.release())).toEqual([1, 2, 3, 4]);
  });
});

describe('VirtualFileSystem.appendFile with bytes', () => {
  it('regression: appending N chunks copies a bounded multiple of the bytes appended, not the prefix N times', () => {
    const chunk = new Uint8Array(1024).fill(7);
    const chunks = 400;
    const total = chunk.byteLength * chunks;
    const fs = new VirtualFileSystem();
    fs.writeFile('/big', new Uint8Array(0));
    const copied = bytesCopiedBy(() => {
      for (let i = 0; i < chunks; i++) fs.appendFile('/big', chunk);
    });
    // Per byte: one copy into the buffer, one stable copy for the change event, under two more for doubling.
    // Copying the prefix per append would copy about total * chunks / 2.
    expect(copied).toBeLessThan(5 * total);
    expect(fs.size('/big')).toBe(total);
    expect((fs.readFile('/big') as Uint8Array).every((value) => value === 7)).toBe(true);
  });

  it('reads back exactly the bytes written, text before them included, at exactly their length', () => {
    const fs = new VirtualFileSystem({ textAsBytes: true });
    fs.writeFile('/f', 'é');
    expect(fs.readFile('/f')).toBe('é'); // fills the decoded cache, which the append must invalidate
    for (let i = 0; i < 10; i++) fs.appendFile('/f', bytes(i));
    const read = fs.readFile('/f') as Uint8Array;
    expect(asArray(read)).toEqual([0xc3, 0xa9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(read.byteLength).toBe(12);
    expect(read.buffer.byteLength).toBe(12);
    expect(fs.size('/f')).toBe(12);
  });

  it('holds what it allocated while growing, and exactly the file once read', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/log', bytes(1));
    fs.appendFile('/log', bytes(2)); // capacity 2
    fs.appendFile('/log', bytes(3)); // capacity 4 for 3 bytes
    expect(fs.size('/log')).toBe(3);
    expect(fs.heldContent().binaryBytes).toBe(4);
    expect(fs.readText('/log')).toBe('\x01\x02\x03');
    expect(fs.heldContent().binaryBytes).toBe(3);
  });

  it('regression: a chunk or a first write the caller mutates afterwards does not change the file', () => {
    const fs = new VirtualFileSystem();
    const first = bytes(1, 2);
    const chunk = bytes(3, 4);
    fs.writeFile('/f', first);
    fs.appendFile('/f', chunk);
    chunk[0] = 99;
    first[0] = 98;
    fs.appendFile('/f', chunk);
    expect(asArray(fs.readFile('/f'))).toEqual([1, 2, 3, 4, 99, 4]);
  });

  it('regression: a view of a larger buffer adds only the view', () => {
    const fs = new VirtualFileSystem();
    const backing = bytes(9, 9, 1, 2, 9);
    fs.writeFile('/f', new Uint8Array(0));
    fs.appendFile('/f', backing.subarray(2, 4));
    fs.appendFile('/f', backing.subarray(2, 4));
    expect(asArray(fs.readFile('/f'))).toEqual([1, 2, 1, 2]);
  });

  it('regression: a buffer already read never changes with later appends, and writing to it does not touch the file', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/f', bytes(1, 2));
    fs.appendFile('/f', bytes(3));
    const old = fs.readFile('/f') as Uint8Array;
    fs.appendFile('/f', bytes(4));
    fs.appendFile('/f', bytes(5));
    expect(asArray(old)).toEqual([1, 2, 3]);
    old[0] = 99;
    expect(asArray(fs.readFile('/f'))).toEqual([1, 2, 3, 4, 5]);
  });

  it('regression: a journal replays the bytes appended even when the caller reuses one chunk array', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/f', '');
    const journal = new VfsJournal(fs, { maxBytes: 1024 });
    const chunk = new Uint8Array(2);
    for (let i = 1; i <= 5; i++) {
      chunk.fill(i);
      fs.appendFile('/f', chunk);
    }
    chunk.fill(0xee); // a stream recycling its buffer after the last write
    const mirror = new VirtualFileSystem();
    mirror.writeFile('/f', '');
    applyOps(mirror, journal.since(0)!);
    expect(asArray(mirror.readFile('/f'))).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    expect(asArray(mirror.readFile('/f'))).toEqual(asArray(fs.readFile('/f')));
  });

  it('regression: the change event carries a copy of the appended bytes, equal to the chunk', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/f', bytes(1));
    const seen: unknown[] = [];
    fs.watch((change) => seen.push(change.appended));
    const chunk = bytes(2, 3);
    fs.appendFile('/f', chunk);
    expect(seen).toEqual([bytes(2, 3)]);
    expect(seen[0]).not.toBe(chunk);
  });
});
