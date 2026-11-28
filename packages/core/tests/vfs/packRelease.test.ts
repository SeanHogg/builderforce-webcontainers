import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { packFileSystem, readPack } from '../../src/vfs/pack.js';
import { PackReader } from '../../src/vfs/packReader.js';
import { mountSnapshot } from '../../src/vfs/snapshots.js';

function packOf(files: Record<string, string | Uint8Array>, dirs: string[] = []): ArrayBuffer {
  const fs = new VirtualFileSystem();
  for (const [path, contents] of Object.entries(files)) fs.writeFile(path, contents);
  for (const dir of dirs) fs.mkdir(dir);
  return packFileSystem(fs, 0);
}

function mount(pack: ArrayBuffer): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  mountSnapshot(fs, { pack, ops: [], seq: 0 });
  return fs;
}

const FILES = { '/a.txt': 'a', '/lib/b.js': 'module.exports = 1;', '/lib/deep/c.bin': new Uint8Array([1, 2, 3]), '/d.txt': 'd' };

describe('releasing the pack (a mounted file system holds it only for files nobody has taken yet)', () => {
  it('holds the pack, with every file pending, right after the mount', () => {
    const fs = mount(packOf(FILES, ['/empty']));
    expect(fs.mountStats()).toEqual({ pendingLazy: 4, packRetained: true });
  });

  it('releases the pack once every file has been read', () => {
    const fs = mount(packOf(FILES));
    for (const path of Object.keys(FILES)) fs.readFile(path);
    expect(fs.mountStats()).toEqual({ pendingLazy: 0, packRetained: false });
  });

  it('does not release while any file is unread', () => {
    const fs = mount(packOf(FILES));
    for (const path of ['/a.txt', '/lib/b.js', '/lib/deep/c.bin']) fs.readFile(path);
    expect(fs.mountStats()).toEqual({ pendingLazy: 1, packRetained: true });
    fs.readFile('/d.txt');
    expect(fs.mountStats().packRetained).toBe(false);
  });

  it('counts a file once however often it is read', () => {
    const fs = mount(packOf(FILES));
    for (let i = 0; i < 5; i++) fs.readFile('/a.txt');
    expect(fs.mountStats().pendingLazy).toBe(3);
  });

  it('releases the pack once every file was overwritten without being read', () => {
    const fs = mount(packOf(FILES));
    for (const path of Object.keys(FILES)) fs.writeFile(path, 'new ' + path);
    expect(fs.mountStats()).toEqual({ pendingLazy: 0, packRetained: false });
    expect(fs.readText('/lib/b.js')).toBe('new /lib/b.js');
  });

  it('releases the pack once every file was removed without being read', () => {
    const fs = mount(packOf(FILES));
    fs.rm('/a.txt');
    fs.rm('/lib'); // a directory takes its files with it
    expect(fs.mountStats().packRetained).toBe(true);
    fs.rm('/d.txt');
    expect(fs.mountStats()).toEqual({ pendingLazy: 0, packRetained: false });
    expect(fs.list()).toEqual([]);
  });

  it('releases after a mix of reads, overwrites and removes, and a file taken twice is counted once', () => {
    const fs = mount(packOf(FILES));
    fs.readFile('/a.txt');
    fs.writeFile('/lib/b.js', 'x');
    fs.writeFile('/lib/b.js', 'y'); // already taken
    fs.rm('/lib/b.js'); // overwritten, then removed: still one file
    expect(fs.mountStats().pendingLazy).toBe(2);
    fs.rm('/lib/deep');
    fs.writeFile('/d.txt', 'd2');
    expect(fs.mountStats()).toEqual({ pendingLazy: 0, packRetained: false });
  });

  it('regression: after the release the mounted file system answers every question as before', () => {
    const fs = mount(packOf(FILES, ['/empty/dir']));
    expect(fs.readText('/a.txt')).toBe('a');
    fs.readFile('/lib/b.js');
    fs.readFile('/lib/deep/c.bin');
    fs.readFile('/d.txt');
    expect(fs.mountStats().packRetained).toBe(false);
    expect(fs.list()).toEqual(['/a.txt', '/d.txt', '/lib/b.js', '/lib/deep/c.bin']);
    expect(fs.readdir('/')).toEqual(['a.txt', 'd.txt', 'empty', 'lib']);
    expect(fs.readdir('/lib')).toEqual(['b.js', 'deep']);
    expect(fs.isDirectory('/empty/dir')).toBe(true);
    expect(fs.explicitDirectories()).toEqual(['/empty/dir']);
    expect(fs.readFile('/lib/deep/c.bin')).toEqual(new Uint8Array([1, 2, 3]));
    expect(fs.version('/d.txt')).toBeGreaterThan(0);
  });

  it('a file system with no files has nothing to hold', () => {
    expect(mount(packOf({}, ['/only/dirs'])).mountStats()).toEqual({ pendingLazy: 0, packRetained: false });
  });

  it('regression: a released pack cannot be read again (the layer never asks it to)', () => {
    const reader = new PackReader(packOf({ '/a.txt': 'a' }));
    expect(reader.read(0)).toBe('a');
    reader.settle();
    expect(reader.retained).toBe(false);
    expect(() => reader.read(0)).toThrow(/released/);
    expect(reader.path(0)).toBe('/a.txt'); // the path index outlives the contents
  });
});

describe('releasing a pack seeded the eager way (a mount into a file system that already holds files)', () => {
  it('mounting into a non-empty file system seeds it, and the pack is released once every file is read or replaced', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/mine.txt', 'mine');
    mountSnapshot(fs, { pack: packOf(FILES), ops: [], seq: 0 });
    expect(fs.list()).toEqual(['/a.txt', '/d.txt', '/lib/b.js', '/lib/deep/c.bin', '/mine.txt']);
    expect(fs.mountStats().pendingLazy).toBe(4);
    fs.readFile('/a.txt');
    fs.writeFile('/d.txt', 'replaced');
    fs.rm('/lib');
    expect(fs.mountStats().pendingLazy).toBe(0);
    expect(fs.readText('/d.txt')).toBe('replaced');
  });

  it('readPack: the reader holds the pack until each file was read, or replaced or removed in the file system it seeds', () => {
    const { files, dirs, reader } = readPack(packOf(FILES));
    const fs = new VirtualFileSystem();
    fs.seed(files, dirs);
    expect(reader.retained).toBe(true);
    expect(reader.pending).toBe(4);
    fs.readFile('/a.txt');
    fs.writeFile('/lib/b.js', 'x'); // replaced unread
    fs.rm('/lib/deep'); // removed unread
    expect(reader.retained).toBe(true);
    expect(reader.pending).toBe(1);
    fs.readFile('/d.txt');
    expect(reader.retained).toBe(false);
    expect(fs.readText('/a.txt')).toBe('a');
  });
});
