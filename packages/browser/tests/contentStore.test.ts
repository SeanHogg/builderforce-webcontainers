import { describe, expect, it } from 'vitest';
import { BlobContentStore, ROLL_FACTOR, contentKey } from '../src/node/contentStore.js';

const bytes = (...values: number[]) => Uint8Array.from(values);
const read = async (blob: Blob) => Array.from(new Uint8Array(await blob.arrayBuffer()));

describe('contentKey', () => {
  it('is the same for equal bytes and differs for a changed byte, a changed length or a swapped pair', () => {
    expect(contentKey(bytes(1, 2, 3))).toBe(contentKey(bytes(1, 2, 3)));
    expect(contentKey(bytes(1, 2, 3))).not.toBe(contentKey(bytes(1, 2, 4)));
    expect(contentKey(bytes(1, 2, 3))).not.toBe(contentKey(bytes(1, 2, 3, 0)));
    expect(contentKey(bytes(1, 2, 3))).not.toBe(contentKey(bytes(2, 1, 3)));
    expect(contentKey(new Uint8Array(0))).toBe(contentKey(new Uint8Array(0)));
  });
});

describe('BlobContentStore', () => {
  it('batches small files without changing their keys, boundaries or byte order', async () => {
    const store = new BlobContentStore();
    const data = [bytes(1), bytes(), bytes(2, 3), bytes(4)];
    const parts = data.map((value) => ({
      kind: 1, length: value.length,
      copyTo: (target: Uint8Array, offset: number) => target.set(value, offset),
      bytes: () => { throw new Error('unexpected temporary copy'); },
    }));
    const blob = store.groupParts(parts, 4);
    expect(await read(blob)).toEqual([1, 2, 3, 4]);
    expect(store.group(data)).toBe(blob);
    expect(store.group([bytes(1, 2, 3, 4)])).not.toBe(blob);
  });

  it('holds a group of files back to back in one Blob', async () => {
    const store = new BlobContentStore();
    expect(await read(store.group([bytes(1, 1), bytes(), bytes(2, 2, 2)]))).toEqual([1, 1, 2, 2, 2]);
  });

  it('stores a group of equal contents once, wherever its bytes come from', () => {
    const store = new BlobContentStore();
    const first = store.group([bytes(1, 2), bytes(3)]);
    expect(store.group([bytes(1, 2).slice(), bytes(3).slice()])).toBe(first);
    expect(store.bytes).toBe(3);
  });

  it('a different split of the same bytes, or a subset, is a different group', () => {
    const store = new BlobContentStore();
    const whole = store.group([bytes(1, 2), bytes(3)]);
    expect(store.group([bytes(1), bytes(2, 3)])).not.toBe(whole);
    expect(store.group([bytes(1, 2)])).not.toBe(whole);
    expect(store.bytes).toBe(8);
  });

  it('starts a new generation once it holds more than ROLL_FACTOR times the largest pack composed from it', async () => {
    const store = new BlobContentStore(64);
    const size = 16;
    const kept = store.group([new Uint8Array(size).fill(1)]);
    store.composed(size);
    store.maybeRoll();
    expect(store.generation).toBe(0);
    for (let i = 0; i < ROLL_FACTOR + 4; i++) store.group([new Uint8Array(size).fill(10 + i)]); // dead contents
    store.maybeRoll();
    expect(store.generation).toBe(1);
    expect(store.bytes).toBe(0);
    expect((await read(kept.slice(size - 1)))).toEqual([1]); // a pack composed before still reads its bytes
    expect(store.group([new Uint8Array(size).fill(1)])).not.toBe(kept); // stored again in the new generation
  });
});
