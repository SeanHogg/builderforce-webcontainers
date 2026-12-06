import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { packFileSystem } from '../../src/vfs/pack.js';
import { PackReader, packPaths } from '../../src/vfs/packReader.js';
import { packContentsOffset, packFileTable } from '../../src/vfs/packContents.js';

describe('packFileTable', () => {
  const pack = () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'alpha');
    fs.writeFile('/b.bin', Uint8Array.from([1, 2, 3]));
    fs.writeFile('/c/empty.txt', '');
    fs.mkdir('/d');
    return packFileSystem(fs, 1);
  };

  it('is the index file table: kind, offset, length per file, as the reader sees it', () => {
    const buffer = pack();
    const table = packFileTable(buffer);
    const reader = new PackReader(buffer);
    expect(table.length).toBe(reader.fileCount * 3);
    for (let i = 0; i < reader.fileCount; i++) {
      const entry = reader.entry(i);
      expect([table[i * 3], table[i * 3 + 1], table[i * 3 + 2]]).toEqual([entry.kind, entry.offset, entry.length]);
    }
  });

  it('works on the index alone, and a rewritten offset is what a reader then reads', () => {
    const buffer = pack();
    const at = packContentsOffset(buffer);
    const index = buffer.slice(0, at);
    const table = packFileTable(index);
    table[1] = 2; // '/a.txt' now starts two bytes into the contents
    const contents = new Uint8Array([0, 0, ...new TextEncoder().encode('alpha'), 1, 2, 3]);
    const reader = new PackReader(index, { byteLength: contents.length, read: (offset, length) => contents.subarray(offset, offset + length) });
    expect(reader.entry(0).offset).toBe(2);
    const { files } = reader.unpack();
    expect(files.find(([path]) => path === '/a.txt')![1]()).toBe('alpha');
  });
});

describe('packPaths', () => {
  it('names every file in table order, then the explicit directories, from the index alone', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/b.txt', 'b');
    fs.writeFile('/a/x.txt', 'x');
    fs.mkdir('/empty');
    const buffer = packFileSystem(fs, 1);
    expect(packPaths(buffer.slice(0, packContentsOffset(buffer)))).toEqual(['/a/x.txt', '/b.txt', '/empty']);
  });
});
