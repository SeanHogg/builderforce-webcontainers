import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';

describe('a directory cannot be made under a file', () => {
  it('regression: a failed mkdir under a file leaves no explicit directory behind (a pack of it then seeded into EISDIR)', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'file');
    expect(() => fs.mkdir('/a.txt/c')).toThrow(/ENOTDIR/);
    expect(fs.explicitDirectories()).toEqual([]);
    expect(fs.isDirectory('/a.txt/c')).toBe(false);
    expect(fs.isFile('/a.txt')).toBe(true);
    const twin = new VirtualFileSystem();
    twin.seed(fs.list().map((path) => [path, fs.readFile(path)!] as const), fs.explicitDirectories());
    expect(twin.list()).toEqual(['/a.txt']);
  });

  it('regression: a failed seed of a directory under a file leaves no explicit directory behind', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'file');
    expect(() => fs.seed([], ['/a.txt/c/d'])).toThrow(/ENOTDIR/);
    expect(fs.explicitDirectories()).toEqual([]);
    expect(fs.list()).toEqual(['/a.txt']);
  });

  it('regression: renaming a file under a file ancestor fails with ENOTDIR and leaves the source intact', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'file');
    fs.writeFile('/f', 'data');
    expect(() => fs.rename('/f', '/a.txt/x')).toThrow(/ENOTDIR/);
    expect(fs.readText('/f')).toBe('data');
    expect(fs.exists('/a.txt/x')).toBe(false);
  });

  it('regression: renaming a directory under a file ancestor fails with ENOTDIR and leaves the source intact', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'file');
    fs.writeFile('/d/inner.txt', 'data');
    fs.mkdir('/d/empty');
    expect(() => fs.rename('/d', '/a.txt/x')).toThrow(/ENOTDIR/);
    expect(fs.readText('/d/inner.txt')).toBe('data');
    expect(fs.isDirectory('/d/empty')).toBe(true);
    expect(fs.exists('/a.txt/x')).toBe(false);
    expect(fs.isFile('/a.txt')).toBe(true);
  });
});
