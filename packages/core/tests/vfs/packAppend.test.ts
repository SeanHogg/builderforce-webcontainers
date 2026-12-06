import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, type FileContent } from '../../src/vfs.js';
import { packFileSystem } from '../../src/vfs/pack.js';
import { PackReader } from '../../src/vfs/packReader.js';
import { bufferContents, heldContentsLength, packContentsOffset, type PackAppender, type PackContents, type PackHolder } from '../../src/vfs/packContents.js';
import { VfsSnapshots, mountSnapshot, type VfsSnapshot } from '../../src/vfs/snapshots.js';

const FILES: Record<string, FileContent> = {
  '/a.txt': 'plain text',
  '/keep/k.txt': 'never touched',
  '/lone.txt': 'lone \uD800 surrogate',
  '/bin/b.bin': new Uint8Array([0, 255, 1, 254, 2]),
  '/empty.txt': '',
  '/uni.txt': 'héllo wörld ✓ 日本語',
};

function project(): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  for (const [path, content] of Object.entries(FILES)) fs.writeFile(path, content);
  fs.mkdir('/emptydir');
  return fs;
}

/** Contents kept apart from the index (like a Blob holder), appended by concatenation. */
function splitStore() {
  const holder: PackHolder = (pack) => {
    const offset = packContentsOffset(pack);
    return { index: pack.slice(0, offset), contents: pack.slice(offset), byteLength: pack.byteLength };
  };
  const appender: PackAppender = (previous, index, appended) => {
    const old = new Uint8Array(previous.contents as ArrayBuffer);
    const out = new Uint8Array(old.length + appended.length);
    out.set(old);
    out.set(appended, old.length);
    return { index, contents: out.buffer as ArrayBuffer, byteLength: index.byteLength + out.length };
  };
  const open = (handle: unknown): PackContents => bufferContents(handle as ArrayBuffer);
  return { holder, appender, open };
}

/** What a process that mounts `snapshot` sees. */
function mounted(snapshot: VfsSnapshot, open?: (handle: unknown) => PackContents): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  mountSnapshot(fs, snapshot, open);
  return fs;
}

function expectSame(actual: VirtualFileSystem, expected: VirtualFileSystem): void {
  expect(actual.list().sort()).toEqual(expected.list().sort());
  for (const path of expected.list()) expect(actual.readFile(path)).toEqual(expected.readFile(path));
  expect(actual.explicitDirectories().sort()).toEqual(expected.explicitDirectories().sort());
}

/** A snapshot of `fs` that moves to a new pack (a journal of 0 ops overflows on every change). */
const eager = { maxDeltaOps: 0 };

function entriesOf(index: ArrayBuffer): Map<string, { kind: number; offset: number; length: number }> {
  const reader = new PackReader(index, bufferContents(new ArrayBuffer(0)));
  const names = reader.allPaths();
  return new Map(Array.from({ length: reader.fileCount }, (_, i) => [names[i]!, reader.entry(i)]));
}

describe('an appended pack', () => {
  it('reads byte-identically to a fresh pack of the same file system, across changes of every kind', () => {
    const fs = project();
    const snapshots = new VfsSnapshots(fs, eager);
    snapshots.snapshot();
    fs.writeFile('/a.txt', 'replaced text');
    fs.rm('/uni.txt');
    fs.writeFile('/new/deep/dir/n.txt', 'added in a new directory');
    fs.writeFile('/new/bin.dat', new Uint8Array([9, 8, 7]));
    fs.writeFile('/lone2.txt', 'another \uDC00 lone');
    fs.writeFile('/empty2.bin', new Uint8Array(0));
    const first = snapshots.snapshot();
    expectSame(mounted(first), fs);
    expectSame(mounted({ pack: packFileSystem(fs, 0), ops: [], seq: 0 }), mounted(first));
    expect(snapshots.builds).toBe(1);
    expect(snapshots.appends).toBe(1);
  });

  it('a file replaced twice across two appends reads its latest content, and a removed file stays gone', () => {
    const fs = project();
    const snapshots = new VfsSnapshots(fs, eager);
    snapshots.snapshot();
    fs.writeFile('/a.txt', 'second');
    snapshots.snapshot();
    fs.writeFile('/a.txt', 'third, and longer than the others');
    fs.rm('/bin/b.bin');
    const last = snapshots.snapshot();
    expect(snapshots.appends).toBe(2);
    const view = mounted(last);
    expect(view.readFile('/a.txt')).toBe('third, and longer than the others');
    expect(view.exists('/bin/b.bin')).toBe(false);
    expectSame(view, fs);
  });

  it('keeps unchanged files at their old offsets and puts changed ones after the old contents', () => {
    const fs = project();
    const snapshots = new VfsSnapshots(fs, eager);
    const before = snapshots.snapshot();
    const oldEntries = entriesOf(before.pack);
    const oldLength = heldContentsLength({ index: before.pack, byteLength: before.pack.byteLength });
    fs.writeFile('/a.txt', 'changed');
    fs.writeFile('/added.txt', 'added');
    const after = snapshots.snapshot();
    const entries = entriesOf(after.pack);
    for (const path of ['/keep/k.txt', '/lone.txt', '/bin/b.bin', '/empty.txt', '/uni.txt']) expect(entries.get(path)).toEqual(oldEntries.get(path));
    expect(entries.get('/a.txt')!.offset).toBeGreaterThanOrEqual(oldLength);
    expect(entries.get('/added.txt')!.offset).toBeGreaterThanOrEqual(oldLength);
  });

  it('is a self-contained pack: reading it whole (a recovery checkpoint) mounts the same file system', () => {
    const fs = project();
    const snapshots = new VfsSnapshots(fs, eager);
    snapshots.snapshot();
    fs.writeFile('/a.txt', 'replaced');
    fs.writeFile('/z/new.txt', 'new');
    const snapshot = snapshots.snapshot();
    expect(snapshots.appends).toBe(1);
    expectSame(mounted({ pack: snapshot.pack.slice(0), ops: [], seq: snapshot.seq }), fs);
  });

  it('works through a holder that keeps the contents apart from the index', () => {
    const store = splitStore();
    const fs = project();
    const snapshots = new VfsSnapshots(fs, { ...eager, holder: store.holder, appender: store.appender });
    snapshots.snapshot();
    fs.writeFile('/a.txt', 'replaced');
    fs.rm('/uni.txt');
    fs.writeFile('/n/x.bin', new Uint8Array([1, 2, 3]));
    const snapshot = snapshots.snapshot();
    expect(snapshots.appends).toBe(1);
    expect(snapshot.contents).toBeInstanceOf(ArrayBuffer);
    expectSame(mounted(snapshot, store.open), fs);
  });

  it('with a custom holder and no appender, always builds a whole pack', () => {
    const store = splitStore();
    const fs = project();
    const snapshots = new VfsSnapshots(fs, { ...eager, holder: store.holder });
    snapshots.snapshot();
    fs.writeFile('/a.txt', 'replaced');
    expectSame(mounted(snapshots.snapshot(), store.open), fs);
    expect(snapshots.builds).toBe(2);
    expect(snapshots.appends).toBe(0);
  });

  it('after the journal overflowed and dropped its ops, finds the changes by comparing versions', () => {
    const fs = project();
    const snapshots = new VfsSnapshots(fs, { maxDeltaOps: 2 });
    snapshots.snapshot();
    for (let i = 0; i < 10; i++) fs.writeFile(`/gen/f${i}.txt`, `file ${i}`);
    fs.writeFile('/a.txt', 'replaced');
    fs.rm('/keep/k.txt');
    expect(snapshots.delta(0)).toBeUndefined(); // the ops are gone
    const snapshot = snapshots.snapshot();
    expect(snapshot.ops).toEqual([]);
    expect(snapshots.appends).toBe(1);
    expectSame(mounted(snapshot), fs);
  });

  it('compacts: past the dead-byte bound it builds a fresh pack holding only live bytes', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/big.txt', 'x'.repeat(1000));
    fs.writeFile('/small.txt', 'small');
    const snapshots = new VfsSnapshots(fs, { ...eager, minCompactBytes: 500, maxDeadRatio: 0.5 });
    snapshots.snapshot();
    fs.writeFile('/small.txt', 'smaller'); // dead: 5 bytes, nowhere near the bound
    snapshots.snapshot();
    expect(snapshots.appends).toBe(1);
    fs.writeFile('/big.txt', 'y'.repeat(10)); // the 1000 old bytes are dead: 1005 of ~1022
    const compact = snapshots.snapshot();
    expect(snapshots.builds).toBe(2);
    expect(snapshots.appends).toBe(1);
    expect(compact.pack.byteLength).toBe(packFileSystem(fs, compact.seq).byteLength);
    expectSame(mounted(compact), fs);
    fs.writeFile('/small.txt', 'again'); // dead resets after compaction: appends again
    snapshots.snapshot();
    expect(snapshots.appends).toBe(2);
  });

  it('does not compact below minCompactBytes however large the dead share', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'x'.repeat(100));
    const snapshots = new VfsSnapshots(fs, eager);
    snapshots.snapshot();
    fs.writeFile('/a.txt', 'y');
    snapshots.snapshot();
    expect(snapshots.builds).toBe(1);
    expect(snapshots.appends).toBe(1);
  });

  it('regression: writing 2,000 small files (8+ MB) between two spawns appends, it does not copy the project', () => {
    const fs = project();
    const snapshots = new VfsSnapshots(fs);
    snapshots.snapshot();
    const payload = 'g'.repeat(4200);
    for (let i = 0; i < 2000; i++) fs.writeFile(`/gen/f${i}.txt`, payload + i);
    const snapshot = snapshots.snapshot();
    expect(snapshot.ops).toEqual([]); // 8.4 MB is past the journal's byte bound: a new pack
    expect(snapshots.builds).toBe(1);
    expect(snapshots.appends).toBe(1);
    expectSame(mounted(snapshot), fs);
  });

  it('regression: the op cap no longer forces a new pack at 1,835 ops', () => {
    const fs = project();
    const snapshots = new VfsSnapshots(fs);
    snapshots.snapshot();
    for (let i = 0; i < 1835; i++) fs.writeFile(`/gen/f${i}.txt`, String(i));
    const snapshot = snapshots.snapshot();
    expect(snapshot.ops).toHaveLength(1835);
    expect(snapshots.builds).toBe(1);
    expect(snapshots.appends).toBe(0);
    expectSame(mounted(snapshot), fs);
  });

  it('keeps the maxDeltaOps option: past it the snapshot moves to a new pack', () => {
    const fs = project();
    const snapshots = new VfsSnapshots(fs, { maxDeltaOps: 3 });
    snapshots.snapshot();
    for (let i = 0; i < 4; i++) fs.writeFile(`/f${i}.txt`, String(i));
    expect(snapshots.snapshot().ops).toEqual([]);
    expect(snapshots.appends).toBe(1);
  });
});
