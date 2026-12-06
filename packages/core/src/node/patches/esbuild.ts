/**
 * `esbuild` / `esbuild-wasm` under this runtime.
 *
 * esbuild's `transformSync` / `buildSync` block on a `worker_threads` Worker (a
 * transferred MessagePort, `Atomics.wait`, `receiveMessageOnPort`), which can
 * never work here; every runtime process therefore defaults
 * `ESBUILD_WORKER_THREADS=0` (see `runtime.ts`), which makes esbuild use a
 * synchronous child process (`execFileSync`) instead.
 *
 * - Host can spawn synchronously (cross-origin isolated): the real esbuild is
 *   left as it is, so `transformSync` and `buildSync` keep exact semantics.
 * - Host cannot: `transformSync` runs in-process through the sync transform port
 *   (sucrase), and `buildSync` throws `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`
 *   naming the async `build()`.
 *
 * Async `transform`, `build` and `context` are never touched.
 *
 * Differences of the sucrase-backed `transformSync` from esbuild: no type-aware
 * lowering, no `target` downleveling, `define` replaces identifier and member
 * chains in code only (never strings, comments, keys or patterns) and not
 * through scope analysis, and `minify`, `treeShaking`, `keepNames`, `platform`,
 * `tsconfigRaw`, `legalComments` and `mangleProps` are ignored.
 */
import { SyncTransformError, transformSync as syncTransform, withInlineSourceMap, type SyncLoader, type SyncTransformOptions } from '../syncTransform.js';
import type { ModulePatch, ModulePatchContext } from '../modulePatches.js';
import { rewriteIdentifierChains } from './rewriteIdentifiers.js';

interface EsbuildTransformOptions {
  loader?: string;
  format?: string;
  sourcefile?: string;
  sourcemap?: boolean | string;
  jsx?: string;
  jsxFactory?: string;
  jsxFragment?: string;
  banner?: string;
  footer?: string;
  define?: Record<string, string>;
}

interface EsbuildWarning {
  id: string;
  pluginName: string;
  text: string;
  location: null;
  notes: never[];
  detail: undefined;
}

const SOURCE_LOADERS: readonly string[] = ['ts', 'tsx', 'js', 'jsx'];
const EXTENSION_LOADERS: Record<string, SyncLoader> = { '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.jsx': 'jsx' };

function loaderFor(options: EsbuildTransformOptions): SyncLoader | 'json' | 'text' {
  const given = options.loader;
  if (given && SOURCE_LOADERS.includes(given)) return given as SyncLoader;
  if (given === 'json' || given === 'text') return given;
  const dot = options.sourcefile ? options.sourcefile.lastIndexOf('.') : -1;
  return (dot >= 0 && EXTENSION_LOADERS[options.sourcefile!.slice(dot)]) || 'js';
}

/**
 * Replace each `define` key (an identifier or dotted chain) in code, then, for a
 * cjs output, every remaining `import.meta` with `{}` (as esbuild does, with a warning).
 */
function rewriteCode(code: string, define: Record<string, string>, cjs: boolean, warnings: EsbuildWarning[]): string {
  const keys = Object.keys(define).sort((a, b) => b.length - a.length);
  if (!keys.length && !cjs) return code;
  let warned = false;
  return rewriteIdentifierChains(code, ({ chain }) => {
    const key = keys.find((k) => chain === k || chain.startsWith(k + '.'));
    // An object-literal value is parenthesised so it stays an expression at a statement start (`({}).hot?.accept()`).
    if (key !== undefined) return { length: key.length, text: String(define[key]).trimStart().startsWith('{') ? `(${define[key]})` : String(define[key]) };
    if (cjs && (chain === 'import.meta' || chain.startsWith('import.meta.'))) {
      if (!warned) {
        warned = true;
        warnings.push(warning('"import.meta" is not available with the "cjs" output format and will be empty'));
      }
      return { length: 'import.meta'.length, text: '({})' };
    }
    return undefined;
  });
}

const warning = (text: string): EsbuildWarning => ({ id: '', pluginName: '', text, location: null, notes: [], detail: undefined });

/** Shift a source map JSON down by `lines` generated lines (a prepended banner). */
function shiftMap(mapJson: string, lines: number): string {
  if (!mapJson || !lines) return mapJson;
  const map = JSON.parse(mapJson) as { mappings: string };
  map.mappings = ';'.repeat(lines) + map.mappings;
  return JSON.stringify(map);
}

function unavailable(api: string): Error {
  return Object.assign(new Error(`esbuild.${api}() needs a synchronous child process, which this host cannot run (it is not cross-origin isolated). Use the async esbuild.build() / esbuild.transform() instead.`), {
    code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
  });
}

export function esbuildTransformSync(input: string | Uint8Array, options: EsbuildTransformOptions = {}) {
  const source = typeof input === 'string' ? input : new TextDecoder().decode(input);
  const loader = loaderFor(options);
  const cjs = options.format === 'cjs';
  const file = options.sourcefile ?? '<stdin>';
  const mode = options.sourcemap === true ? 'external' : options.sourcemap || undefined;
  const warnings: EsbuildWarning[] = [];
  let code: string;
  let map = '';
  if (loader === 'json') {
    code = cjs ? `module.exports = ${source};\n` : `export default ${source};\n`;
  } else if (loader === 'text') {
    code = `${cjs ? 'module.exports =' : 'export default'} ${JSON.stringify(source)};\n`;
  } else {
    const asked: SyncTransformOptions = {
      loader,
      format: cjs ? 'cjs' : 'esm',
      sourcefile: options.sourcefile,
      jsx: options.jsx === 'preserve' || options.jsx === 'automatic' ? options.jsx : 'transform',
      jsxFactory: options.jsxFactory,
      jsxFragment: options.jsxFragment,
      // The map is always a separate output: it is inlined last, so no rewrite below can touch its base64.
      sourcemap: !!mode,
    };
    try {
      ({ code, map } = syncTransform(source, asked));
    } catch (error) {
      if (error instanceof SyncTransformError) throw error;
      throw new SyncTransformError(String((error as Error).message ?? error), file);
    }
  }
  // Preserved JSX is not yet JavaScript a token scan can follow, so `define` is skipped for it (with a warning).
  const preserved = options.jsx === 'preserve' && (loader === 'tsx' || loader === 'jsx');
  if (preserved && Object.keys(options.define ?? {}).length) warnings.push(warning('"define" is not applied to the output when "jsx" is "preserve"'));
  code = rewriteCode(code, preserved ? {} : (options.define ?? {}), cjs, warnings);
  if (options.banner) {
    code = `${options.banner}\n${code}`;
    map = shiftMap(map, options.banner.split('\n').length);
  }
  if (options.footer) code = `${code}${code.endsWith('\n') ? '' : '\n'}${options.footer}`;
  if (map && (mode === 'inline' || mode === 'both')) code = withInlineSourceMap(code, map);
  if (mode === 'inline') map = '';
  return { code, map, warnings, mangleCache: undefined, legalComments: undefined };
}

/** The `ModulePatch` registered for `esbuild` and `esbuild-wasm`. */
export const esbuildPatch: ModulePatch = (exports: any, ctx: ModulePatchContext) => {
  // A sync-spawn host runs the real service over `execFileSync` (the runtime defaults ESBUILD_WORKER_THREADS=0): exact
  // semantics. A user who set it to anything else gets the worker path, which can never work here, so not this branch.
  if (ctx.syncSpawn && (ctx.env.ESBUILD_WORKER_THREADS ?? '0') === '0') return exports;
  const replace = (target: any) => ({
    ...target,
    transformSync: esbuildTransformSync,
    buildSync: () => {
      throw unavailable('buildSync');
    },
  });
  const patched = replace(exports);
  if (exports && typeof exports.default === 'object' && exports.default) patched.default = replace(exports.default);
  return patched;
};
