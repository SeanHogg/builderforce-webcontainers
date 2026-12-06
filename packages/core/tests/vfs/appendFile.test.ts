/**
 * Appending to a file: `VirtualFileSystem.appendFile`, the `append` journal op it becomes, and the fs calls that use it.
 *
 * Next's dev server appends its trace (`.next/trace`) a hundred events at a time, up to 50 MB. Each append used to be
 * a whole-file write: the process re-sent the entire file to the page, the page to every other process, so a long
 * compile moved gigabytes through postMessage and the launcher's relay ran out of memory.
 */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, joinContents, type FsChange } from '../../src/vfs.js';
import { rootedFileSystem } from '../../src/rootedFs.js';
import { packFileSystem } from '../../src/vfs/pack.js';
import { mountSnapshot } from '../../src/vfs/snapshots.js';
import { applyOps, carriesContent, changeToOp, opBytes, VfsJournal, type VfsOp } from '../../src/vfs/journal.js';
import { concatBytes } from '../../src/vfs/textBytes.js';
import { createSyncFs } from '../../src/node/fs/sync.js';

const watched = (fs: VirtualFileSystem) => {
  const changes: FsChange[] = [];
  fs.watch((change) => changes.push(change));
  return changes;
};

describe('joinContents / concatBytes', () => {
  it('keeps text text, and joins anything else as UTF-8 bytes', () => {
    expect(joinContents('ab', 'cé')).toBe('abcé');
    expect(Array.from(joinContents(new Uint8Array([1]), 'é') as Uint8Array)).toEqual([1, 0xc3, 0xa9]);
    expect(Array.from(joinContents('a', new Uint8Array([2])) as Uint8Array)).toEqual([0x61, 2]);
    expect(Array.from(concatBytes(new Uint8Array([1, 2]), new Uint8Array([3])))).toEqual([1, 2, 3]);
  });
});

describe('VirtualFileSystem.appendFile', () => {
  it('adds to the end and reports only what was added', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/log.txt', 'one\n');
    const changes = watched(fs);
    const before = fs.version('/log.txt')!;
    fs.appendFile('/log.txt', 'two\n');
    expect(fs.readFile('/log.txt')).toBe('one\ntwo\n');
    expect(fs.version('/log.txt')).toBeGreaterThan(before);
    expect(changes).toEqual([{ type: 'write', path: '/log.txt', created: false, appended: 'two\n' }]);
  });

  it('creates a missing file as a plain write', () => {
    const fs = new VirtualFileSystem();
    const changes = watched(fs);
    fs.appendFile('/new/log.txt', 'first');
    expect(fs.readFile('/new/log.txt')).toBe('first');
    expect(changes).toEqual([{ type: 'write', path: '/new/log.txt', created: true }]);
  });

  it('refuses a directory', () => {
    const fs = new VirtualFileSystem();
    fs.mkdir('/dir');
    expect(() => fs.appendFile('/dir', 'x')).toThrow(/EISDIR/);
  });

  it('appends to text stored as bytes without turning it into a string', () => {
    const fs = new VirtualFileSystem({ textAsBytes: true });
    fs.writeFile('/t.txt', 'é');
    expect(fs.readFile('/t.txt')).toBe('é'); // fills the decoded cache, which the append must invalidate
    fs.appendFile('/t.txt', '🌍');
    expect(fs.readFile('/t.txt')).toBe('é🌍');
    expect(fs.heldContent()).toMatchObject({ stringChars: 0, encodedBytes: new TextEncoder().encode('é🌍').length });
    fs.appendFile('/t.txt', 'lone \uD800');
    expect(fs.readFile('/t.txt')).toBe('é🌍lone \uD800');
    fs.writeFile('/b.txt', 'ab');
    fs.appendFile('/b.txt', new Uint8Array([0xff]));
    expect(Array.from(fs.readFile('/b.txt') as Uint8Array)).toEqual([0x61, 0x62, 0xff]);
  });

  it('appends to a file of a mounted pack', () => {
    const source = new VirtualFileSystem();
    source.writeFile('/a/log.txt', 'packed;');
    const fs = new VirtualFileSystem();
    mountSnapshot(fs, { pack: packFileSystem(source, 0), ops: [], seq: 0 });
    fs.appendFile('/a/log.txt', 'added');
    expect(fs.readFile('/a/log.txt')).toBe('packed;added');
    expect(fs.readdir('/a')).toEqual(['log.txt']);
  });

  it('maps through a rooted view', () => {
    const base = new VirtualFileSystem();
    base.writeFile('/home/project/log', 'a');
    rootedFileSystem(base, '/home/project').appendFile('/log', 'b');
    expect(base.readFile('/home/project/log')).toBe('ab');
  });
});

describe('the append op', () => {
  it('carries the added bytes only, and replays onto a mirror', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/log', 'a');
    const ops: VfsOp[] = [];
    fs.watch((change) => ops.push(changeToOp(fs, change)));
    fs.appendFile('/log', 'b');
    expect(ops).toEqual([{ op: 'append', path: '/log', content: 'b' }]);
    expect(carriesContent(ops[0]!)).toBe(true);
    expect(opBytes(ops[0]!)).toBe(1);
    const mirror = new VirtualFileSystem();
    mirror.writeFile('/log', 'a');
    applyOps(mirror, ops);
    expect(mirror.readFile('/log')).toBe('ab');
  });

  it('creates the file on a mirror that lacks it', () => {
    const mirror = new VirtualFileSystem();
    applyOps(mirror, [{ op: 'append', path: '/x/log', content: 'z' }]);
    expect(mirror.readFile('/x/log')).toBe('z');
  });

  it('regression: a file appended line by line costs its own size in ops, not its size per line', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/trace', '');
    const mirror = new VirtualFileSystem();
    mirror.writeFile('/trace', '');
    let sent = 0;
    fs.watch((change) => {
      const op = changeToOp(fs, change);
      sent += opBytes(op);
      applyOps(mirror, [op]);
    });
    const line = 'x'.repeat(99) + '\n';
    for (let i = 0; i < 500; i++) fs.appendFile('/trace', line);
    expect(mirror.readFile('/trace')).toBe(fs.readFile('/trace'));
    expect(sent).toBe(500 * line.length); // a whole-file write per line was 500 * 501 / 2 lines
  });

  it('keeps the journal small for a growing file', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/trace', '');
    const journal = new VfsJournal(fs, { maxBytes: 64 * 1024 });
    for (let i = 0; i < 1000; i++) fs.appendFile('/trace', 'x'.repeat(50));
    const ops = journal.since(0);
    expect(ops).toHaveLength(1000); // 50 KB of appends fit; whole-file writes would have reset it
    const mirror = new VirtualFileSystem();
    mirror.writeFile('/trace', '');
    applyOps(mirror, ops!);
    expect(mirror.readFile('/trace')).toBe(fs.readFile('/trace'));
  });
});

describe('fs calls that append', () => {
  const syncFs = (vfs: VirtualFileSystem) => createSyncFs({ vfs, cwd: () => '/', stdout: () => undefined, stderr: () => undefined });

  it('regression: appendFileSync reports an append, not a rewrite', () => {
    const vfs = new VirtualFileSystem();
    vfs.writeFile('/log', 'a');
    const changes = watched(vfs);
    syncFs(vfs).appendFileSync('/log', 'b');
    expect(vfs.readFile('/log')).toBe('ab');
    expect(changes).toEqual([{ type: 'write', path: '/log', created: false, appended: 'b' }]);
  });

  it('regression: writeSync at the end of a file appends', () => {
    const vfs = new VirtualFileSystem();
    const fs = syncFs(vfs);
    const fd = fs.openSync('/out', 'w');
    const changes = watched(vfs);
    fs.writeSync(fd, 'one ');
    fs.writeSync(fd, 'two');
    fs.closeSync(fd);
    expect(new TextDecoder().decode(fs.readFileSync('/out') as Uint8Array)).toBe('one two');
    expect(changes.map((change) => change.appended !== undefined)).toEqual([true, true]);
  });

  it('still overwrites in place when writing before the end', () => {
    const vfs = new VirtualFileSystem();
    const fs = syncFs(vfs);
    vfs.writeFile('/f', 'abcdef');
    const fd = fs.openSync('/f', 'r+');
    const bytes = (text: string) => new TextEncoder().encode(text);
    fs.writeSync(fd, bytes('XY'), 0, 2, 0);
    fs.writeSync(fd, bytes('Z'), 0, 1, 4);
    expect(new TextDecoder().decode(fs.readFileSync('/f') as Uint8Array)).toBe('XYcdZf');
  });

  it('an "a" stream of writes appends each one', () => {
    const vfs = new VirtualFileSystem();
    const fs = syncFs(vfs);
    const fd = fs.openSync('/a.log', 'a');
    fs.writeSync(fd, 'x');
    fs.writeSync(fd, 'y');
    expect(new TextDecoder().decode(fs.readFileSync('/a.log') as Uint8Array)).toBe('xy');
  });
});
