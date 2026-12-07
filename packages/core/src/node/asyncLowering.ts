/**
 * Opt-in async lowering: with `BFWC_ASYNC_CONTEXT_LOWERING=<package>` (or the older `BFWC_ASYNC_CONTEXT_SWC`, which
 * still works; the new name wins when both are set) in the process's environment, every module that mentions `async` or
 * `await` is run through that package's compiler (only the async-to-generator and async-generator transforms) before it
 * executes, and the output is kept only if it really lowered something, so `await` is a generator driven by a `Promise`
 * the module's own scope names. Without the variable nothing is scanned at all. That
 * scope is the runtime's context `Promise` (the loader injects it as a wrapper parameter), which is what lets
 * `AsyncLocalStorage` frames survive an `await` — native `await` never goes through a patched `Promise`.
 *
 * The compiler is chosen by the package's shape (see `asyncLoweringProviders`): SWC's `transformSync`, or
 * `@babel/standalone`'s `transform` + `availablePlugins`. `@babel/standalone` is the recommended one until SWC ships
 * the fix for swc-project/swc#12883 (an async arrow that references `super` loses its return value).
 *
 * The package is a GUEST package: it is resolved from the service's cwd through the module system's own
 * `createRequire`, never the host's `require`. Helpers are inlined, so the lowered code needs nothing resolvable;
 * a provider that emits `@swc/helpers` requests anyway loads them as ordinary guest modules.
 */
import { providerOf, type LoweringProvider } from './asyncLoweringProviders.js';
import { stringLiteral, trailingSourceUrl, webpackEvalLiterals } from './webpackEval.js';

/** The original, SWC-named variable; still honoured. */
export const ASYNC_LOWERING_ENV = 'BFWC_ASYNC_CONTEXT_SWC';
/** The provider-neutral variable; takes precedence over `ASYNC_LOWERING_ENV`. */
export const ASYNC_LOWERING_PROVIDER_ENV = 'BFWC_ASYNC_CONTEXT_LOWERING';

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
/** Total characters the result cache may hold, keys AND outputs counted; an entry larger than this is never cached. */
export const ASYNC_LOWERING_CACHE_CHARS = 32_000_000;

export function createAsyncLowering(host: AsyncLoweringHost, cacheChars = ASYNC_LOWERING_CACHE_CHARS) {
  let provider: { name: string; variable: string; impl: LoweringProvider } | undefined;
  let loading = false;
  const cache = new Map<string, string>();
  let cachedChars = 0;

  /** The variable (and package) the environment opts in with, the provider-neutral one first; `undefined` when not opted in (nothing is scanned then). */
  const requested = (): { variable: string; name: string } | undefined => {
    const env = host.env();
    for (const variable of [ASYNC_LOWERING_PROVIDER_ENV, ASYNC_LOWERING_ENV]) {
      const name = env?.[variable];
      if (name) return { variable, name };
    }
    return undefined;
  };

  /** The compiler named by the environment, loaded on first use; `undefined` when unset or while it is itself loading. */
  function compiler(): { variable: string; impl: LoweringProvider } | undefined {
    const ask = requested();
    if (!ask || loading) return undefined;
    const { variable, name } = ask;
    if (provider?.name === name && provider.variable === variable) return provider;
    loading = true;
    try {
      const cwd = host.cwd();
      let impl: LoweringProvider | undefined;
      try {
        impl = providerOf(host.load(name, cwd), name);
      } catch (error) {
        throw new Error(`${variable}=${name}: cannot load it from ${cwd}: ${(error as Error).message}`);
      }
      if (!impl) {
        throw new Error(`${variable}=${name}: the package does not export a transformSync(code, options) (SWC) or a transform(code, options) with availablePlugins (@babel/standalone)`);
      }
      provider = { name, variable, impl };
      return provider;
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
  function lowerCode(compiled: { variable: string; impl: LoweringProvider }, code: string, filename: string, module: boolean): string {
    const { impl, variable } = compiled;
    const id = impl.kind + ':' + impl.packageName;
    const cacheable = code.length + filename.length + id.length + 4 <= cacheChars;
    const key = cacheable ? `${id}\0${module ? 'm' : 's'}${filename}\0${code}` : '';
    const hit = cacheable ? cache.get(key) : undefined;
    if (hit !== undefined) return hit;
    let out = code;
    try {
      const lowered = impl.lower(code, filename, module);
      if (impl.lowered.test(lowered)) out = lowered;
    } catch (error) {
      (error as Error).message = `${variable}: ${filename}: ${(error as Error).message}`;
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
