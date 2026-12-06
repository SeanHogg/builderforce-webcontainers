import { describe, expect, it, vi } from 'vitest';
import { VfsSnapshots, VirtualFileSystem, bufferAppender, mountSnapshot, type VfsSnapshot } from '@seanhogg/builderforce-webcontainers-core';
import { BlobPackContents, MAX_CACHED_BYTES, WINDOW_BYTES, blobPackAppender, blobPackHolder, canShareContents, hostPackAppender, hostPackHolder, openPackContents, snapshotBytes, wholePack, type PackEnvironment } from '../src/node/blobPack.js';

const MB = 1024 * 1024;

/** A Blob whose bytes a synchronous reader can get at (Node has Blob but no FileReaderSync). */
class TestBlob extends Blob {
  constructor(readonly data: Uint8Array<ArrayBuffer>) {
    super([data as BlobPart]);
  }
  override slice(start?: number, end?: number): Blob {
    return new TestBlob(this.data.slice(start, end));
  }
}

/** A stand-in for `FileReaderSync` that counts its reads. */
class FakeReaderSync {
  static reads: number[] = [];
  readAsArrayBuffer(blob: Blob): ArrayBuffer {
    const bytes = (blob as unknown as TestBlob).data;
    FakeReaderSync.reads.push(bytes.length);
    return bytes.slice().buffer;
  }
}

const reads = () => FakeReaderSync.reads;
const pattern = (size: number): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + (i >> 8)) & 255;
  return bytes;
};
const source = (size: number) => {
  FakeReaderSync.reads = [];
  const data = pattern(size);
  return { data, contents: new BlobPackContents(new TestBlob(data), new FakeReaderSync()) };
};

describe('BlobPackContents', () => {
  it('reads the right bytes inside a window and across a window boundary', () => {
    const { data, contents } = source(WINDOW_BYTES * 2 + 100);
    expect(contents.byteLength).toBe(data.length);
    expect(Array.from(contents.read(5, 20))).toEqual(Array.from(data.subarray(5, 25)));
    expect(Array.from(contents.read(WINDOW_BYTES - 7, 15))).toEqual(Array.from(data.subarray(WINDOW_BYTES - 7, WINDOW_BYTES + 8)));
    expect(Array.from(contents.read(data.length - 10, 10))).toEqual(Array.from(data.subarray(-10)));
  });

  it('reads a file larger than a window exactly, in one read, without caching it', () => {
    const { data, contents } = source(WINDOW_BYTES * 3);
    const big = contents.read(100, WINDOW_BYTES + 5000);
    expect(Array.from(big.subarray(0, 50))).toEqual(Array.from(data.subarray(100, 150)));
    expect(big.length).toBe(WINDOW_BYTES + 5000);
    expect(reads()).toEqual([WINDOW_BYTES + 5000]);
    contents.read(100, WINDOW_BYTES + 5000);
    expect(reads()).toHaveLength(2);
  });

  it('serves neighbouring small files from one window read', () => {
    const { data, contents } = source(WINDOW_BYTES * 2);
    for (let i = 0; i < 50; i++) expect(contents.read(i * 1000, 1000)[0]).toBe(data[i * 1000]);
    expect(reads()).toHaveLength(1);
  });

  it('keeps no more than MAX_CACHED_BYTES of windows, dropping the least recently used', () => {
    const windows = MAX_CACHED_BYTES / WINDOW_BYTES;
    const { contents } = source((windows + 4) * WINDOW_BYTES);
    for (let w = 0; w < windows + 4; w++) contents.read(w * WINDOW_BYTES, 1);
    expect(reads()).toHaveLength(windows + 4);
    contents.read((windows + 3) * WINDOW_BYTES, 1); // most recent: cached
    expect(reads()).toHaveLength(windows + 4);
    contents.read(0, 1); // the oldest: evicted, read again
    expect(reads()).toHaveLength(windows + 5);
  });

  it('a hit refreshes a window so it outlives older ones', () => {
    const windows = MAX_CACHED_BYTES / WINDOW_BYTES;
    const { contents } = source((windows + 2) * WINDOW_BYTES);
    for (let w = 0; w < windows; w++) contents.read(w * WINDOW_BYTES, 1);
    contents.read(0, 1); // touch window 0
    contents.read(windows * WINDOW_BYTES, 1); // evicts window 1, not 0
    const before = reads().length;
    contents.read(0, 1);
    expect(reads()).toHaveLength(before);
    contents.read(WINDOW_BYTES, 1);
    expect(reads()).toHaveLength(before + 1);
  });

  it('refuses ranges outside the contents and reads after release', () => {
    const { contents } = source(1000);
    expect(() => contents.read(990, 20)).toThrow(RangeError);
    contents.release();
    expect(() => contents.read(0, 1)).toThrow(/released/);
  });
});

describe('a pack held in a Blob', () => {
  const project = () => {
    const fs = new VirtualFileSystem();
    for (const name of ['a', 'b', 'c']) fs.writeFile(`/${name}.txt`, name.repeat(WINDOW_BYTES));
    fs.writeFile('/small.txt', 'small');
    fs.writeFile('/bin.dat', Uint8Array.from([1, 2, 3]));
    return fs;
  };
  const snapshotOf = async (fs: VirtualFileSystem): Promise<VfsSnapshot> => {
    const snapshot = new VfsSnapshots(fs, { holder: blobPackHolder() }).snapshot();
    // Re-wrap the real Blob so the fake synchronous reader can see its bytes.
    return { ...snapshot, contents: new TestBlob(new Uint8Array(await (snapshot.contents as Blob).arrayBuffer())) };
  };
  const env: PackEnvironment = { Blob, FileReaderSync: FakeReaderSync };

  it('splits the pack into a small index and the contents, whose sizes add up to the whole pack', async () => {
    const whole = new VfsSnapshots(project()).snapshot().pack;
    const held = blobPackHolder()(whole);
    expect(held.byteLength).toBe(whole.byteLength);
    expect(held.index.byteLength + (held.contents as Blob).size).toBe(whole.byteLength);
    expect(held.index.byteLength).toBeLessThan(1024);
    const rebuilt = await wholePack({ pack: held.index, contents: held.contents });
    const expected = new Uint8Array(whole);
    expect(rebuilt.length).toBe(expected.length);
    expect(rebuilt.every((byte, i) => byte === expected[i])).toBe(true);
  });

  it('mounts byte-identically to the ArrayBuffer pack, reading only the windows of the files opened', async () => {
    const fs = project();
    const snapshot = await snapshotOf(fs);
    FakeReaderSync.reads = [];
    const mounted = new VirtualFileSystem();
    mountSnapshot(mounted, snapshot, (handle) => openPackContents(handle, env));
    expect(reads()).toEqual([]);
    expect(mounted.readFile('/b.txt')).toBe(fs.readFile('/b.txt'));
    const total = (snapshot.contents as TestBlob).size;
    expect(reads().reduce((sum, n) => sum + n, 0)).toBeLessThan(total); // the other files were not read
    expect(reads().length).toBeLessThanOrEqual(2);
    for (const path of fs.list()) expect(mounted.readFile(path)).toEqual(fs.readFile(path));
  });

  it('snapshotBytes counts the index plus the contents', async () => {
    const snapshot = await snapshotOf(project());
    expect(snapshotBytes(snapshot)).toBe(snapshot.pack.byteLength + (snapshot.contents as Blob).size);
    expect(snapshotBytes({ pack: new ArrayBuffer(10) })).toBe(10);
    expect(snapshotBytes(undefined)).toBe(0);
  });
});

describe('a pack extended in a Blob', () => {
  const env: PackEnvironment = { Blob, FileReaderSync: FakeReaderSync };
  const eager = { maxDeltaOps: 0 }; // any change moves to a new pack
  const stores = () => ({ holder: blobPackHolder(), appender: blobPackAppender() });
  const rewrap = async (snapshot: VfsSnapshot): Promise<VfsSnapshot> => ({ ...snapshot, contents: new TestBlob(new Uint8Array(await (snapshot.contents as Blob).arrayBuffer())) });
  const project = () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/big.txt', 'b'.repeat(4 * MB));
    fs.writeFile('/last.txt', 'last file of the old contents');
    fs.writeFile('/bin.dat', Uint8Array.from([1, 2, 3]));
    return fs;
  };

  it('composes the new contents from the old Blob and only the appended bytes: no project-sized allocation', () => {
    const parts: BlobPart[][] = [];
    class RecordingBlob extends Blob {
      constructor(blobParts?: BlobPart[], options?: BlobPropertyBag) {
        super(blobParts, options);
        parts.push(blobParts ?? []);
      }
    }
    vi.stubGlobal('Blob', RecordingBlob);
    try {
      const fs = project();
      const snapshots = new VfsSnapshots(fs, { ...eager, ...stores() });
      const first = snapshots.snapshot();
      const old = first.contents as Blob;
      parts.length = 0;
      fs.writeFile('/last.txt', 'rewritten');
      fs.writeFile('/new.txt', 'added');
      const second = snapshots.snapshot();
      expect(snapshots.builds).toBe(1);
      expect(snapshots.appends).toBe(1);
      expect(parts).toHaveLength(1);
      expect(parts[0]![0]).toBe(old); // the old Blob itself, by reference
      const appended = parts[0]![1] as Uint8Array;
      expect(appended.byteLength).toBe('rewritten'.length + 'added'.length);
      expect(appended.buffer.byteLength).toBeLessThan(old.size / 100); // nothing near the size of the old contents was allocated
      expect((second.contents as Blob).size).toBe(old.size + appended.byteLength);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reads every file across the old/appended boundary, byte-identically to the project', async () => {
    const fs = project();
    const snapshots = new VfsSnapshots(fs, { ...eager, ...stores() });
    snapshots.snapshot();
    fs.writeFile('/last.txt', 'replaced after the boundary');
    fs.writeFile('/dir/new.bin', Uint8Array.from([7, 7, 7, 7]));
    fs.rm('/bin.dat');
    const snapshot = await rewrap(snapshots.snapshot());
    const mounted = new VirtualFileSystem();
    mountSnapshot(mounted, snapshot, (handle) => openPackContents(handle, env));
    expect(mounted.list().sort()).toEqual(fs.list().sort());
    for (const path of fs.list()) expect(mounted.readFile(path)).toEqual(fs.readFile(path));
  });

  it('wholePack of an appended snapshot is self-contained: mounting it needs no Blob', async () => {
    const fs = project();
    const snapshots = new VfsSnapshots(fs, { ...eager, ...stores() });
    snapshots.snapshot();
    fs.writeFile('/last.txt', 'replaced');
    fs.writeFile('/more.txt', 'more');
    const snapshot = snapshots.snapshot();
    const whole = await wholePack(snapshot);
    const mounted = new VirtualFileSystem();
    mountSnapshot(mounted, { pack: whole.buffer.slice(whole.byteOffset, whole.byteOffset + whole.byteLength) as ArrayBuffer, ops: [], seq: snapshot.seq });
    expect(mounted.list().sort()).toEqual(fs.list().sort());
    for (const path of fs.list()) expect(mounted.readFile(path)).toEqual(fs.readFile(path));
  });

  it('refuses to extend a pack whose contents are not a Blob', () => {
    expect(() => blobPackAppender()({ index: new ArrayBuffer(8), contents: new ArrayBuffer(8), byteLength: 16 }, new ArrayBuffer(8), new Uint8Array(1))).toThrow(/not keep its contents in a Blob/);
  });

  it('hostPackAppender pairs with hostPackHolder: a Blob appender with Workers, the buffer appender without', () => {
    expect(hostPackAppender({})).toBe(bufferAppender);
    expect(hostPackAppender({ Blob, Worker: class {} })).not.toBe(bufferAppender);
  });
});

describe('a Blob the browser could not store', () => {
  it('regression: a failing synchronous read says the browser could not store the project files, with their size, keeping the cause', () => {
    const failure = Object.assign(new Error('The requested file could not be read, typically due to permission problems'), { name: 'NotReadableError' });
    const reader = {
      readAsArrayBuffer(): ArrayBuffer {
        throw failure;
      },
    };
    const contents = new BlobPackContents(new Blob([new Uint8Array(3 * MB)]), reader);
    let thrown: Error | undefined;
    try {
      contents.read(10, 20);
    } catch (error) {
      thrown = error as Error;
    }
    expect(thrown?.message).toMatch(/the browser could not store the project files \(3\.0 MB\)/);
    expect(thrown?.message).toContain('permission problems');
    expect(thrown?.cause).toBe(failure);
    expect(() => contents.read(0, 3 * MB)).toThrow(/could not store the project files/); // a large read (not windowed) reports it too
  });
});

describe('capability decisions', () => {
  it('keeps the ArrayBuffer pack where there is no Blob or no Worker (Node, in-process fakes)', () => {
    const pack = new VfsSnapshots(new VirtualFileSystem()).snapshot().pack;
    for (const env of [{}, { Blob }, { Worker: class {} }]) {
      expect(canShareContents(env)).toBe(false);
      const held = hostPackHolder(env)(pack);
      expect(held.contents).toBeUndefined();
      expect(held.index).toBe(pack);
    }
  });

  it('holds the contents in a Blob where the page has Workers', () => {
    const env = { Blob, Worker: class {} };
    expect(canShareContents(env)).toBe(true);
    const held = hostPackHolder(env)(new VfsSnapshots(new VirtualFileSystem()).snapshot().pack);
    expect(held.contents).toBeInstanceOf(Blob);
  });

  it('a process refuses contents it cannot read, saying why', () => {
    expect(() => openPackContents(new ArrayBuffer(1), { Blob, FileReaderSync: FakeReaderSync })).toThrow(/expected a Blob/);
    expect(() => openPackContents(new Blob(['x']), { Blob })).toThrow(/no FileReaderSync/);
  });
});
