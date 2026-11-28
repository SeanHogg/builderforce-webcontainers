import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { packFileSystem, readPack } from '../../src/vfs/pack.js';
import { MAX_PACK_CONTENTS } from '../../src/vfs/packFormat.js';

describe('the pack size guard (u32 offsets: past 4 GiB of contents they would wrap)', () => {
  it('the production limit is the u32 range', () => {
    expect(MAX_PACK_CONTENTS).toBe(2 ** 32 - 1);
  });

  it('throws a RangeError when the contents outgrow the limit', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'hello'); // 5 bytes
    expect(() => packFileSystem(fs, 0, 4)).toThrow(RangeError);
    expect(() => packFileSystem(fs, 0, 4)).toThrow(/too large to pack/);
  });

  it('accepts contents of exactly the limit', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'hello');
    expect(readPack(packFileSystem(fs, 0, 5)).files.map(([path]) => path)).toEqual(['/a.txt']);
  });

  it('counts the bytes of every file together, binary and UTF-8 text alike', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.bin', new Uint8Array(6));
    fs.writeFile('/b.txt', 'héllo'); // 6 bytes in UTF-8
    expect(() => packFileSystem(fs, 0, 11)).toThrow(RangeError);
    expect(() => packFileSystem(fs, 0, 12)).not.toThrow();
  });

  it('regression: without a limit argument the production limit applies and ordinary packs are unchanged', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'x'.repeat(100_000));
    expect(readPack(packFileSystem(fs, 7)).seq).toBe(7);
  });
});
