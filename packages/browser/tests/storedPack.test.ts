import { afterEach, describe, expect, it, vi } from 'vitest';
import { VfsSnapshots, VirtualFileSystem, bufferContents, mountSnapshot, type VfsSnapshot } from '@seanhogg/builderforce-webcontainers-core';
import { blobPackHolder, hostPacks, openPackContents, type PackEnvironment } from '../src/node/blobPack.js';
import { BlobContentStore } from '../src/node/contentStore.js';
import { storePackAppender, storePackHolder } from '../src/node/storedPack.js';
import { mirrorOf, ViewSupplies } from '../src/node/viewSupply.js';
import type { FsView } from '../src/node/fsScope.js';

const KB = 1024;

/**
 * A browser blob store in miniature: a Blob built from bytes, or from a SLICE of another Blob, COPIES them into the
 * store (counted in `stored`); one built from other whole Blobs only references them. Past `limit` stored bytes a new
 * Blob is kept BROKEN, and every read of it fails as Chrome's does in a fresh in-memory profile.
 */
class StoreBlob extends Blob {
  static stored = 0;
  static limit = Infinity;
  readonly data: Uint8Array;
  readonly broken: boolean;
  /** A slice of another Blob: the browser copies its bytes when it becomes part of a new Blob. */
  readonly sliced: boolean;
  constructor(parts: BlobPart[] = [], options?: BlobPropertyBag, held?: { data: Uint8Array; broken: boolean; sliced?: boolean }) {
    const built = held ?? StoreBlob.build(parts);
    super([built.data as Uint8Array<ArrayBuffer>], options);
    this.data = built.data;
    this.broken = built.broken;
    this.sliced = held?.sliced ?? false;
  }
  /** The bytes `parts` hold: a whole Blob part by reference, a slice or any other part copied into the store. */
  private static build(parts: BlobPart[]): { data: Uint8Array; broken: boolean } {
    const chunks: Uint8Array[] = [];
    let copied = 0;
    let broken = false;
    for (const part of parts) {
      if (part instanceof StoreBlob) {
        chunks.push(part.data);
        broken ||= part.broken;
        if (part.sliced) copied += part.data.byteLength;
      } else {
        const view = part instanceof ArrayBuffer ? new Uint8Array(part) : new Uint8Array((part as ArrayBufferView).buffer, (part as ArrayBufferView).byteOffset, (part as ArrayBufferView).byteLength);
        if (view.buffer instanceof SharedArrayBuffer) throw new TypeError('A shared buffer is not a BlobPart.');
        chunks.push(view);
        copied += view.byteLength;
      }
    }
    const data = new Uint8Array(chunks.reduce((sum, c) => sum + c.byteLength, 0));
    let at = 0;
    for (const chunk of chunks) {
      data.set(chunk, at);
      at += chunk.byteLength;
    }
    StoreBlob.stored += copied;
    return { data, broken: broken || StoreBlob.stored > StoreBlob.limit };
  }
  override slice(start = 0, end = this.data.byteLength): Blob {
    return new StoreBlob([], undefined, { data: this.data.subarray(start, end), broken: this.broken, sliced: true });
  }
}

class StoreReaderSync {
  readAsArrayBuffer(blob: Blob): ArrayBuffer {
    const held = blob as StoreBlob;
    if (held.broken) throw Object.assign(new Error('The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.'), { name: 'NotReadableError' });
    return held.data.slice().buffer;
  }
}

const env: PackEnvironment = { Blob: StoreBlob, Worker: class {}, FileReaderSync: StoreReaderSync };

afterEach(() => {
  vi.unstubAllGlobals();
  StoreBlob.stored = 0;
  StoreBlob.limit = Infinity;
});
const useStoreBlobs = (limit = Infinity) => {
  vi.stubGlobal('Blob', StoreBlob);
  StoreBlob.stored = 0;
  StoreBlob.limit = limit;
};

const pattern = (size: number, seed: number) => {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (i * 7 + seed) & 255;
  return out;
};

/** A workspace with a shared `node_modules` and three services, as the full launch has it. */
const workspace = (sharedKb: number) => {
  const fs = new VirtualFileSystem();
  for (let i = 0; i < 16; i++) fs.writeFile(`/w/node_modules/pkg${i}/index.js`, 'x'.repeat((sharedKb * KB) / 16 - 1) + String(i % 10));
  fs.writeFile('/w/node_modules/bin/tool.wasm', pattern(3 * KB, 3));
  fs.writeFile('/w/package.json', '{"private":true}');
  fs.writeFile('/w/.env', 'SECRET=never-in-a-view');
  for (const service of ['api', 'documents', 'frontend']) {
    fs.writeFile(`/w/${service}/src/index.ts`, `export const name = '${service}';`);
    fs.writeFile(`/w/${service}/empty.txt`, '');
  }
  fs.mkdir('/w/frontend/public');
  return fs;
};

/** What an fsScope view of `service` sees here: its directory and the shared dependencies (fsScope.ts decides it for real). */
const viewOf = (service: string) =>
  ({ visible: (path: string) => path === '/w' || path.startsWith(`/w/${service}`) || path.startsWith('/w/node_modules') || path === '/w/package.json' }) as unknown as FsView;

const mount = (snapshot: VfsSnapshot) => {
  const fs = new VirtualFileSystem();
  mountSnapshot(fs, snapshot, (handle) => openPackContents(handle, env));
  return fs;
};

const expectSame = (mounted: VirtualFileSystem, expected: VirtualFileSystem) => {
  expect(mounted.list()).toEqual(expected.list());
  for (const path of expected.list()) expect(mounted.readFile(path)).toEqual(expected.readFile(path));
};

describe('packs composed from one content store', () => {
  it('mount byte-identically, with empty files, binaries and explicit directories', () => {
    useStoreBlobs();
    const fs = workspace(64);
    fs.writeFile('/shared.bin', new Uint8Array(new SharedArrayBuffer(4)).fill(3));
    const snapshot = new VfsSnapshots(fs, { ...hostPacks(env) }).snapshot();
    expect(snapshot.contents).toBeInstanceOf(StoreBlob);
    const mounted = mount(snapshot);
    expectSame(mounted, fs);
    expect(mounted.isDirectory('/w/frontend/public')).toBe(true);
  });

  it('an appended pack keeps the old Blob as its prefix and adds only the changed files', () => {
    useStoreBlobs();
    const fs = workspace(64);
    const store = new BlobContentStore();
    const snapshots = new VfsSnapshots(fs, { maxDeltaOps: 0, holder: storePackHolder(store), appender: storePackAppender(store) });
    const first = snapshots.snapshot();
    const storedBefore = StoreBlob.stored;
    fs.writeFile('/w/api/src/index.ts', 'rewritten');
    fs.writeFile('/w/api/new.bin', pattern(100, 9));
    fs.writeFile('/w/api/new-empty.txt', '');
    fs.rm('/w/documents/src/index.ts');
    const second = snapshots.snapshot();
    expect(snapshots.appends).toBe(1);
    expect((second.contents as StoreBlob).size).toBeGreaterThan((first.contents as StoreBlob).size);
    expect(StoreBlob.stored - storedBefore).toBeLessThan(KB); // only the changed files' bytes were stored
    expectSame(mount(second), fs);
    expectSame(mount(first), workspace(64)); // the previous pack still reads its own files
  });

  it('two owners packing the same bytes store them once', () => {
    useStoreBlobs();
    const fs = workspace(256);
    const packs = hostPacks(env);
    new VfsSnapshots(mirrorOf(fs, viewOf('api')), { ...packs }).snapshot();
    const afterOne = StoreBlob.stored;
    new VfsSnapshots(mirrorOf(fs, viewOf('frontend')), { ...packs }).snapshot();
    expect(StoreBlob.stored - afterOne).toBeLessThan(KB); // only the frontend's own small files
  });

  it('regression: a project bigger than the blob store limit is still readable by every scoped process', () => {
    // Three views of a 256 KB shared node_modules: one Blob each was three copies, past a 600 KB store (a fresh
    // profile's ~2 GB in the real browser), so the last view's Blob was stored broken and its process could read nothing.
    const fs = workspace(256);
    useStoreBlobs(600 * KB);
    const separate = ['api', 'documents', 'frontend'].map((service) => new VfsSnapshots(mirrorOf(fs, viewOf(service)), { holder: blobPackHolder() }).snapshot());
    expect(() => mount(separate[2]!).readFile('/w/node_modules/pkg0/index.js')).toThrow(/could not store the project files/);

    useStoreBlobs(600 * KB);
    const packs = hostPacks(env);
    for (const service of ['api', 'documents', 'frontend']) {
      const mirror = mirrorOf(fs, viewOf(service));
      const mounted = mount(new VfsSnapshots(mirror, { ...packs }).snapshot());
      expectSame(mounted, mirror);
      // Still scoped: nothing outside the view is in its pack.
      expect(mounted.isFile('/w/.env')).toBe(false);
      for (const other of ['api', 'documents', 'frontend'].filter((name) => name !== service)) expect(mounted.isFile(`/w/${other}/src/index.ts`)).toBe(false);
    }
    expect(StoreBlob.stored).toBeLessThan(600 * KB);
  });
});

describe('packs handed to the content store file by file', () => {
  const MB = 1024 * KB;

  /** Like a webview past its limit: any Uint8Array over 1 MiB is refused, as the editor refused the `web` view's pack. */
  const refuseLargeBuffers = () => {
    const Real = Uint8Array;
    vi.stubGlobal(
      'Uint8Array',
      new Proxy(Real, {
        construct(target, args) {
          if (typeof args[0] === 'number' && args[0] > MB) throw new RangeError('Array buffer allocation failed');
          return new target(...(args as [number]));
        },
      }),
    );
  };

  /** 8 MiB of 64 KiB files, four per directory (a dependency tree in miniature). */
  const addFiles = (fs: VirtualFileSystem, prefix: string) => {
    for (let i = 0; i < 128; i++) fs.writeFile(`/w/node_modules/${prefix}${i >> 2}/f${i}.js`, String(i % 10).repeat(64 * KB - 1) + 'é'.slice(0, i % 2));
  };

  const mountBlob = async (snapshot: VfsSnapshot) => {
    const bytes = await (snapshot.contents as Blob).arrayBuffer();
    const mounted = new VirtualFileSystem();
    mountSnapshot(mounted, snapshot, () => bufferContents(bytes));
    return mounted;
  };

  it('regression: a view bigger than one allowed buffer still packs, and extends, without allocating it', async () => {
    const fs = new VirtualFileSystem();
    addFiles(fs, 'a');
    fs.writeFile('/w/package.json', '{"private":true}');
    const packs = hostPacks(env);
    const partsAppender = vi.fn(packs.partsAppender!);
    const views = new ViewSupplies(fs, () => ({ onmessage: null, postMessage: vi.fn(), terminate: vi.fn() }), false, { ...packs, partsAppender });
    const view = viewOf('frontend');

    refuseLargeBuffers();
    let first: VfsSnapshot;
    let second: VfsSnapshot;
    try {
      // The one-buffer path is what failed at start ("Array buffer allocation failed").
      expect(() => new VfsSnapshots(fs, { holder: packs.holder }).snapshot()).toThrow(/Array buffer allocation failed/);
      first = views.supplyFor(view).take().snapshot as VfsSnapshot;
      vi.unstubAllGlobals();
      addFiles(fs, 'b');
      refuseLargeBuffers();
      second = views.supplyFor(view).take().snapshot as VfsSnapshot;
    } finally {
      vi.unstubAllGlobals();
      views.dispose();
    }
    expect(partsAppender).toHaveBeenCalledOnce();
    expect((second.contents as Blob).size).toBeGreaterThan(16 * MB);
    expectSame(await mountBlob(second), fs);
    const before = new VirtualFileSystem();
    addFiles(before, 'a');
    before.writeFile('/w/package.json', '{"private":true}');
    expectSame(await mountBlob(first), before);
  });
});
