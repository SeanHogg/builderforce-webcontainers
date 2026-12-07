/**
 * The compilers `asyncLowering` can drive, told apart by the SHAPE of the guest package they come from:
 *
 *  - SWC (`@swc/wasm`, `@next/swc-wasm-nodejs`): exports `transformSync(code, options)`.
 *  - Babel (`@babel/standalone`): exports a synchronous `transform(code, options)` plus `availablePlugins`.
 *
 * Both only run the async-to-generator and async-generator transforms and inline their helpers. The inlined helpers name
 * the FREE identifier `Promise` (`new Promise(...)`, `Promise.resolve(...)`; Babel's `_asyncToGenerator` and
 * `_wrapAsyncGenerator` do exactly as SWC's `_async_to_generator` does), so they resolve to the context `Promise` the
 * loader injects as a wrapper parameter. That is what keeps `AsyncLocalStorage` frames alive across an `await`.
 *
 * Babel is the recommended provider while SWC 1.16.30 still drops the return value of an async arrow that references
 * `super` (swc-project/swc#12883), which makes Next 15's dev server answer every page with a 404.
 */
export interface SwcProvider {
  transformSync(code: string, options: object): { code: string };
}

export interface BabelProvider {
  transform(code: string, options: object): { code?: string | null } | null;
  availablePlugins: object;
}

/** A loaded compiler behind one call: `lower` returns the transformed source, `lowered` recognises its helpers. */
export interface LoweringProvider {
  /** Part of the result-cache key, so switching compilers never serves the other one's output. */
  readonly kind: 'swc' | 'babel';
  /** The package this compiler was loaded from; part of the cache key so two SWC packages never share output. */
  readonly packageName: string;
  /** What this compiler's async / async-generator / for-await lowering leaves behind. Output without it changed nothing we need. */
  readonly lowered: RegExp;
  lower(code: string, filename: string, module: boolean): string;
}

const swcOptions = (filename: string, module: boolean) => ({
  filename,
  isModule: module,
  swcrc: false,
  sourceMaps: false,
  env: { targets: { chrome: '130' }, include: ['transform-async-to-generator', 'transform-async-generator-functions'] },
  jsc: {
    parser: { syntax: 'ecmascript', allowReturnOutsideFunction: true, ...(module ? { importAttributes: true } : {}) },
    externalHelpers: false,
  },
});

/**
 * Babel 8 parses import attributes by default, so no parser plugin is named. Top-level `await` is left alone (the
 * async-to-generator plugin only touches functions), and Babel inlines its helpers unless a runtime plugin is added.
 */
const babelOptions = (filename: string, module: boolean) => ({
  filename,
  sourceType: module ? 'module' : 'script',
  babelrc: false,
  configFile: false,
  compact: false,
  retainLines: true,
  sourceMaps: false,
  parserOpts: { allowReturnOutsideFunction: true, allowAwaitOutsideFunction: module, ...(module ? {} : { allowNewTargetOutsideFunction: true }) },
  plugins: ['transform-async-to-generator', 'transform-async-generator-functions'],
});

const SWC_LOWERED = /_async_to_generator|_wrap_async_generator|_async_generator|_async_iterator|_await_async_generator|asyncGeneratorStep|__async\b|__asyncGenerator|__forAwait/;
const BABEL_LOWERED = /_asyncToGenerator|_wrapAsyncGenerator|_awaitAsyncGenerator|_asyncIterator|_asyncGeneratorDelegate|asyncGeneratorStep/;

export const swcProvider = (swc: SwcProvider, packageName = 'swc'): LoweringProvider => ({
  kind: 'swc',
  packageName,
  lowered: SWC_LOWERED,
  lower: (code, filename, module) => swc.transformSync(code, swcOptions(filename, module)).code,
});

export const babelProvider = (babel: BabelProvider, packageName = 'babel'): LoweringProvider => ({
  kind: 'babel',
  packageName,
  lowered: BABEL_LOWERED,
  // `transform` returns null when the file needs no transform: nothing was lowered.
  lower: (code, filename, module) => babel.transform(code, babelOptions(filename, module))?.code ?? code,
});

/** The provider a loaded package is, by shape (Babel first, since @babel/core also exports `transformSync`; then SWC; the package or its `default`); `undefined` when neither. */
export function providerOf(loaded: unknown, packageName?: string): LoweringProvider | undefined {
  const candidates = [loaded, (loaded as { default?: unknown } | null)?.default];
  const babel = candidates.find(
    (c): c is BabelProvider => c != null && typeof (c as BabelProvider).transform === 'function' && 'availablePlugins' in (c as object),
  );
  if (babel) return babelProvider(babel, packageName);
  const swc = candidates.find((c): c is SwcProvider => typeof (c as SwcProvider | null)?.transformSync === 'function');
  return swc ? swcProvider(swc, packageName) : undefined;
}
