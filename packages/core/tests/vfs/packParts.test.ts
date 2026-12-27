import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, type FileContent } from '../../src/vfs.js';
import { packFileSystem } from '../../src/vfs/pack.js';
import { buildAppend, planAppend, versionsOf } from '../../src/vfs/packAppend.js';
import { bufferAppender, bufferContents, bufferHolder, heldContentsLength, packFileTable, type HeldPack, type PackPartsHolder } from '../../src/vfs/packContents.js';
import { MAX_PACK_CONTENTS } from '../../src/vfs/packFormat.js';
import { appendParts, packParts } from '../../src/vfs/packParts.js';
import { VfsSnapshots, mountSnapshot } from '../../src/vfs/snapshots.js';

const FILES: Record<string, FileContent> = {
  '/ascii.txt': 'plain text',
  '/multi.txt': 'héllo 🌍 ✓',
  '/lone.txt': 'lone \uD800 surrogate',
  '/bin/b.bin': new Uint8Array([0, 255, 1, 254, 2]),
  '/empty.txt': '',
  '/empty.bin': new Uint8Array(0),
};

const fileSystem = () => {
  const fs = new VirtualFileSystem();
  for (const [path, content] of Object.entries(FILES)) fs.writeFile(path, content);
  fs.mkdir('/dir');
  return fs;
};

/** Materialize the indexed contents, including any alignment padding. */
const concatHolder: PackPartsHolder = ({ index, files }) => {
  const table = packFileTable(index);
  const last = table.length - 1;
  const contents = new Uint8Array(files.length ? table[last - 1]! + table[last]! : 0);
  files.forEach((file, i) => contents.set(file!.bytes(), table[i * 3 + 1]!));
  return { index, contents: contents.buffer, byteLength: index.byteLength + contents.byteLength };
};

describe('packParts', () => {
  it('packs UTF-8 text without populating the decoded cache or exposing stored bytes', () => {
    const fs = new VirtualFileSystem({ textAsBytes: true });
    for (const [path, content] of Object.entries(FILES)) fs.writeFile(path, content);
    const parts = packParts(fs, 0);
    const index = fs.list().indexOf('/multi.txt');
    parts.files[index]!.bytes().fill(0);
    const packed = packFileSystem(fs, 0);
    const held = concatHolder(parts);
    expect(new Uint8Array(held.contents as ArrayBuffer)).toEqual(new Uint8Array(packed, held.index.byteLength));
    expect(fs.heldContent().cachedBytes).toBe(0);
    expect(fs.readFile('/multi.txt')).toBe(FILES['/multi.txt']);
  });

  it('keeps changed text off the decoded cache when extending a snapshot', () => {
    const fs = new VirtualFileSystem({ textAsBytes: true });
    const snapshots = new VfsSnapshots(fs, { maxDeltaOps: 0 });
    fs.writeFile('/a', 'original');
    snapshots.snapshot();
    fs.writeFile('/a', 'edited ✓');
    const mounted = new VirtualFileSystem();
    mountSnapshot(mounted, snapshots.snapshot());
    expect(snapshots.appends).toBe(1);
    expect(fs.heldContent().cachedBytes).toBe(0);
    expect(mounted.readFile('/a')).toBe('edited ✓');
  });

  it('matches readFile for stored text beginning with a BOM', () => {
    const fs = new VirtualFileSystem({ textAsBytes: true });
    fs.writeFile('/bom', '\uFEFFhello');
    const mounted = new VirtualFileSystem();
    mountSnapshot(mounted, new VfsSnapshots(fs, { partsHolder: concatHolder }).snapshot(), (handle) => bufferContents(handle as ArrayBuffer));
    expect(mounted.readFile('/bom')).toBe(fs.readFile('/bom'));
  });

  it('a parts-held snapshot reads every file as packFileSystem does', () => {
    const fs = fileSystem();
    const snapshot = new VfsSnapshots(fs, { partsHolder: concatHolder }).snapshot();
    const packed = packFileSystem(fs, 0);
    expect(new Uint8Array(snapshot.pack)).toEqual(new Uint8Array(packed.slice(0, snapshot.pack.byteLength)));
    expect(new Uint8Array(snapshot.contents as ArrayBuffer)).toEqual(new Uint8Array(packed, snapshot.pack.byteLength));
    const mounted = new VirtualFileSystem();
    mountSnapshot(mounted, snapshot, (handle) => bufferContents(handle as ArrayBuffer));
    const viaBuffer = new VirtualFileSystem();
    mountSnapshot(viaBuffer, { pack: packed, ops: [], seq: 0 });
    expect(mounted.list()).toEqual(fs.list());
    for (const path of fs.list()) {
      expect(mounted.readFile(path)).toEqual(fs.readFile(path));
      expect(mounted.readFile(path)).toEqual(viaBuffer.readFile(path));
    }
    expect(mounted.isDirectory('/dir')).toBe(true);
  });

  it('uses only the appender paired with the selected holder', () => {
    const fs = fileSystem();
    const parts = new VfsSnapshots(fs, { maxDeltaOps: 0, partsHolder: concatHolder, appender: bufferAppender });
    const buffer = new VfsSnapshots(fs, { maxDeltaOps: 0, partsAppender: () => { throw new Error('unexpected parts append'); } });
    parts.snapshot();
    buffer.snapshot();
    fs.writeFile('/new', 'new');
    expect(parts.snapshot().contents).toBeInstanceOf(ArrayBuffer);
    expect(parts.builds).toBe(2);
    expect(buffer.snapshot().contents).toBeUndefined();
    expect(buffer.appends).toBe(1);
  });

  it('each part says its kind and length before it is encoded, and the parts sum to the contents', () => {
    const fs = fileSystem();
    const { index, files } = packParts(fs, 0);
    const table = packFileTable(index);
    files.forEach((file, i) => {
      expect(table[i * 3]).toBe(file!.kind);
      expect(table[i * 3 + 2]).toBe(file!.length);
      expect(file!.bytes().byteLength).toBe(file!.length);
    });
  });

  it('throws the 4 GiB guard past maxContents', () => {
    expect(() => packParts(fileSystem(), 0, 4)).toThrow(RangeError);
  });

  it('appendParts lays out the same index as buildAppend', () => {
    const fs = fileSystem();
    const held: HeldPack = bufferHolder(packFileSystem(fs, 1));
    const state = { held, versions: versionsOf(fs), dead: 0 };
    fs.writeFile('/ascii.txt', 'rewritten');
    fs.writeFile('/bin/new.bin', new Uint8Array([9, 8]));
    fs.writeFile('/new-lone', '\uDC00');
    fs.writeFile('/new-empty.txt', '');
    fs.rm('/multi.txt');
    const plan = planAppend(fs, state);
    const viaBuffer = buildAppend(fs, 2, plan);
    const { parts, versions } = appendParts(fs, 2, plan);
    expect(new Uint8Array(parts.index)).toEqual(new Uint8Array(viaBuffer.index));
    expect(versions).toEqual(viaBuffer.versions);
    const table = packFileTable(parts.index);
    plan.paths.forEach((path, i) => {
      const file = parts.files[i];
      if (plan.kept.has(path)) expect(file).toBeUndefined();
      else {
        const at = table[i * 3 + 1]! - heldContentsLength(held);
        expect(file!.bytes()).toEqual(viaBuffer.appended.subarray(at, at + table[i * 3 + 2]!));
      }
    });
  });

  it('rejects an append whose encoded bytes overflow the u32 limit', () => {
    const fs = new VirtualFileSystem();
    const index = packParts(fs, 0).index;
    const held = { index, contents: {}, byteLength: index.byteLength + MAX_PACK_CONTENTS - 1 };
    fs.writeFile('/new', '\u00e9');
    const plan = planAppend(fs, { held, versions: new Map(), dead: 0 });
    expect(plan.contentsLowerBound).toBe(MAX_PACK_CONTENTS);
    for (const build of [appendParts, buildAppend]) {
      expect(() => build(fs, 1, plan)).toThrow(new RangeError('The file system is too large to pack (over 4 GiB of contents).'));
    }
  });
});
