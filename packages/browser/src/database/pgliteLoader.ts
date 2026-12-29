/**
 * Opening PGlite inside the database Worker, and removing a persistent
 * database's storage. PGlite is imported at run time from an ES module URL
 * (a CDN by default, overridable), so neither the page nor the process Worker
 * bundle carries Postgres; its WebAssembly loads beside that module.
 */
import type { EmscriptenHeap } from '../runtimes/emscripten/wasmHeap.js';

/** The PGlite build this runtime is tested against. */
export const PGLITE_VERSION = '0.5.16';
export const DEFAULT_PGLITE_URL = `https://cdn.jsdelivr.net/npm/@electric-sql/pglite@${PGLITE_VERSION}/dist/index.js`;

/** The slice of a PGlite instance the database Worker uses. */
export interface PGliteLike {
  /** Its Emscripten module: read for the engine's memory use. */
  readonly Module?: EmscriptenHeap;
  execProtocolRaw(message: Uint8Array, options?: { syncToFs?: boolean }): Promise<Uint8Array>;
  /** Flush the data directory to its storage (a full IDBFS sync on `idb://`). */
  syncToFs(): Promise<void>;
  query<T>(sql: string): Promise<{ rows: T[] }>;
  dumpDataDir(compression?: 'auto' | 'gzip' | 'none'): Promise<Blob>;
  close(): Promise<void>;
}

/** The pgvector build for PGlite `PGLITE_VERSION` (PGlite 0.5 does not bundle it; each pgvector release pairs with one PGlite). */
export const PGLITE_PGVECTOR_VERSION = '0.0.17';

/**
 * The Postgres extensions this loader can open PGlite with, by manifest name
 * (`POSTGRES_EXTENSIONS` in core): the ES module that exports the extension under
 * that name. Adding an extension is one entry here and one in core's list.
 */
export const PGLITE_EXTENSIONS: Readonly<Record<string, string>> = {
  vector: `https://cdn.jsdelivr.net/npm/@electric-sql/pglite-pgvector@${PGLITE_PGVECTOR_VERSION}/dist/index.js`,
};

export interface PGliteOpenOptions {
  /** `idb://<name>` or `memory://`. */
  dataDir: string;
  /** Extensions to load (`PGLITE_EXTENSIONS` names). */
  extensions?: readonly string[];
  relaxedDurability?: boolean;
  /** A data directory to start from (an `export()`'s tarball). */
  loadDataDir?: Blob;
}

export type OpenPGlite = (options: PGliteOpenOptions) => Promise<PGliteLike>;

/** Open PGlite from the ES module at `url`. */
export function pgliteFrom(url: string = DEFAULT_PGLITE_URL, extensionUrls: Readonly<Record<string, string>> = PGLITE_EXTENSIONS): OpenPGlite {
  return async ({ extensions = [], ...options }) => {
    const module = (await import(/* @vite-ignore */ url)) as { PGlite: { create(options: Omit<PGliteOpenOptions, 'extensions'> & { extensions?: Record<string, unknown> }): Promise<PGliteLike> } };
    const loaded = await Promise.all(extensions.map(async (name) => [name, await loadExtension(name, extensionUrls)] as const));
    return module.PGlite.create(loaded.length ? { ...options, extensions: Object.fromEntries(loaded) } : options);
  };
}

/** The extension `name`, imported from its module in `urls`. */
async function loadExtension(name: string, urls: Readonly<Record<string, string>>): Promise<unknown> {
  const url = urls[name];
  if (!url) throw new Error(`PGlite has no "${name}" extension here. Available: ${Object.keys(urls).join(', ')}.`);
  const module = (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
  if (module[name] === undefined) throw new Error(`The PGlite "${name}" extension module does not export "${name}".`);
  return module[name];
}

/** PGlite names a persistent data directory's IndexedDB database `/pglite/<name>`. */
export const indexedDbNameOf = (dataDir: string) => `/pglite/${dataDir.replace(/^idb:\/\//, '')}`;

/** Delete what a persistent database stored (nothing to do for `memory://`). */
export function deletePgliteStorage(dataDir: string, indexedDB: IDBFactory | undefined = globalThis.indexedDB): Promise<void> {
  if (!dataDir.startsWith('idb://') || !indexedDB) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(indexedDbNameOf(dataDir));
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error(`Could not delete ${dataDir}.`));
  });
}
