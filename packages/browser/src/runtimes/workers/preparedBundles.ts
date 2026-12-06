/**
 * A Worker's bundle, built once and used again while what it was built from is unchanged: the bundle the provider's
 * `prepare` started while the service's migration was still running is the one its `start` runs, a restart of the
 * service runs the bundle it already has, and (given a {@link BundleStore}) the next launch restores it instead of
 * bundling. Bundling a large Worker in the in-browser bundler takes minutes; checking its inputs takes one version lookup
 * per file in this page, one content hash per file across launches.
 *
 * "Unchanged" is: the same build (its `key`: the generated entry, the tsconfig, where the output goes), every file the
 * bundle read still as it was read, and the bundle still where it was written. A file created after the bundle that
 * would have been resolved IN PLACE of one it read (a new `x.ts` beside the `x/index.ts` it used) is not seen; an edit to
 * the importer that wants it is.
 */
import type { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { hashOf, inputsMatch, type BundleStore, type StoredBundle } from './bundleStore.js';

/** What one bundle read (each file with the version it had then) and wrote. */
export interface BundleInputs {
  record(path: string): void;
  /** An output file the bundle wrote. */
  wrote(path: string): void;
  /** Every recorded file still at its recorded version. */
  current(): boolean;
  readonly read: readonly string[];
  readonly written: readonly string[];
}

export function bundleInputs(fs: VirtualFileSystem): BundleInputs {
  const versions = new Map<string, number | undefined>();
  const written = new Set<string>();
  return {
    record(path) {
      if (!versions.has(path)) versions.set(path, fs.version(path));
    },
    wrote: (path) => void written.add(path),
    current: () => [...versions].every(([path, version]) => fs.version(path) === version),
    get read() {
      return [...versions.keys()];
    },
    get written() {
      return [...written];
    },
  };
}

export interface PreparedBundles {
  /**
   * The bundle `id` built as `key`: the one kept (built or still building) when it is still current, else the stored one
   * when its inputs match, else a new one from `build`, which records what it reads and writes in the inputs it is given.
   * Resolves with the bundle's path.
   */
  get(id: string, key: string, build: (inputs: BundleInputs) => Promise<string>): Promise<string>;
}

/** `stored`'s output written back into `fs`, its inputs recorded as they are now: the bundle's path. */
function restore(fs: VirtualFileSystem, stored: StoredBundle, inputs: BundleInputs): string {
  for (const [path] of stored.inputs) inputs.record(path);
  for (const [path, contents] of stored.files) {
    fs.mkdir(path.slice(0, path.lastIndexOf('/')) || '/');
    fs.writeFile(path, contents);
    inputs.wrote(path);
  }
  return stored.entry;
}

/** The bundle as the store keeps it; undefined when it cannot be kept (an input changed while it was being bundled, an output is gone). */
function toStored(fs: VirtualFileSystem, key: string, entry: string, inputs: BundleInputs): StoredBundle | undefined {
  if (!inputs.current()) return undefined;
  const hashed: Array<[string, string]> = [];
  for (const path of inputs.read) {
    const hash = hashOf(fs, path);
    if (hash === undefined) return undefined;
    hashed.push([path, hash]);
  }
  const files: Array<[string, Uint8Array]> = [];
  for (const path of inputs.written) {
    const contents = fs.readFile(path);
    if (contents === undefined) return undefined;
    files.push([path, typeof contents === 'string' ? new TextEncoder().encode(contents) : contents]);
  }
  return { key, entry, inputs: hashed, files };
}

export function createPreparedBundles(fs: VirtualFileSystem, store?: BundleStore): PreparedBundles {
  const kept = new Map<string, { key: string; inputs: BundleInputs; built: Promise<string> }>();

  async function restoreOrBuild(id: string, key: string, inputs: BundleInputs, build: (inputs: BundleInputs) => Promise<string>): Promise<string> {
    const stored = await store?.get(id);
    if (stored && stored.key === key && inputsMatch(fs, stored)) return restore(fs, stored, inputs);
    const entry = await build(inputs);
    if (store) {
      // Hashed after the caller has its bundle (the hashing is the page's work): a file changed by then is seen, and nothing is stored.
      setTimeout(() => {
        const bundle = toStored(fs, key, entry, inputs);
        if (bundle) void store.put(id, bundle); // the store's own failure (a full quota) only means the next launch bundles again
      }, 0);
    }
    return entry;
  }

  const fresh = (id: string, key: string, build: (inputs: BundleInputs) => Promise<string>): Promise<string> => {
    const inputs = bundleInputs(fs);
    const built = restoreOrBuild(id, key, inputs, build);
    const entry = { key, inputs, built };
    kept.set(id, entry);
    // A failed bundle is not kept: the next call builds again (the failure itself is its caller's to report).
    built.catch(() => {
      if (kept.get(id) === entry) kept.delete(id);
    });
    return built;
  };

  /** Another call may have started a newer build while this one waited: that one is used rather than a third. */
  const again = (id: string, stale: unknown, key: string, build: (inputs: BundleInputs) => Promise<string>): Promise<string> => {
    const latest = kept.get(id);
    return latest && latest !== stale ? get(id, key, build) : fresh(id, key, build);
  };

  async function get(id: string, key: string, build: (inputs: BundleInputs) => Promise<string>): Promise<string> {
    const entry = kept.get(id);
    if (!entry || entry.key !== key) return fresh(id, key, build);
    let path: string;
    try {
      path = await entry.built;
    } catch {
      // error-logging: the build that failed was reported by the call that started it (a `prepare`, noted in the service's log); this call builds again and reports its own
      return again(id, entry, key, build);
    }
    if (entry.inputs.current() && fs.isFile(path)) return path;
    return again(id, entry, key, build);
  }

  return { get };
}
