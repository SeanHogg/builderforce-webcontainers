/**
 * Bundle a Worker with the host's esbuild-wasm, so it can run in the Node
 * runtime without workerd: ESM, the `workerd`/`worker` package conditions,
 * tsconfig `paths`, and the platform modules (`cloudflare:workers`,
 * `@cloudflare/containers`) swapped for the shims in `shims/`. Node built-ins stay
 * external, for the runtime to provide. The output is written under `outDir` in
 * the VFS.
 */
import { IMPORT_CONDITIONS, dirname, resolveFrom, resolveNodeModule, type Bundler, type BundleHost, type BundleResolution, type VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { SHIM_ALIASES, SHIM_ROOT, SHIM_SOURCES } from './shims/index.js';

const CONDITIONS = ['workerd', 'worker', 'browser', ...IMPORT_CONDITIONS.filter((condition) => condition !== 'node')];
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs', '.json'];
const LOADERS: Readonly<Record<string, 'ts' | 'tsx' | 'js' | 'json' | 'text'>> = { '.ts': 'ts', '.mts': 'ts', '.tsx': 'tsx', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.json': 'json', '.txt': 'text', '.html': 'text', '.sql': 'text' };
/** Built-ins a Worker with `nodejs_compat` imports bare; each is the Node runtime's to provide. */
const NODE_BUILTINS = new Set(['assert', 'async_hooks', 'buffer', 'crypto', 'events', 'fs', 'http', 'https', 'net', 'os', 'path', 'perf_hooks', 'process', 'querystring', 'stream', 'string_decoder', 'timers', 'tls', 'url', 'util', 'zlib']);

interface PathAlias {
  prefix: string;
  wildcard: boolean;
  targets: string[];
}

/** JSONC (comments, trailing commas) parsed; a `//` inside a string is left alone. */
function jsonc(source: string): unknown {
  const stripped = source.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match) => (match.startsWith('"') ? match : ''));
  return JSON.parse(stripped.replace(/,(\s*[}\]])/g, '$1'));
}

/** tsconfig `compilerOptions.paths`, longest prefix first, each target made absolute against `baseUrl` (or the tsconfig's directory); type-only targets (`.d.ts`) are skipped. */
function pathAliases(fs: VirtualFileSystem, tsconfig: string | undefined): PathAlias[] {
  const source = tsconfig ? fs.readText(tsconfig) : undefined;
  if (!tsconfig || !source) return [];
  const options = (jsonc(source) as { compilerOptions?: { paths?: Record<string, unknown>; baseUrl?: string } }).compilerOptions ?? {};
  const base = resolveFrom(dirname(tsconfig), options.baseUrl ?? '.');
  const aliases = Object.entries(options.paths ?? {}).map(([pattern, targets]): PathAlias => {
    const wildcard = pattern.endsWith('*');
    const list = (Array.isArray(targets) ? targets : []).filter((target): target is string => typeof target === 'string' && !/\.d\.[cm]?ts$/.test(target));
    return { prefix: wildcard ? pattern.slice(0, -1) : pattern, wildcard, targets: list.map((target) => resolveFrom(base, wildcard ? target.replace(/\*$/, '') : target)) };
  });
  return aliases.sort((a, b) => b.prefix.length - a.prefix.length);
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

function createWorkerHost(fs: VirtualFileSystem, tsconfig: string | undefined, generated: Readonly<Record<string, string>>): BundleHost {
  const aliases = pathAliases(fs, tsconfig);
  const resolve = (specifier: string, importer: string | undefined): BundleResolution | undefined => {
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
      if (alias.wildcard ? !specifier.startsWith(alias.prefix) : specifier !== alias.prefix) continue;
      for (const target of alias.targets) {
        const file = asFile(fs, alias.wildcard ? target + specifier.slice(alias.prefix.length) : target);
        if (file) return { path: file };
      }
    }
    try {
      const resolved = resolveNodeModule(fs, specifier, fromDir, { conditions: CONDITIONS, isBuiltin: (name) => NODE_BUILTINS.has(name) });
      return 'builtin' in resolved ? { external: `node:${resolved.builtin}` } : { path: resolved.path };
    } catch {
      return undefined; // error-logging: the bundler reports `Cannot resolve "<specifier>" from <importer>`
    }
  };
  return {
    resolve,
    load(path) {
      const virtual = generated[path] ?? SHIM_SOURCES[path];
      if (virtual !== undefined) return { contents: virtual, loader: 'js' };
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
}

/** Bundle `entrySource`, write every output file under `outDir`; the path of the entry's bundle. */
export async function bundleWorker(options: BundleWorkerOptions): Promise<string> {
  const entry = `${SHIM_ROOT}/entry.js`;
  const host = createWorkerHost(options.fs, options.tsconfig, { [entry]: options.entrySource });
  const output = await options.bundler.bundle({ entryPoints: [entry], host, define: {}, jsx: { runtime: 'automatic', importSource: 'react' }, minify: false });
  const js = output.entries[entry]?.js;
  if (!js) throw new Error('The bundler produced no output for the Worker.');
  for (const file of output.files) {
    const target = resolveFrom(options.outDir, file.path);
    options.fs.mkdir(dirname(target));
    options.fs.writeFile(target, file.contents);
  }
  return resolveFrom(options.outDir, js);
}
