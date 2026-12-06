/**
 * Bundle a Worker with the host's esbuild-wasm, so it can run in the Node
 * runtime without workerd: ESM, the `workerd`/`worker` package conditions,
 * tsconfig `paths`, and the platform modules (`cloudflare:workers`,
 * `@cloudflare/containers`) swapped for the shims in `shims/`. Node built-ins stay
 * external, for the runtime to provide; so does a module the bundler's engine cannot
 * take (unparseableModules.ts). The output is written under `outDir` in the VFS.
 */
import { IMPORT_CONDITIONS, aliasTargets, dirname, pathAliasesFrom, resolveFrom, resolveNodeModule, type Bundler, type BundleHost, type BundleResolution, type PathAlias, type VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { jsonc } from '../../shared/jsonc.js';
import { SHIM_ALIASES, SHIM_ROOT, SHIM_SOURCES } from './shims/index.js';
import { bundleLeavingOutUnparseable } from './unparseableModules.js';

const CONDITIONS = ['workerd', 'worker', 'browser', ...IMPORT_CONDITIONS.filter((condition) => condition !== 'node')];
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs', '.json'];
const LOADERS: Readonly<Record<string, 'ts' | 'tsx' | 'js' | 'json' | 'text'>> = { '.ts': 'ts', '.mts': 'ts', '.tsx': 'tsx', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.json': 'json', '.txt': 'text', '.html': 'text', '.sql': 'text' };
/** Built-ins a Worker with `nodejs_compat` imports bare; each is the Node runtime's to provide. */
const NODE_BUILTINS = new Set(['assert', 'async_hooks', 'buffer', 'crypto', 'events', 'fs', 'http', 'https', 'net', 'os', 'path', 'perf_hooks', 'process', 'querystring', 'stream', 'string_decoder', 'timers', 'tls', 'url', 'util', 'zlib']);

/** tsconfig `compilerOptions.paths` as the runtime's one alias reading (core `pathAliasesFrom`), each target made absolute against `baseUrl` (or the tsconfig's directory); type-only targets (`.d.ts`) are skipped. */
function pathAliases(fs: VirtualFileSystem, tsconfig: string | undefined): PathAlias[] {
  const source = tsconfig ? fs.readText(tsconfig) : undefined;
  if (!tsconfig || !source) return [];
  const options = (jsonc(source) as { compilerOptions?: { paths?: Record<string, unknown>; baseUrl?: string } }).compilerOptions ?? {};
  const paths = Object.fromEntries(Object.entries(options.paths ?? {}).map(([pattern, targets]) => [pattern, Array.isArray(targets) ? targets.filter((target) => !(typeof target === 'string' && /\.d\.[cm]?ts$/.test(target))) : targets]));
  return pathAliasesFrom(paths, resolveFrom(dirname(tsconfig), options.baseUrl ?? '.'));
}

/** `path` as a file: itself, with a source extension, a `.js` import of a `.ts` file, or a directory's index. */
function asFile(fs: VirtualFileSystem, path: string): string | undefined {
  if (fs.isFile(path)) return path;
  for (const extension of SOURCE_EXTENSIONS) if (fs.isFile(path + extension)) return path + extension;
  const js = /\.[cm]?js$/.exec(path);
  if (js) for (const extension of ['.ts', '.tsx', '.mts']) if (fs.isFile(path.slice(0, js.index) + extension)) return path.slice(0, js.index) + extension;
  for (const extension of SOURCE_EXTENSIONS) if (fs.isFile(`${path}/index${extension}`)) return `${path}/index${extension}`;
  return undefined;
}

function createWorkerHost(fs: VirtualFileSystem, tsconfig: string | undefined, generated: Readonly<Record<string, string>>, onRead?: (path: string) => void): BundleHost {
  const aliases = pathAliases(fs, tsconfig);
  const serviceRoot = tsconfig ? dirname(tsconfig) : undefined;
  const isInside = (root: string, dir: string) => dir === root || dir.startsWith(root === '/' ? '/' : `${root}/`);
  const resolve =(specifier: string, importer: string | undefined): BundleResolution | undefined => {
    if (specifier in generated) return { path: specifier };
    const shim = SHIM_ALIASES[specifier];
    if (shim) return { path: shim };
    if (specifier.startsWith('node:') || NODE_BUILTINS.has(specifier)) return { external: specifier.startsWith('node:') ? specifier : `node:${specifier}` };
    if (specifier.startsWith('cloudflare:')) return undefined;
    const fromDir = importer ? dirname(importer) : '/';
    if (specifier.startsWith('.') || specifier.startsWith('/')) {
      const file = asFile(fs, resolveFrom(fromDir, specifier));
      return file ? { path: file } : undefined;
    }
    for (const alias of aliases) {
      for (const target of aliasTargets(alias, specifier)) {
        const file = asFile(fs, target);
        if (file) return { path: file };
      }
    }
    // A package the importer's own directories hold; failing that, for a file OUTSIDE the service (a linked sibling package, which
    // the runtime never installs: only the service is), the service's own dependencies — the one install tree the container has.
    const from = serviceRoot !== undefined && !isInside(serviceRoot, fromDir) ? [fromDir, serviceRoot] : [fromDir];
    for (const dir of from) {
      try {
        const resolved = resolveNodeModule(fs, specifier, dir, { conditions: CONDITIONS, isBuiltin: (name) => NODE_BUILTINS.has(name) });
        return 'builtin' in resolved ? { external: `node:${resolved.builtin}` } : { path: resolved.path };
      } catch {
        // error-logging: tried the next directory; the bundler reports `Cannot resolve "<specifier>" from <importer>` when none has it
      }
    }
    return undefined;
  };
  return {
    resolve,
    load(path) {
      const virtual = generated[path] ?? SHIM_SOURCES[path];
      if (virtual !== undefined) return { contents: virtual, loader: 'js' };
      onRead?.(path);
      const contents = fs.readFile(path);
      if (contents === undefined) throw new Error(`Cannot read ${path}.`);
      const loader = LOADERS[/\.[^./]+$/.exec(path)?.[0] ?? ''];
      if (!loader) throw new Error(`The workers runtime cannot bundle ${path}: no loader for its extension.`);
      return { contents, loader };
    },
  };
}

export interface BundleWorkerOptions {
  fs: VirtualFileSystem;
  bundler: Bundler;
  /** The generated entry module: imports the Worker's `main` and starts the server. */
  entrySource: string;
  tsconfig?: string;
  outDir: string;
  /** Told of each module left out of the bundle (unparseableModules.ts), for the service's log. */
  onWarning?(message: string): void;
  /** A project path as the process that runs the bundle sees it (default: unchanged): where a module left out of the bundle is imported from. */
  inProcess?(path: string): string;
  /** Told of each project file the bundle reads (the tsconfig and every module bundled): what a kept bundle is checked against (preparedBundles.ts). */
  onRead?(path: string): void;
  /** Told of each output file written (the bundle and anything beside it): what a stored bundle restores (bundleStore.ts). */
  onWrite?(path: string): void;
}

/**
 * The Worker bundle each engine is running (or the last it ran): one at a time per engine. esbuild-wasm is one single-threaded
 * engine, so two bundles at once finish no sooner than one after the other; and one bundle's question about a module
 * (unparseableModules.ts: a transform that may kill the engine) would kill the other's build mid-way, a crash that bundle
 * cannot tell from one of its own.
 */
const running = new WeakMap<Bundler, Promise<unknown>>();

/** Bundle `entrySource`, write every output file under `outDir`; the path of the entry's bundle. Bundles on one engine run one after another. */
export function bundleWorker(options: BundleWorkerOptions): Promise<string> {
  const turn = (running.get(options.bundler) ?? Promise.resolve()).then(() => bundleNow(options));
  running.set(options.bundler, turn.catch(() => undefined)); // the next bundle waits for this one, not its outcome (which is its caller's)
  return turn;
}

async function bundleNow(options: BundleWorkerOptions): Promise<string> {
  const entry = `${SHIM_ROOT}/entry.js`;
  if (options.tsconfig) options.onRead?.(options.tsconfig);
  const host = createWorkerHost(options.fs, options.tsconfig, { [entry]: options.entrySource }, options.onRead);
  const output = await bundleLeavingOutUnparseable({ fs: options.fs, bundler: options.bundler, onWarning: options.onWarning, inProcess: options.inProcess }, host, (guarded) =>
    options.bundler.bundle({ entryPoints: [entry], host: guarded, define: {}, jsx: { runtime: 'automatic', importSource: 'react' }, minify: false, splitting: false }));
  const js = output.entries[entry]?.js;
  if (!js) throw new Error('The bundler produced no output for the Worker.');
  for (const file of output.files) {
    const target = resolveFrom(options.outDir, file.path);
    options.fs.mkdir(dirname(target));
    options.fs.writeFile(target, file.contents);
    options.onWrite?.(target);
  }
  return resolveFrom(options.outDir, js);
}
