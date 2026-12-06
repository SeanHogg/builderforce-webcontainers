/**
 * Worker bundles kept across launches, in the browser's Cache Storage: the next launch of an unchanged Worker restores its
 * bundle instead of bundling for minutes. A stored bundle is used only when its build (`key`) is the same and every file
 * it read has the same contents now (a content hash per file, checked against the project's files as this launch has
 * them); then its output files are written back where the bundle wrote them.
 *
 * One entry per Worker (`id`); a newer bundle replaces it. Stored as one body: a 4-byte header length, a JSON header (the
 * key, the entry's path, the inputs' hashes, each output's path and length), then the outputs' bytes in order.
 */
import { contentHash, type VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { cacheStorageOpener } from '../../packageCache.js';

export interface StoredBundle {
  key: string;
  /** The bundle's own path (what `start` runs). */
  entry: string;
  /** Every file the bundle read, with the hash of its contents then ({@link hashOf}). */
  inputs: Array<[path: string, hash: string]>;
  /** Every file the bundle wrote. */
  files: Array<[path: string, contents: Uint8Array]>;
}

export interface BundleStore {
  get(id: string): Promise<StoredBundle | undefined>;
  put(id: string, bundle: StoredBundle): Promise<void>;
}

/** A file's contents as an input is compared: undefined when it is not there. */
export function hashOf(fs: VirtualFileSystem, path: string): string | undefined {
  const contents = fs.readFile(path);
  if (contents === undefined) return undefined;
  const bytes = typeof contents === 'string' ? new TextEncoder().encode(contents) : contents; // the same file hashes the same, held as text or as bytes
  return `${bytes.byteLength}-${contentHash(bytes, 16)}`;
}

/** Whether every input of `bundle` has the contents it was bundled from. */
export function inputsMatch(fs: VirtualFileSystem, bundle: Pick<StoredBundle, 'inputs'>): boolean {
  return bundle.inputs.every(([path, hash]) => hashOf(fs, path) === hash);
}

interface Header {
  key: string;
  entry: string;
  inputs: Array<[string, string]>;
  files: Array<[string, number]>;
}

export function encodeBundle(bundle: StoredBundle): Uint8Array {
  const header = new TextEncoder().encode(JSON.stringify({ key: bundle.key, entry: bundle.entry, inputs: bundle.inputs, files: bundle.files.map(([path, contents]) => [path, contents.byteLength]) } satisfies Header));
  const size = 4 + header.byteLength + bundle.files.reduce((sum, [, contents]) => sum + contents.byteLength, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, header.byteLength);
  out.set(header, 4);
  let at = 4 + header.byteLength;
  for (const [, contents] of bundle.files) {
    out.set(contents, at);
    at += contents.byteLength;
  }
  return out;
}

/** The stored bundle, or undefined when the bytes are not one (truncated, another format). */
export function decodeBundle(bytes: Uint8Array): StoredBundle | undefined {
  try {
    const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length))) as Header;
    let at = 4 + length;
    const files = header.files.map(([path, size]): [string, Uint8Array] => {
      const contents = bytes.slice(at, at + size);
      at += size;
      return [path, contents];
    });
    if (at !== bytes.byteLength) return undefined;
    return { key: header.key, entry: header.entry, inputs: header.inputs, files };
  } catch {
    return undefined; // error-logging: an unreadable entry is only a cache miss; the Worker is bundled and the entry replaced
  }
}

/** The store in Cache Storage (`name`); one that keeps nothing where Cache Storage is unavailable. */
export function createCacheStorageBundleStore(name = 'bfwc-worker-bundles', storage?: CacheStorage): BundleStore {
  const open = cacheStorageOpener(name, storage);
  const keyUrl = (id: string) => `https://bfwc-cache.invalid/workers/${encodeURIComponent(id)}`;
  return {
    async get(id) {
      const response = await (await open())?.match(keyUrl(id)).catch(() => undefined);
      return response ? decodeBundle(new Uint8Array(await response.arrayBuffer())) : undefined;
    },
    async put(id, bundle) {
      const body = encodeBundle(bundle).buffer as ArrayBuffer;
      await (await open())?.put(keyUrl(id), new Response(body)).catch(() => undefined); // a full quota only means the next launch bundles again
    },
  };
}
