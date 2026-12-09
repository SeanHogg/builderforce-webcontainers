/**
 * The module system: Node's `Module` with `_load`, `_resolveFilename`,
 * `_extensions`, `_compile` and `require.cache` — the hooks tools monkeypatch
 * (module-alias, pirates, require-in-the-middle) are real and are what
 * `require` goes through.
 *
 * Every file runs inside the CommonJS wrapper; ES modules are rewritten to it
 * first (esm.ts). The wrapper also receives this process's globals (`process`,
 * `Buffer`, timers, `console`…) as parameters, so several runtimes can share
 * one JS realm (tests, the in-process kernel) without touching `globalThis`.
 */
import { createAsyncLowering } from './asyncLowering.js';
import { nativeAddonErrorFor } from '../installer/nativeAddons.js';
import type { VirtualFileSystem } from '../vfs.js';
import { dirname, extname, join } from '../paths.js';
import { esmToCjs, ESM_MARK, hasModuleSyntax, mayBeEsm, rewriteDynamicImports, WAIT_FOR_IMPORTS } from './esm.js';
import { createEsmRuntime } from './esmRuntime.js';
import { modulePatches, moduleReplacements, type ModulePatchRegistry, type ModuleReplacementRegistry } from './modulePatches.js';
import { findPackageScope, IMPORT_CONDITIONS, nodeModulePaths, REQUIRE_CONDITIONS, resolveMap, resolveNodeModule, type Resolution } from './resolve.js';

export interface LoaderOptions {
  fs: VirtualFileSystem;
  isBuiltin(name: string): boolean;
  /** A builtin's exports (`fs`, `path`…). `module` is answered by the loader itself. */
  builtin(name: string): unknown;
  /** Injected into every module's wrapper by name. */
  globals: Record<string, unknown>;
  /** Where processes share a realm: a `with` scope for module code, so names set on the process's `globalThis` resolve bare. */
  scope?: object;
  /** Whether the host can run a child synchronously (handed to module patches). */
  syncSpawn?: boolean;
  /** Patches applied to a package's main entry on first load. Defaults to the runtime's registry. */
  patches?: ModulePatchRegistry;
  /** Packages whose main entry the runtime answers itself (a native addon). Defaults to the runtime's registry. */
  replacements?: ModuleReplacementRegistry;
}

export interface NodeModule {
  id: string;
  filename: string;
  path: string;
  exports: any;
  loaded: boolean;
  parent: NodeModule | null | undefined;
  children: NodeModule[];
  paths: string[];
  require(id: string): any;
  /** Top-level-await modules: settles when evaluation finishes. */
  __tla?: Promise<unknown>;
}

/** How a module's wrapper function is declared: CommonJS, an ES module (generator), or one with top-level await. */
type Kind = 'plain' | 'generator' | 'async';

function stripShebang(source: string): string {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  return text.startsWith('#!') ? '//' + text.slice(2) : text;
}

export function createModuleSystem(options: LoaderOptions) {
  const { fs } = options;
  const cache: Record<string, NodeModule> = Object.create(null);
  const interop = new WeakMap<object, object>();
  const globalNames = Object.keys(options.globals);
  const globalValues = globalNames.map((n) => options.globals[n]);
  let main: NodeModule | undefined;
  // Opt-in (BFWC_ASYNC_CONTEXT_LOWERING, or the older BFWC_ASYNC_CONTEXT_SWC): the guest SWC or @babel/standalone package named by the process's env is resolved from its cwd, as its own `require` would.
  const proc = () => options.globals.process as { env?: Record<string, string | undefined>; cwd?(): string } | undefined;
  const asyncLowering = createAsyncLowering({
    env: () => proc()?.env,
    cwd: () => proc()?.cwd?.() ?? '/',
    load: (name, cwd) => Module.createRequire(join(cwd, '__bfwc_async_lowering.js'))(name),
  });

  function isEsmFile(filename: string, source: string): boolean {
    const ext = extname(filename);
    if (ext === '.mjs') return true;
    if (ext === '.cjs') return false;
    if (findPackageScope(fs, dirname(filename))?.pkg.type === 'module') return true;
    // Node 22 "detect-module": ambiguous .js with import/export syntax is ESM.
    return mayBeEsm(source) && hasModuleSyntax(source);
  }

  /** What `import` sees of a module: an ES module's own namespace, or `{ default: module.exports, ...named }`. */
  function namespaceOf(exports: any): any {
    if (exports && exports[ESM_MARK]) return exports;
    if ((typeof exports !== 'object' && typeof exports !== 'function') || exports === null) return { default: exports };
    let ns = interop.get(exports);
    if (!ns) {
      ns = Object.create(null) as object;
      for (const key of Object.keys(exports)) if (key !== 'default') Object.defineProperty(ns, key, { enumerable: true, get: () => exports[key] });
      Object.defineProperty(ns, 'default', { enumerable: true, value: exports });
      interop.set(exports, ns);
    }
    return ns;
  }

  /** The extensions the resolver probes: the live `Module._extensions` keys, in insertion order. */
  const probeExtensions = (): string[] => Object.keys(Module._extensions);

  class Module implements NodeModule {
    static _cache = cache;
    static _pathCache = Object.create(null);
    static builtinModules: string[] = [];
    static globalPaths = ['/usr/local/lib/node'];
    static Module = Module;
    static _extensions: Record<string, (module: Module, filename: string) => void> = {
      '.js'(module, filename) {
        const source = fs.readText(filename) ?? '';
        if (isEsmFile(filename, source)) module._compile(esmToCjs(asyncLowering.lower(stripShebang(source), filename, true)), filename, true);
        else module._compile(source, filename);
      },
      // The key order is the resolver's probe order (it reads these keys live, so a hook that
      // registers `.ts` makes `require('./x')` find `x.ts`); it matches `DEFAULT_EXTENSIONS`.
      '.json'(module, filename) {
        try {
          module.exports = JSON.parse(stripShebang(fs.readText(filename) ?? ''));
        } catch (error) {
          (error as Error).message = `${filename}: ${(error as Error).message}`;
          throw error;
        }
      },
      '.cjs'(module, filename) {
        module._compile(fs.readText(filename) ?? '', filename);
      },
      '.mjs'(module, filename) {
        module._compile(esmToCjs(asyncLowering.lower(stripShebang(fs.readText(filename) ?? ''), filename, true)), filename, true);
      },
      '.node'(_module, filename) {
        throw nativeAddonErrorFor(filename);
      },
    };

    id: string;
    filename: string;
    path: string;
    exports: any = {};
    loaded = false;
    children: NodeModule[] = [];
    paths: string[];
    __tla?: Promise<unknown>;

    constructor(id = '', public parent: NodeModule | null | undefined = undefined) {
      this.id = id;
      this.filename = id;
      this.path = dirname(id || '/');
      this.paths = nodeModulePaths(this.path);
      parent?.children.push(this);
    }

    static _resolveFilename(request: string, parent?: NodeModule, _isMain?: boolean, opts?: { paths?: string[]; conditions?: readonly string[] }): string {
      const fromDir = parent?.filename ? dirname(parent.filename) : (options.globals.process as { cwd(): string } | undefined)?.cwd() ?? '/';
      const resolution = resolveNodeModule(fs, request, fromDir, {
        conditions: opts?.conditions ?? REQUIRE_CONDITIONS,
        isBuiltin: options.isBuiltin,
        from: parent?.filename,
        paths: opts?.paths,
        extensions: probeExtensions,
      });
      return 'builtin' in resolution ? `node:${resolution.builtin}` : resolution.path;
    }

    static _load(request: string, parent?: NodeModule, isMain = false): any {
      const filename = Module._resolveFilename(request, parent, isMain);
      return loadResolved(filename, parent, isMain).exports;
    }

    static _nodeModulePaths = nodeModulePaths;
    static isBuiltin = (name: string) => options.isBuiltin(name.replace(/^node:/, ''));
    static createRequire = (filename: string | URL) => {
      const path = typeof filename === 'string' ? filename.replace(/^file:\/\//, '') : decodeURIComponent(filename.pathname);
      return makeRequire(new Module(path.endsWith('/') ? path + '__entry.js' : path));
    };
    static wrap = (source: string) => `(function (exports, require, module, __filename, __dirname) { ${source}\n});`;
    static wrapper = ['(function (exports, require, module, __filename, __dirname) { ', '\n});'];
    static syncBuiltinESMExports = () => undefined;
    static register = () => undefined;
    static findSourceMap = () => undefined;
    static runMain = () => undefined;

    require(id: string): any {
      if (typeof id !== 'string' || !id) throw new TypeError('The "id" argument must be a non-empty string');
      return Module._load(id, this, false);
    }

    _compile(content: string, filename: string, esm = false): unknown {
      const require = makeRequire(this);
      const dir = dirname(filename);
      const cjsNames = ['exports', 'require', 'module', '__filename', '__dirname'];
      const cjsValues: unknown[] = [this.exports, require, this, filename, dir];
      // Before the dynamic-import rewrite and before any wrapper, so the compiler sees the author's own syntax (an ES module was lowered by its handler).
      const original = esm ? content : asyncLowering.lower(stripShebang(content), filename, false);
      let source = original;
      let helperNames: string[] = [];
      let helperValues: unknown[] = [];
      if (esm) {
        helperNames = ['__bfwc_exports', '__bfwc_import', '__bfwc_dynamic', '__bfwc_meta', '__bfwc_esm', '__bfwc_star', '__bfwc_get', '__bfwc_pending', '__bfwc_ready', '__bfwc_snap'];
        helperValues = [this.exports, ...esmHelpers(this, filename)];
      } else if ((source = rewriteDynamicImports(original)) !== original) {
        helperNames = ['__bfwc_dynamic'];
        helperValues = [esmHelpers(this, filename)[1]];
      }
      const tail = `\n//# sourceURL=${encodeURI('file://' + filename)}`;
      const codeFor = (kind: Kind) => stripShebang(kind === 'async' ? source.replace(WAIT_FOR_IMPORTS, WAIT_FOR_IMPORTS.replace('yield', 'await')) : source) + tail;
      // The process's globals are an OUTER scope, as real globals are, so module code may
      // shadow them (`const process = require('process')`, `import { Buffer } from 'node:buffer'`).
      // An ES module may also declare the CommonJS names itself (`const require =
      // createRequire(import.meta.url)`, `const __filename = fileURLToPath(…)`), so for it
      // those sit in the outer scope too and only the rewrite's own helpers are parameters.
      // The module's body starts on the wrapper's line, so stack line numbers hold.
      const [outerNames, outerValues, innerNames, innerValues] = esm
        ? [[...globalNames, ...cjsNames], [...globalValues, ...cjsValues], helperNames, helperValues]
        : [globalNames, globalValues, [...cjsNames, ...helperNames], [...cjsValues, ...helperValues]];
      const wrapped = (kind: Kind) => {
        const body = `return ${kind === 'async' ? 'async ' : ''}function${kind === 'generator' ? '*' : ''} (${innerNames.join(', ')}) {${codeFor(kind)}\n}`;
        // The `with` sits outside the globals' parameters, so those (and the module's own
        // declarations) still win; it only answers names set on `globalThis` since.
        const fn = options.scope
          ? new Function('__bfwc_scope', `with (__bfwc_scope) { return function (${outerNames.join(', ')}) { ${body} }; }`)(options.scope)(...outerValues)
          : new Function(...outerNames, body)(...outerValues);
        return fn as (...args: unknown[]) => unknown;
      };
      // An ES module runs as a generator: its body waits (`yield`) for imports still in top-level
      // await, in the one scope its exports close over. One with a top-level await of its own is
      // an async function instead (`await`). A module that throws while it runs throws from here.
      let kind: Kind = esm ? 'generator' : 'plain';
      let fn: (...args: unknown[]) => unknown;
      try {
        fn = wrapped(kind);
      } catch (error) {
        // Top-level await reads as a syntax error in a plain function, and V8 names the
        // token after `await` (`Unexpected identifier '__bfwc_dynamic'`), not `await` itself.
        let retried: ((...args: unknown[]) => unknown) | undefined;
        if (esm && error instanceof SyntaxError && /\bawait\b/.test(source)) {
          try {
            retried = wrapped('async');
          } catch {
            // not top-level await after all: report the first error
          }
        }
        if (!retried) {
          if (error instanceof Error) error.message = `${filename}: ${error.message}`;
          throw error;
        }
        fn = retried;
        kind = 'async';
      }
      const started = fn.apply(this.exports, innerValues);
      let result: unknown = started;
      if (kind === 'generator') {
        const body = started as Generator<Promise<unknown>>;
        const step = (): unknown => {
          const next = body.next();
          return next.done ? undefined : next.value.then(step);
        };
        result = step();
      }
      if (result instanceof Promise) this.__tla = result;
      return result;
    }
  }

  /** Load what an ES module imports, as `import` and `import()` do. */
  function importLoader(module: Module) {
    return (rawSpecifier: string): { exports: any; __tla?: Promise<unknown> } => {
      // `import()` takes file URLs (`import(pathToFileURL(configPath).href)`); `require` does not.
      const specifier = rawSpecifier.startsWith('file:') ? decodeURIComponent(new URL(rawSpecifier).pathname) : rawSpecifier;
      let target: string;
      try {
        target = Module._resolveFilename(specifier, module, false, { conditions: REQUIRE_CONDITIONS });
      } catch (error) {
        // Prefer a package's CommonJS build (no transform, no binding snapshots);
        // ESM-only packages resolve through the "import" condition instead.
        if ((error as { code?: string }).code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
        target = Module._resolveFilename(specifier, module, false, { conditions: IMPORT_CONDITIONS });
      }
      return loadResolved(target, module, false);
    };
  }

  function esmHelpers(module: Module, filename: string): unknown[] {
    const meta = {
      url: 'file://' + filename,
      filename,
      dirname: dirname(filename),
      resolve: (specifier: string) => {
        const target = Module._resolveFilename(specifier, module, false, { conditions: IMPORT_CONDITIONS });
        return target.startsWith('node:') ? target : 'file://' + target;
      },
    };
    return createEsmRuntime({ load: importLoader(module), namespaceOf, meta });
  }


  function loadResolved(filename: string, parent: NodeModule | undefined, isMain: boolean): { exports: any } {
    if (filename.startsWith('node:')) {
      const name = filename.slice(5);
      return { exports: name === 'module' ? Module : options.builtin(name) };
    }
    const cached = cache[filename];
    if (cached) {
      if (parent && !parent.children.includes(cached)) parent.children.push(cached);
      return cached;
    }
    const module = new Module(filename, parent ?? null);
    if (isMain) {
      main = module;
      module.id = '.';
    }
    cache[filename] = module;
    if (!replacePackageMain(module, filename)) {
      try {
        const handler = Module._extensions[extname(filename)] ?? Module._extensions['.js']!;
        handler(module, filename);
      } catch (error) {
        delete cache[filename];
        throw error;
      }
      patchPackageMain(module, filename);
    }
    module.loaded = true;
    return module;
  }

  /**
   * The registered package `filename` is the MAIN entry of, if any. The name comes from the path (`…/node_modules/<name>/…`,
   * `@scope/name` too), so a file outside any registered package returns before any package.json is read.
   */
  function registeredMainOf(filename: string, registry: { has(name: string): boolean; size: number }): string | undefined {
    if (!registry.size) return undefined;
    const lastNodeModules = filename.lastIndexOf('/node_modules/');
    if (lastNodeModules < 0) return undefined;
    const segments = filename.slice(lastNodeModules + '/node_modules/'.length).split('/');
    const name = segments[0]!.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]!;
    if (!registry.has(name)) return undefined;
    const root = filename.slice(0, lastNodeModules + '/node_modules/'.length) + name;
    const pkg = findPackageScope(fs, root)?.pkg;
    if (!pkg) return undefined;
    // The main entry is `exports["."]` (require condition) when the package declares exports, else the directory's `main`.
    const exported = pkg.exports !== undefined && pkg.exports !== null ? resolveMap(pkg.exports, '.', REQUIRE_CONDITIONS) : undefined;
    if (typeof exported === 'string') return join(root, exported) === filename ? name : undefined;
    try {
      const main = resolveNodeModule(fs, root, '/', { conditions: REQUIRE_CONDITIONS, isBuiltin: options.isBuiltin, extensions: probeExtensions });
      return 'path' in main && main.path === filename ? name : undefined;
    } catch {
      return undefined;
    }
  }

  /** The one seam for module patches: a package's main entry gets its registered patch, once, as it first loads. */
  function patchPackageMain(module: Module, filename: string): void {
    const patches = options.patches ?? modulePatches;
    const name = registeredMainOf(filename, patches);
    if (name === undefined) return;
    module.exports = patches.get(name)!(module.exports, { packageName: name, syncSpawn: options.syncSpawn === true, env: (options.globals.process as { env?: Record<string, string | undefined> } | undefined)?.env ?? {} });
  }

  /** The seam for module replacements: a registered package's main entry is not run; the runtime's implementation is its exports. */
  function replacePackageMain(module: Module, filename: string): boolean {
    const replacements = options.replacements ?? moduleReplacements;
    const name = registeredMainOf(filename, replacements);
    if (name === undefined) return false;
    module.exports = replacements.get(name)!({ packageName: name, builtin: (builtin) => options.builtin(builtin) });
    return true;
  }

  function makeRequire(module: Module) {
    const require = ((id: string) => module.require(id)) as ((id: string) => any) & Record<string, any>;
    const resolve = (request: string, opts?: { paths?: string[] }) => {
      const target = Module._resolveFilename(request, module, false, opts);
      return target.startsWith('node:') && !request.startsWith('node:') ? request : target;
    };
    resolve.paths = (request: string) => (options.isBuiltin(request) ? null : nodeModulePaths(module.path));
    require.resolve = resolve;
    require.cache = cache;
    require.extensions = Module._extensions;
    Object.defineProperty(require, 'main', { get: () => main, enumerable: true });
    return require;
  }

  return {
    Module,
    cache,
    /** Run `filename` as the main module. */
    runMain(filename: string): NodeModule {
      return loadResolved(filename, undefined, true) as NodeModule;
    },
    get main() {
      return main;
    },
    createRequire: Module.createRequire,
    /**
     * `import(specifier)` from code that is not a module of its own (a `Function` body: Vite 4's config loader):
     * through this module system, as a module's `import()` is, never the host's. A file URL or absolute path loads
     * as itself; anything else resolves from the process's working directory.
     */
    importDynamic(specifier: string): Promise<unknown> {
      const anchor = new Module(join(proc()?.cwd?.() ?? '/', '[eval]'));
      return (esmHelpers(anchor, anchor.filename)[1] as (specifier: string) => Promise<unknown>)(specifier);
    },
    resolve(request: string, fromDir: string): Resolution {
      return resolveNodeModule(fs, request, fromDir, { conditions: REQUIRE_CONDITIONS, isBuiltin: options.isBuiltin, extensions: probeExtensions });
    },
  };
}

export type ModuleSystem = ReturnType<typeof createModuleSystem>;
