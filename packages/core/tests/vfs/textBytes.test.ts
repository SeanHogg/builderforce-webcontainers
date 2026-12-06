/**
 * Text held off the JS heap (vfs/textBytes.ts): a file system built with `textAsBytes` stores strings as UTF-8 bytes
 * through one conversion point, reads them back as the same strings, and bounds its decoded-string cache.
 */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { EncodedText, TextBytes } from '../../src/vfs/textBytes.js';

const MB = 1024 * 1024;

describe('a file system with textAsBytes', () => {
  it('writes, reads, overwrites and deletes text as written', () => {
    const fs = new VirtualFileSystem({ textAsBytes: true });
    fs.writeFile('/a.js', 'module.exports = "é";');
    expect(fs.readFile('/a.js')).toBe('module.exports = "é";');
    expect(fs.readText('/a.js')).toBe('module.exports = "é";');
    fs.writeFile('/a.js', 'second');
    expect(fs.readFile('/a.js')).toBe('second');
    fs.rm('/a.js');
    expect(fs.readFile('/a.js')).toBeUndefined();
    expect(fs.heldContent()).toEqual({ stringChars: 0, encodedBytes: 0, binaryBytes: 0, cachedBytes: 0 });
  });

  it('keeps binary contents as the bytes written', () => {
    const fs = new VirtualFileSystem({ textAsBytes: true });
    const bytes = new Uint8Array([0, 1, 255]);
    fs.writeFile('/b.bin', bytes);
    expect(fs.readFile('/b.bin')).toBe(bytes);
    expect(fs.heldContent().binaryBytes).toBe(3);
  });

  it('keeps a string with a lone surrogate as the string, so it reads back exactly', () => {
    const fs = new VirtualFileSystem({ textAsBytes: true });
    fs.writeFile('/odd.txt', 'a\uD800b');
    expect(fs.readFile('/odd.txt')).toBe('a\uD800b');
  });

  it('stores no string after any kind of write', () => {
    const fs = new VirtualFileSystem({ textAsBytes: true });
    const noStrings = () => expect(fs.heldContent().stringChars).toBe(0);
    fs.writeFile('/w.js', 'written');
    noStrings();
    fs.seed([['/s.js', 'seeded']]);
    noStrings();
    fs.seed([['/lazy.js', () => 'copied out on first read']]);
    expect(fs.readFile('/lazy.js')).toBe('copied out on first read');
    noStrings();
    fs.writeTree({ src: { 'tree.js': 'tree' }, 'flat/x.js': 'flat' });
    noStrings();
    fs.rename('/w.js', '/moved.js');
    fs.rename('/src', '/lib');
    noStrings();
    expect(fs.toFlat()).toEqual({ 'moved.js': 'written', 's.js': 'seeded', 'lazy.js': 'copied out on first read', 'lib/tree.js': 'tree', 'flat/x.js': 'flat' });
  });

  it('regression: writing N MB of text leaves no string retained and the bytes held flat', () => {
    const fs = new VirtualFileSystem({ textAsBytes: true, decodedCacheBytes: MB });
    const chunk = 'x'.repeat(256 * 1024);
    for (let round = 0; round < 8; round++) {
      for (let i = 0; i < 16; i++) fs.writeFile(`/node_modules/p/f${i}.js`, chunk + round);
      const held = fs.heldContent();
      expect(held.stringChars).toBe(0);
      expect(held.encodedBytes).toBe(16 * (chunk.length + 1));
    }
    for (let i = 0; i < 16; i++) fs.readText(`/node_modules/p/f${i}.js`);
    expect(fs.heldContent().cachedBytes).toBeLessThanOrEqual(MB);
  });

  it('without textAsBytes, text is stored as written (unchanged default)', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.js', 'abc');
    expect(fs.heldContent().stringChars).toBe(3);
  });
});

describe('TextBytes', () => {
  it('encodes well-formed text and leaves bytes and malformed strings alone', () => {
    const text = new TextBytes();
    expect(text.encode('hi')).toBeInstanceOf(EncodedText);
    const bytes = new Uint8Array(1);
    expect(text.encode(bytes)).toBe(bytes);
    expect(text.encode('\uDC00')).toBe('\uDC00');
  });

  it('bounds the decoded cache by bytes, evicting the least recently read', () => {
    const text = new TextBytes(100); // 50 characters
    const a = text.encode('a'.repeat(20)) as EncodedText;
    const b = text.encode('b'.repeat(20)) as EncodedText;
    const c = text.encode('c'.repeat(20)) as EncodedText;
    text.read('a', a);
    text.read('b', b);
    expect(text.cachedBytes()).toBe(80);
    text.read('a', a); // a is now the most recent
    text.read('c', c); // evicts b
    expect(text.cachedBytes()).toBe(80);
    text.forget('b');
    expect(text.cachedBytes()).toBe(80);
    text.forget('a');
    expect(text.cachedBytes()).toBe(40);
  });

  it('does not cache a string larger than the whole budget', () => {
    const text = new TextBytes(10);
    expect(text.read('big', text.encode('long text') as EncodedText)).toBe('long text');
    expect(text.cachedBytes()).toBe(0);
  });

  it('serves a hot file from the cache, and a rewrite drops the stale string', () => {
    const fs = new VirtualFileSystem({ textAsBytes: true });
    fs.writeFile('/hot.js', 'one');
    fs.readText('/hot.js');
    expect(fs.heldContent().cachedBytes).toBe(6);
    fs.writeFile('/hot.js', 'two!');
    expect(fs.heldContent().cachedBytes).toBe(0);
    expect(fs.readText('/hot.js')).toBe('two!');
  });
});
