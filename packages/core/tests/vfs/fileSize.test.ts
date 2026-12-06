/**
 * A file's size without its contents: `utf8Length` (what TextEncoder would make, counted), `VirtualFileSystem.size`
 * across every way a file is held, and `fs.statSync` answering from it. Webpack and the resolver stat every file they
 * touch; each stat used to copy the file out of the pack (FileReaderSync from the Blob) and encode it to measure it.
 */
import { describe, expect, it, vi } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { rootedFileSystem } from '../../src/rootedFs.js';
import { packFileSystem } from '../../src/vfs/pack.js';
import { PackReader } from '../../src/vfs/packReader.js';
import { mountSnapshot } from '../../src/vfs/snapshots.js';
import { utf8Length } from '../../src/vfs/textBytes.js';
import { createSyncFs } from '../../src/node/fs/sync.js';

const encoded = (text: string) => new TextEncoder().encode(text).length;

const SAMPLES = ['', 'ascii only', 'é and ß', '€ – “quotes”', 'globe 🌍 and 𝒳', 'lone high \uD800 here', 'lone low \uDC00 here', 'reversed \uDC00\uD800', 'ends high \uD800', '﻿bom first'];

describe('utf8Length', () => {
  it('counts what TextEncoder makes, lone surrogates as U+FFFD', () => {
    for (const text of SAMPLES) expect(utf8Length(text), JSON.stringify(text)).toBe(encoded(text));
  });
});

function source(): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  fs.writeFile('/text.ts', 'export const x = "é🌍";');
  fs.writeFile('/bytes.bin', new Uint8Array([1, 2, 3, 4, 5]));
  fs.writeFile('/lone.txt', 'a\uD800b');
  fs.writeFile('/empty.txt', '');
  return fs;
}

const EXPECTED: Record<string, number> = { '/text.ts': encoded('export const x = "é🌍";'), '/bytes.bin': 5, '/lone.txt': encoded('a\uD800b'), '/empty.txt': 0 };

const layered = (): VirtualFileSystem => {
  const fs = new VirtualFileSystem();
  mountSnapshot(fs, { pack: packFileSystem(source(), 0), ops: [], seq: 0 });
  return fs;
};

describe('VirtualFileSystem.size', () => {
  const kinds: Array<[string, () => VirtualFileSystem]> = [
    ['written strings and bytes', source],
    ['text stored as bytes', () => {
      const fs = new VirtualFileSystem({ textAsBytes: true });
      for (const path of source().list()) fs.writeFile(path, source().readFile(path)!);
      return fs;
    }],
    ['seeded, not yet read', () => {
      const fs = new VirtualFileSystem();
      const from = source();
      fs.seed(from.list().map((path) => [path, () => from.readFile(path)!] as const));
      return fs;
    }],
    ['a mounted pack', layered],
  ];
  for (const [name, make] of kinds) {
    it(`reports the UTF-8 byte size: ${name}`, () => {
      const fs = make();
      for (const [path, size] of Object.entries(EXPECTED)) expect(fs.size(path), path).toBe(size);
      expect(fs.size('/missing')).toBeUndefined();
      expect(fs.size('/')).toBeUndefined();
    });
  }

  it('follows a rewrite and a removal of a mounted file', () => {
    const fs = layered();
    fs.writeFile('/text.ts', 'longer than before');
    expect(fs.size('/text.ts')).toBe(18);
    fs.rm('/bytes.bin');
    expect(fs.size('/bytes.bin')).toBeUndefined();
  });

  it('maps through a rooted view', () => {
    const base = new VirtualFileSystem();
    base.writeFile('/home/project/a.txt', 'ü');
    expect(rootedFileSystem(base, '/home/project').size('/a.txt')).toBe(2);
  });

  it('regression: sizing a mounted file does not copy it out of the pack', () => {
    const fs = layered();
    const read = vi.spyOn(PackReader.prototype, 'read');
    expect(fs.size('/text.ts')).toBe(EXPECTED['/text.ts']);
    expect(fs.size('/bytes.bin')).toBe(5);
    expect(read).not.toHaveBeenCalled();
    expect(fs.mountStats().pendingLazy).toBe(4);
    read.mockRestore();
  });
});

describe('fs.statSync size', () => {
  const syncFs = (vfs: VirtualFileSystem) => createSyncFs({ vfs, cwd: () => '/', stdout: () => undefined, stderr: () => undefined });

  it('regression: stat of a mounted text file reports its UTF-8 size without reading it', () => {
    const vfs = layered();
    const read = vi.spyOn(PackReader.prototype, 'read');
    const stats = syncFs(vfs).statSync('/text.ts')!;
    expect(stats.size).toBe(EXPECTED['/text.ts']);
    expect(stats.isFile()).toBe(true);
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });

  it('matches the bytes readFileSync returns', () => {
    const vfs = source();
    const fs = syncFs(vfs);
    for (const path of vfs.list()) expect(fs.statSync(path)!.size, path).toBe((fs.readFileSync(path) as Uint8Array).length);
  });
});

describe('PackLayer directory lookups', () => {
  it('regression: a repeated isDirectory probe is answered without searching the pack again', () => {
    const fs = layered();
    expect(fs.isDirectory('/nope')).toBe(false);
    const path = vi.spyOn(PackReader.prototype, 'path');
    for (let i = 0; i < 5; i++) expect(fs.isDirectory('/nope')).toBe(false);
    expect(path).not.toHaveBeenCalled();
    path.mockRestore();
  });

  it('a remembered directory still disappears once removed', () => {
    const fs = new VirtualFileSystem();
    const from = new VirtualFileSystem();
    from.writeFile('/dir/a.txt', 'a');
    from.writeFile('/other.txt', 'o');
    mountSnapshot(fs, { pack: packFileSystem(from, 0), ops: [], seq: 0 });
    expect(fs.isDirectory('/dir')).toBe(true);
    fs.rm('/dir');
    expect(fs.isDirectory('/dir')).toBe(false);
  });
});
