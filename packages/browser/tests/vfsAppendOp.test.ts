/**
 * The `append` journal op across the browser runtime: a process's append is admitted by the page (`isJournalOp`,
 * `FsSync`), forwarded to other processes as an append, replayed into an Emscripten mount, and survives a recovery
 * checkpoint. Before it, every append travelled as the whole file (see core tests/vfs/appendFile.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { VfsSnapshots, VirtualFileSystem, type VfsOp } from '@seanhogg/builderforce-webcontainers-core';
import { isJournalOp } from '../src/node/fsScope.js';
import { FsSync } from '../src/node/fsSync.js';
import { forwardVfsChanges } from '../src/node/vfsForwarding.js';
import { applyOpsToMount, type EmscriptenFsCore } from '../src/runtimes/emscripten/projectMirror.js';
import { createVfsParticipant } from '../src/recovery.js';
import type { SnapshotStore } from '../src/snapshotStore.js';

describe('isJournalOp', () => {
  it('admits an append with text or byte content, and nothing else shaped like one', () => {
    expect(isJournalOp({ op: 'append', path: '/log', content: 'x' })).toBe(true);
    expect(isJournalOp({ op: 'append', path: '/log', content: new Uint8Array([1]) })).toBe(true);
    expect(isJournalOp({ op: 'append', path: '/log' })).toBe(false);
    expect(isJournalOp({ op: 'append', path: '', content: 'x' })).toBe(false);
    expect(isJournalOp({ op: 'append', path: '/log', content: 5 })).toBe(false);
  });
});

describe('a process append through the page', () => {
  it('regression: is applied by the page and reaches other processes as an append, not the whole file', () => {
    const page = new VirtualFileSystem();
    page.writeFile('/trace', 'a'.repeat(1000));
    const sent = new Map<string, VfsOp[]>();
    const sync = new FsSync<string>(page, { send: (peer, ops) => sent.set(peer, [...(sent.get(peer) ?? []), ...ops]) });
    sync.add('writer');
    sync.add('reader');
    sync.applyFrom('writer', [{ op: 'append', path: '/trace', content: 'b' }]);
    sync.flush();
    expect(page.readFile('/trace')).toBe('a'.repeat(1000) + 'b');
    expect(sent.get('reader')).toEqual([{ op: 'append', path: '/trace', content: 'b' }]);
    expect(sent.has('writer')).toBe(false);
  });

  it('regression: a process mirror forwards its appends as appends', async () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/trace', 'x'.repeat(1000));
    const posted: VfsOp[][] = [];
    const forwarded = forwardVfsChanges(fs, (ops) => posted.push(ops));
    fs.appendFile('/trace', 'y');
    forwarded.flush();
    expect(posted).toEqual([[{ op: 'append', path: '/trace', content: 'y' }]]);
    // The page's appends arrive the same way, and are not echoed back.
    forwarded.apply([{ op: 'append', path: '/trace', content: 'z' }]);
    forwarded.flush();
    expect(fs.readFile('/trace')).toBe('x'.repeat(1000) + 'yz');
    expect(posted).toHaveLength(1);
  });
});

/** An Emscripten file system with just what the mirror calls, over a Map. */
function fakeEmscriptenFs(): EmscriptenFsCore & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(['/']);
  const DIR = 0o040000;
  const encode = (data: string | Uint8Array) => (typeof data === 'string' ? new TextEncoder().encode(data) : data);
  return {
    files,
    mkdirTree(path) {
      let at = '';
      for (const part of path.split('/').filter(Boolean)) dirs.add((at += '/' + part));
    },
    writeFile: (path, data) => void files.set(path, encode(data)),
    readFile: (path) => files.get(path)!,
    readdir: () => [], // only a directory being replaced is listed; these ops never replace one
    stat: (path) => ({ mode: dirs.has(path) ? DIR : 0 }),
    isDir: (mode) => mode === DIR,
    unlink: (path) => void files.delete(path),
    rmdir: (path) => void dirs.delete(path),
    analyzePath: (path) => ({ exists: files.has(path) || dirs.has(path) }),
    cwd: () => '/',
    truncate: () => undefined,
    ftruncate: () => undefined,
    getStream: () => undefined,
  };
}

describe('applyOpsToMount', () => {
  it('appends to a mounted file, and creates one that is missing', () => {
    const FS = fakeEmscriptenFs();
    applyOpsToMount(FS, [{ op: 'write', path: '/app.log', content: 'one\n' }, { op: 'append', path: '/app.log', content: 'two\n' }, { op: 'append', path: '/dir/new.log', content: new Uint8Array([0x41]) }]);
    expect(new TextDecoder().decode(FS.files.get('/project/app.log'))).toBe('one\ntwo\n');
    expect(new TextDecoder().decode(FS.files.get('/project/dir/new.log'))).toBe('A');
  });
});

describe('the VFS recovery checkpoint', () => {
  it('regression: checkpoints and restores an append made after the snapshot pack', async () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/log', 'before;');
    const snapshots = new VfsSnapshots(fs);
    snapshots.snapshot(); // the pack is built now: what follows is journal ops
    fs.appendFile('/log', 'after');
    expect(snapshots.snapshot().ops).toContainEqual({ op: 'append', path: '/log', content: 'after' });
    const saved = new Map<string, Uint8Array>();
    const store = { save: async (key: string, zip: Uint8Array) => (saved.set(key, zip), true), load: async (key: string) => saved.get(key), remove: async (key: string) => void saved.delete(key) } as unknown as SnapshotStore;
    await createVfsParticipant({ key: 'k', fs, snapshots, store }).checkpoint();
    const restored = new VirtualFileSystem();
    const result = await createVfsParticipant({ key: 'k', fs: restored, snapshots: new VfsSnapshots(restored), store }).recover();
    expect(result).toEqual({ id: 'vfs', status: 'restored' });
    expect(restored.readFile('/log')).toBe('before;after');
  });
});
