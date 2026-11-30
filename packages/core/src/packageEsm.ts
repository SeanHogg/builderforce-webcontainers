import type { BundleHost, BundleLoad, Bundler } from './bundler.js';
import type { VirtualFileSystem } from './vfs.js';
import { parse } from 'es-module-lexer';
import { commonJsExportNames, foldNodeEnv, wrapCommonJs } from './cjsInterop.js';
import { esmReady, hasModuleSyntax, mayBeEsm } from './node/esm.js';
import { findPackageScope, resolveNodeModule } from './node/resolve.js';
import { dirname, extname, join } from './paths.js';
import { isBareSpecifier, splitPackageSpecifier } from './resolve.js';

/**
 * One installed package, as ONE ES module a browser can `import` from a URL: the
 * package's own files are bundled (CommonJS wrapped by `cjsInterop`, `exports`
 * conditions picked like a bundler would), every OTHER package it imports stays an
 * import of the URL `importUrl` gives, so the browser's module graph shares one copy
 * of each. The server in `packageProxy/` runs this over an unpacked npm tarball.
 */
export interface PackageEsmRequest {
  /** Holds the unpacked package at `/node_modules/<name>/` (`unpackTarball`). */
  fs: VirtualFileSystem;
  name: string;
  /** `''` or `/client`, as in a bare import of `name + subpath`. */
  subpath: string;
  /** Development builds (`NODE_ENV=development`, unminified) or production ones. */
  dev: boolean;
  bundler: Bundler;
  /** The URL another package is imported from: `/react@18.3.1/client` (the server adds its query). */
  importUrl(name: string, subpath: string): string;
  /** Told when the NODE_ENV fold could not be done (no compiler, or an output it cannot read). Default `console.warn`. */
  warn?: (message: string) => void;
  /** Names Node provides (`fs`, `path`); they stay bare imports. */
  isBuiltin(name: string): boolean;
}

/** Whether the ES module `source` (a `packageToEsm` result) exports a default, by the module lexer. */
export async function hasDefaultExport(source: string): Promise<boolean> {
  await esmReady;
  return parse(source)[1].some((entry) => entry.n === 'default');
}

export class PackageEsmError extends Error {
  constructor(
    readonly code: 'unresolved' | 'unsupported-file' | 'code-splitting' | 'no-output',
    message: string,
  ) {
    super(message);
    this.name = 'PackageEsmError';
  }
}

/** Tried in order: how a bundler resolves `exports` for a browser, then the `require` fallback CommonJS-only packages need. */
const conditionSets = (dev: boolean) => [
  ['browser', 'module', 'import', dev ? 'development' : 'production', 'default'],
  ['browser', 'module', 'import', 'require', dev ? 'development' : 'production', 'default'],
];

export async function packageToEsm(request: PackageEsmRequest): Promise<string> {
  await esmReady;
  const { fs, name, dev } = request;
  const packageDir = `/node_modules/${name}`;

  const resolveFile = (specifier: string, fromDir: string): string | undefined => {
    for (const conditions of conditionSets(dev)) {
      try {
        const hit = resolveNodeModule(fs, specifier, fromDir, { conditions, isBuiltin: request.isBuiltin });
        if ('path' in hit) return hit.path;
      } catch {
        // try the next condition set
      }
    }
    return undefined;
  };

  /** True for a file an ES module bundler reads as is; false for CommonJS. */
  const isEsm = (path: string, source: string): boolean => {
    const ext = extname(path);
    if (ext === '.mjs') return true;
    if (ext === '.cjs') return false;
    if (findPackageScope(fs, dirname(path))?.pkg.type === 'module') return true;
    return mayBeEsm(source) && hasModuleSyntax(source);
  };

  const entry = resolveEntry(request, resolveFile, packageDir);
  const entrySource = fs.readText(entry);
  if (entrySource === undefined) throw new PackageEsmError('unresolved', `${name}${request.subpath} has no entry file`);

  let failure: PackageEsmError | undefined;
  const host: BundleHost = {
    resolve(specifier, importer) {
      if (!importer) return { path: specifier };
      if (/^(https?:|data:|node:)/.test(specifier)) return { external: specifier };
      if (isBareSpecifier(specifier) && !specifier.startsWith('#')) {
        const { name: target, subpath } = splitPackageSpecifier(specifier);
        if (request.isBuiltin(target)) return { external: specifier };
        if (target !== name) return { external: request.importUrl(target, subpath) };
      }
      const path = resolveFile(specifier, dirname(importer));
      return path ? { path } : undefined;
    },
    async load(path): Promise<BundleLoad> {
      const ext = extname(path);
      const source = fs.readText(path);
      if (source === undefined) throw new PackageEsmError('unresolved', `${path} is not in the package`);
      if (ext === '.json') return { contents: source, loader: 'json' };
      if (ext !== '.js' && ext !== '.mjs' && ext !== '.cjs') {
        // The bundler reports a throwing `load` as its own error: keep ours to rethrow.
        failure = new PackageEsmError('unsupported-file', `${path.replace(packageDir, name)}: a package module cannot import a ${ext || 'extensionless'} file`);
        throw failure;
      }
      if (isEsm(path, source)) return { contents: source, loader: 'js' };
      // The branch `dev` does not take is gone before its `require`s are hoisted into imports (a production build's top-level throw must not run in dev).
      const cjs = await foldNodeEnv(source, dev ? 'development' : 'production', request.bundler.transformer, path, request.warn);
      const exportNames = path === entry ? commonJsExportNames(cjs, (spec) => readRelative(spec, path)) : [];
      return { contents: wrapCommonJs(cjs, { exportNames, indexedIds: true }), loader: 'js' };
    },
  };

  /** The source of a relative `require` target, for following `module.exports = require('./x')`. */
  const readRelative = (specifier: string, from: string): string | undefined => {
    if (!specifier.startsWith('.')) return undefined;
    const target = resolveFile(specifier, dirname(from));
    return target ? fs.readText(target) : undefined;
  };

  const output = await request.bundler
    .bundle({
      entryPoints: [entry],
      host,
      define: { 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production') },
      jsx: { runtime: 'automatic', importSource: 'react' },
      minify: !dev,
    })
    .catch((error: unknown) => {
      throw failure ?? error;
    });
  const js = output.files.filter((file) => file.path.endsWith('.js'));
  if (js.length > 1) throw new PackageEsmError('code-splitting', `${name}${request.subpath} uses dynamic import() of its own files, which one module URL cannot serve`);
  const main = output.entries[entry]?.js;
  const file = js.find((candidate) => candidate.path === main) ?? js[0];
  if (!file) throw new PackageEsmError('no-output', `bundling ${name}${request.subpath} produced no module`);
  return new TextDecoder().decode(file.contents);
}

/** The file `name + subpath` resolves to; a package without `exports` that names a `module` build uses it for its root. */
function resolveEntry(request: PackageEsmRequest, resolveFile: (specifier: string, fromDir: string) => string | undefined, packageDir: string): string {
  const { fs, name, subpath } = request;
  const manifest = readManifest(fs, packageDir);
  if (!subpath && manifest.exports === undefined && typeof manifest.module === 'string') {
    const module = resolveFile(`./${manifest.module.replace(/^\.\//, '')}`, packageDir);
    if (module) return module;
  }
  const entry = resolveFile(name + subpath, '/');
  if (!entry) throw new PackageEsmError('unresolved', `Cannot resolve ${name}${subpath}`);
  return entry;
}

function readManifest(fs: VirtualFileSystem, packageDir: string): { exports?: unknown; module?: unknown } {
  try {
    return JSON.parse(fs.readText(join(packageDir, 'package.json')) ?? '{}') as { exports?: unknown; module?: unknown };
  } catch {
    return {};
  }
}
