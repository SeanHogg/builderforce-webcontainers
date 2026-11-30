/**
 * Native addons cannot load in a browser. This is the one place that knows what
 * to do about them, as DATA (open/closed: another package is one more row):
 *
 * - `wasm`: a package that does the same job as WebAssembly (or plain JavaScript),
 *   installed UNDER THE ORIGINAL NAME by the resolver (`wasmBuilds.ts`), so code that
 *   requires `esbuild` gets `esbuild-wasm`. `anyVersion`: its releases do not
 *   track the original's, so the original's range is not applied to it.
 * - `alternative`: for a package with no drop-in, what to use instead; named in
 *   the error a program that needs the addon gets.
 *
 * Detection beyond the table: a package that ships a `binding.gyp` or a `.node` file.
 */
export interface NativeEntry {
  wasm?: { name: string; anyVersion?: boolean };
  alternative?: string;
}

export const NATIVE_PACKAGES: Readonly<Record<string, NativeEntry>> = {
  esbuild: { wasm: { name: 'esbuild-wasm' } },
  rollup: { wasm: { name: '@rollup/wasm-node' } },
  '@swc/core': { wasm: { name: '@swc/wasm' } },
  bcrypt: { wasm: { name: 'bcryptjs', anyVersion: true } },
  'node-sass': { wasm: { name: 'sass', anyVersion: true } },
  sharp: { alternative: 'OffscreenCanvas / createImageBitmap in the browser, or the pure-JavaScript `jimp`' },
  'better-sqlite3': { alternative: 'a WebAssembly SQLite (`sql.js`, `@sqlite.org/sqlite-wasm`), or the runtime\'s database service' },
  sqlite3: { alternative: 'a WebAssembly SQLite (`sql.js`, `@sqlite.org/sqlite-wasm`), or the runtime\'s database service' },
  canvas: { alternative: 'OffscreenCanvas in the browser, or the pure-JavaScript `pureimage`' },
  argon2: { alternative: 'the WebAssembly `hash-wasm`' },
};

export type NativeReason = 'known-native' | 'binding.gyp' | 'addon-file';

/** The entry for a package asked for by `name`, if it is a known native one. */
export const nativeEntryOf = (name: string): NativeEntry | undefined => Object.hasOwn(NATIVE_PACKAGES, name) ? NATIVE_PACKAGES[name] : undefined;

/** Why a package would need a native binary, from its name and the paths it ships; undefined when it does not. A package with a wasm twin is never reported (the resolver replaces it). */
export function nativeNeedOf(name: string, paths: Iterable<string>): NativeReason | undefined {
  const known = nativeEntryOf(name);
  if (known?.wasm) return undefined;
  if (known) return 'known-native';
  for (const path of paths) {
    if (path === 'binding.gyp') return 'binding.gyp';
    if (path.endsWith('.node')) return 'addon-file';
  }
  return undefined;
}

/** A native addon was needed. Names the package and what to use instead. */
export class NativeAddonError extends Error {
  readonly code = 'ERR_DLOPEN_FAILED';
  constructor(
    readonly packageName: string,
    readonly alternative?: string,
    readonly reason: NativeReason = 'known-native',
  ) {
    super(
      `${packageName} needs a native addon, which cannot run in the browser.` +
        (alternative ? ` Use ${alternative} instead.` : ' No WebAssembly build of it is known; use a pure-JavaScript or WebAssembly alternative.'),
    );
    this.name = 'NativeAddonError';
  }
}

export type NativeMode = 'warn' | 'error';

/**
 * What an install does about a package that needs a native addon: nothing for an
 * optional one (Next lists `sharp` that way; its absence is expected), a warning
 * by default, or `NativeAddonError` under `mode: 'error'`.
 */
export function handleNativeNeed(pkg: { name: string; version: string; optional: boolean }, reason: NativeReason, mode: NativeMode, warn: (message: string) => void): void {
  if (pkg.optional) return;
  const error = new NativeAddonError(pkg.name, nativeEntryOf(pkg.name)?.alternative, reason);
  if (mode === 'error') throw error;
  warn(`${pkg.name}@${pkg.version}: ${error.message}`);
}

/** The package a file path belongs to (`…/node_modules/@scope/pkg/build/x.node` → `@scope/pkg`), for errors raised from a loaded filename. */
export function packageOfPath(filename: string): string | undefined {
  const match = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(filename.replace(/\\/g, '/'));
  return match?.[1] ? match[1] : undefined;
}

/** The error for requiring `filename` (a `.node` file): names its package and the alternative, if one is known. */
export function nativeAddonErrorFor(filename: string): NativeAddonError {
  const name = packageOfPath(filename);
  return new NativeAddonError(name ?? filename, name ? nativeEntryOf(name)?.alternative : undefined, name && nativeEntryOf(name) ? 'known-native' : 'addon-file');
}
