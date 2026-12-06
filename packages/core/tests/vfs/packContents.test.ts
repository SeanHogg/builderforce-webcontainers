import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, type FileContent } from '../../src/vfs.js';
import { packFileSystem } from '../../src/vfs/pack.js';
import { PackReader } from '../../src/vfs/packReader.js';
import { bufferContents, bufferHolder, packContentsOffset, type PackContents, type PackHolder } from '../../src/vfs/packContents.js';
import { VfsSnapshots, mountSnapshot } from '../../src/vfs/snapshots.js';

const FILES: Record<string, FileContent> = {
  '/a.txt': 'plain text',
  '/bom.txt': '﻿with a BOM',
  '/lone.txt': 'lone \uD800 surrogate',
  '/bin/b.bin': new Uint8Array([0, 255, 1, 254, 2]),
  '/empty.txt': '',
  '/empty.bin': new Uint8Array(0),
  '/uni.txt': 'héllo wörld ✓ 日本語',
};

function project(files: Record<string, FileContent> = FILES): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  for (const [path, content] of Object.entries(files)) fs.writeFile(path, content);
  return fs;
}

/** A holder that keeps the contents apart from the index, counting the reads made through its source. */
function splitHolder() {
  const reads: Array<[number, number]> = [];
  const holder: PackHolder = (pack) => {
    const offset = packContentsOffset(pack);
    return { index: pack.slice(0, offset), contents: pack.slice(offset), byteLength: pack.byteLength };
  };
  const open = (handle: unknown): PackContents => {
    const source = bufferContents(handle as ArrayBuffer);
    return { ...source, read: (offset, length) => (reads.push([offset, length]), source.read(offset, length)) };
  };
  return { holder, open, reads };
}

function contentsOf(fs: VirtualFileSystem, paths: string[]): Record<string, FileContent | undefined> {
  return Object.fromEntries(paths.map((path) => [path, fs.readFile(path)]));
}

describe('PackReader over the buffer source (unchanged behaviour)', () => {
  it('reads text, binary, empty, BOM and lone-surrogate files exactly', () => {
    const mounted = new VirtualFileSystem();
    mountSnapshot(mounted, { pack: packFileSystem(project(), 0), ops: [], seq: 0 });
    expect(contentsOf(mounted, Object.keys(FILES))).toEqual(FILES);
  });

  it('keeps every file readable and exact after others were replaced or removed', () => {
    const mounted = new VirtualFileSystem();
    mountSnapshot(mounted, { pack: packFileSystem(project(), 0), ops: [], seq: 0 });
    mounted.writeFile('/a.txt', 'replaced');
    mounted.rm('/bom.txt');
    expect(mounted.readFile('/a.txt')).toBe('replaced');
    expect(mounted.exists('/bom.txt')).toBe(false);
    expect(contentsOf(mounted, ['/lone.txt', '/bin/b.bin', '/uni.txt'])).toEqual({ '/lone.txt': FILES['/lone.txt'], '/bin/b.bin': FILES['/bin/b.bin'], '/uni.txt': FILES['/uni.txt'] });
  });

  it('copies binary contents out: mutating a read does not change the next read', () => {
    const reader = new PackReader(packFileSystem(project(), 0));
    const index = Array.from({ length: reader.fileCount }, (_, i) => reader.path(i)).indexOf('/bin/b.bin');
    const bytes = reader.read(index) as Uint8Array;
    bytes[0] = 99;
    expect(Array.from(reader.read(index) as Uint8Array)).toEqual([0, 255, 1, 254, 2]);
  });

  it('drops the source when the pack is released', () => {
    const reader = new PackReader(packFileSystem(project(), 0));
    reader.release();
    expect(reader.retained).toBe(false);
    expect(() => reader.read(0)).toThrow(/released/);
  });
});

describe('PackReader over a separate contents source', () => {
  it('is byte-identical to the whole-buffer pack, reading only the files that are opened', () => {
    const { holder, open, reads } = splitHolder();
    const held = holder(packFileSystem(project(), 0));
    const mounted = new VirtualFileSystem();
    mountSnapshot(mounted, { pack: held.index, contents: held.contents, ops: [], seq: 0 }, open);
    expect(reads).toEqual([]);
    expect(mounted.readFile('/a.txt')).toBe('plain text');
    expect(reads).toHaveLength(1);
    expect(contentsOf(mounted, Object.keys(FILES))).toEqual(FILES);
    expect(reads).toHaveLength(Object.keys(FILES).length);
  });

  it('refuses a snapshot with a contents handle when no opener was given', () => {
    const held = splitHolder().holder(packFileSystem(project(), 0));
    expect(() => mountSnapshot(new VirtualFileSystem(), { pack: held.index, contents: held.contents, ops: [], seq: 0 })).toThrow(/no opener/);
  });
});

describe('VfsSnapshots with a pack holder', () => {
  it('regression: two snapshots without an edit hand out the SAME pack and contents handle (no re-pack, no copy)', () => {
    const { holder } = splitHolder();
    const snapshots = new VfsSnapshots(project(), { holder });
    const first = snapshots.snapshot();
    const second = snapshots.snapshot();
    expect(second.contents).toBe(first.contents);
    expect(second.pack).toBe(first.pack);
    expect(snapshots.builds).toBe(1);
  });

  it('by default carries the whole pack as one ArrayBuffer and no contents handle', () => {
    const snapshot = new VfsSnapshots(project()).snapshot();
    expect(snapshot.contents).toBeUndefined();
    expect('contents' in snapshot).toBe(false);
    expect(snapshot.pack).toBeInstanceOf(ArrayBuffer);
    expect(bufferHolder(snapshot.pack).byteLength).toBe(snapshot.pack.byteLength);
  });

  it('an edit is a delta over the same contents handle, and mounting replays it', () => {
    const { holder, open } = splitHolder();
    const fs = project();
    const snapshots = new VfsSnapshots(fs, { holder });
    const first = snapshots.snapshot();
    fs.writeFile('/a.txt', 'edited');
    const second = snapshots.snapshot();
    expect(second.contents).toBe(first.contents);
    expect(second.ops).toEqual([{ op: 'write', path: '/a.txt', content: 'edited' }]);
    expect(snapshots.builds).toBe(1);
    const mounted = new VirtualFileSystem();
    mountSnapshot(mounted, second, open);
    expect(mounted.readFile('/a.txt')).toBe('edited');
    expect(mounted.readFile('/uni.txt')).toBe(FILES['/uni.txt']);
  });

  it('measures the journal limit against the whole pack size the holder reports', () => {
    const big = (holder: PackHolder, byteLength?: number): PackHolder => (pack) => ({ ...holder(pack), byteLength: byteLength ?? pack.byteLength });
    const edit = (snapshots: VfsSnapshots, fs: VirtualFileSystem) => {
      snapshots.snapshot();
      fs.writeFile('/big.txt', 'x'.repeat(2 * 1024 * 1024)); // over the 1 MB floor, under 25% of a 100 MB pack
      snapshots.snapshot();
      return snapshots.builds;
    };
    const small = project();
    expect(edit(new VfsSnapshots(small, { holder: big(bufferHolder) }), small)).toBe(2); // pack is tiny: the delta is dropped, the pack rebuilt
    const large = project();
    expect(edit(new VfsSnapshots(large, { holder: big(bufferHolder, 100 * 1024 * 1024) }), large)).toBe(1);
  });

  it('keeps maxDeltaOps semantics with a custom holder', () => {
    const fs = project();
    const snapshots = new VfsSnapshots(fs, { holder: splitHolder().holder, maxDeltaOps: 2 });
    snapshots.snapshot();
    for (let i = 0; i < 3; i++) fs.writeFile(`/n${i}.txt`, 'n');
    snapshots.snapshot();
    expect(snapshots.builds).toBe(2);
  });
});
