/**
 * Opt-in async lowering: with `BFWC_ASYNC_CONTEXT_SWC=<package>` in the process's environment, every module that
 * mentions `async` or `await` is run through that package's SWC `transformSync` (only the async-to-generator and
 * async-generator transforms, on a chrome 130 baseline) before it executes, and the output is kept only if it really
 * lowered something, so `await` is a generator driven by a `Promise` the module's own scope names. Without the variable
 * nothing is scanned at all. That
 * scope is the runtime's context `Promise` (the loader injects it as a wrapper parameter), which is what lets
 * `AsyncLocalStorage` frames survive an `await` — native `await` never goes through a patched `Promise`.
 *
 * The package is a GUEST package: it is resolved from the service's cwd through the module system's own
 * `createRequire`, never the host's `require`. Helpers are inlined (`externalHelpers: false`), so the lowered code
 * needs nothing resolvable; a provider that emits `@swc/helpers` requests anyway loads them as ordinary guest modules.
 */
import { stringLiteral, trailingSourceUrl, webpackEvalLiterals } from './webpackEval.js';

export const ASYNC_LOWERING_ENV = 'BFWC_ASYNC_CONTEXT_SWC';

export interface SwcProvider {
  transformSync(code: string, options: object): { code: string };
}

export interface AsyncLoweringHost {
  env(): Record<string, string | undefined> | undefined;
  cwd(): string;
  /** `require(name)` as a module in `cwd` would. */
  load(name: string, cwd: string): unknown;
}

/**
 * A deliberately conservative pre-filter: ANY `async` or `await` token, whatever follows it (a private name, a string or
 * Unicode method name, a comment) and whatever sits between `for` and `await`. A false positive only costs one compile,
 * whose output is discarded unless it carries a lowering helper. Source without either word never loads the compiler.
 */
const ASYNC_TOKEN = /\basync\b|\bawait\b/;
/** What SWC's (and esbuild's) async / async-generator / for-await lowering leaves behind. Output without it changed nothing we need. */
const LOWERED = /_async_to_generator|_wrap_async_generator|_async_generator|_async_iterator|_await_async_generator|asyncGeneratorStep|__async\b|__asyncGenerator|__forAwait/;
/** Total characters the result cache may hold, keys AND outputs counted; an entry larger than this is never cached. */
export const ASYNC_LOWERING_CACHE_CHARS = 32_000_000;

function providerOf(loaded: unknown): SwcProvider | undefined {
  const candidates = [loaded, (loaded as { default?: unknown } | null)?.default];
  return candidates.find((c): c is SwcProvider => typeof (c as SwcProvider | null)?.transformSync === 'function');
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

export function createAsyncLowering(host: AsyncLoweringHost, cacheChars = ASYNC_LOWERING_CACHE_CHARS) {
  let provider: { name: string; swc: SwcProvider } | undefined;
  let loading = false;
  const cache = new Map<string, string>();
  let cachedChars = 0;

  /** The package the environment opts in to; `undefined` when it is not opted in (nothing is scanned then). */
  const requested = (): string | undefined => host.env()?.[ASYNC_LOWERING_ENV] || undefined;

  /** The compiler named by the environment, loaded on first use; `undefined` when unset or while it is itself loading. */
  function compiler(): SwcProvider | undefined {
    const name = requested();
    if (!name || loading) return undefined;
    if (provider?.name === name) return provider.swc;
    loading = true;
    try {
      const cwd = host.cwd();
      let swc: SwcProvider | undefined;
      try {
        swc = providerOf(host.load(name, cwd));
      } catch (error) {
        throw new Error(`${ASYNC_LOWERING_ENV}=${name}: cannot load it from ${cwd}: ${(error as Error).message}`);
      }
      if (!swc) throw new Error(`${ASYNC_LOWERING_ENV}=${name}: the package does not export a transformSync(code, options)`);
      provider = { name, swc };
      return swc;
    } finally {
      loading = false;
    }
  }

  /** Caches `value` under `key`, evicting the oldest entries until key + output fit; an entry that could never fit is skipped. */
  function remember(key: string, value: string): void {
    const cost = key.length + value.length;
    if (cost > cacheChars) return;
    for (const oldest of cache.keys()) {
      if (cachedChars + cost <= cacheChars) break;
      cachedChars -= oldest.length + cache.get(oldest)!.length;
      cache.delete(oldest);
    }
    cache.set(key, value);
    cachedChars += cost;
  }

  /** `code` with its async functions lowered; the same string (line numbers intact) when it had none. */
  function lowerCode(swc: SwcProvider, code: string, filename: string, module: boolean): string {
    const cacheable = code.length + filename.length + 2 <= cacheChars;
    const key = cacheable ? `${module ? 'm' : 's'}${filename}\0${code}` : '';
    const hit = cacheable ? cache.get(key) : undefined;
    if (hit !== undefined) return hit;
    let out = code;
    try {
      const { code: lowered } = swc.transformSync(code, swcOptions(filename, module));
      if (LOWERED.test(lowered)) out = lowered;
    } catch (error) {
      (error as Error).message = `${ASYNC_LOWERING_ENV}: ${filename}: ${(error as Error).message}`;
      throw error;
    }
    if (cacheable) remember(key, out);
    return out;
  }

  return {
    /**
     * `source` ready to run: its async functions lowered, and so are the webpack `devtool: 'eval'` module bodies
     * inside it (their `eval(` stays direct). `module` is whether the file is an ES module (TLA and exports are kept).
     */
    lower(source: string, filename: string, module: boolean): string {
      if (!requested() || !ASYNC_TOKEN.test(source)) return source;
      const swc = compiler();
      if (!swc) return source;
      const evals = webpackEvalLiterals(source);
      let text = source;
      let outside = source;
      if (evals.length) {
        let rewritten = '';
        let visible = '';
        let from = 0;
        for (const literal of evals) {
          rewritten += source.slice(from, literal.start);
          visible += source.slice(from, literal.start);
          from = literal.end;
          let body = literal.code;
          if (ASYNC_TOKEN.test(body)) {
            const lowered = lowerCode(swc, body, filename, false);
            const sourceUrl = trailingSourceUrl(body);
            body = sourceUrl && !lowered.includes(sourceUrl) ? `${lowered}\n${sourceUrl}` : lowered;
          }
          rewritten += body === literal.code ? source.slice(literal.start, literal.end) : stringLiteral(body);
        }
        rewritten += source.slice(from);
        visible += source.slice(from);
        text = rewritten;
        outside = visible;
      }
      return ASYNC_TOKEN.test(outside) ? lowerCode(swc, text, filename, module) : text;
    },
  };
}

export type AsyncLowering = ReturnType<typeof createAsyncLowering>;
