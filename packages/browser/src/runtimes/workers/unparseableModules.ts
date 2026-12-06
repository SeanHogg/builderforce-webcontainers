/**
 * Modules the in-browser bundler cannot take, left out of a Worker's bundle.
 *
 * esbuild-wasm prints a comma expression (and an `else if` chain) by recursion, on the fixed native stack of its Worker: a
 * minified module with a few thousand operands in one expression (pdf.js's glyph table) overflows it and the engine dies,
 * where native esbuild only grows its stack. No esbuild option or version avoids it. Such a module is plain JavaScript already,
 * so the bundle does not need it inside: it is resolved as an EXTERNAL at its own path and the Node runtime that runs the
 * bundle loads it from the project's files itself (its relative imports and `import.meta.url` are then its real ones).
 *
 * Which modules: a cheap scan picks the scripts that COULD be too deep ({@link looksDeeplyNested}); each is asked of the engine
 * once, alone (one transform: it passes or the engine dies), and the answer is kept by content hash in the project's files
 * ({@link VERDICTS_PATH}), so a later bundle, a restart or the next launch decides without asking. A crash of the bundle itself
 * (a shape the scan does not know) asks the largest scripts not yet asked, a bounded number, and bundles again; after
 * {@link MAX_CRASHES} crashes the bundle fails with the engine's own error.
 *
 * What a left-out module costs: it is evaluated before the bundle's own modules (an import of the bundle's file), and what IT
 * imports is resolved by the Node runtime, not the bundler (no Worker shims or `workerd` conditions inside it).
 */
import { contentHash, dirname, isBundlerCrash, type BundleHost, type BundleOutput, type BundleResolution, type Bundler, type VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';

/** Bundles of one Worker that may crash before it fails. */
export const MAX_CRASHES = 3;
/** Scripts asked of the engine after one crash of the bundle, largest first. */
export const MAX_PROBES_PER_CRASH = 64;
/** A run of this many commas at one bracket level, or this many `else`, makes a script worth asking about: well under what overflows any browser's Worker. */
const COMMA_RUN = 1000;
const ELSE_COUNT = 500;

export const VERDICTS_PATH = '/.bfwc/workers/unparseable-modules.json';

const PLAIN_SCRIPT = /\.[cm]?js$/;
const OPEN = new Set(['(', '[', '{']);
const CLOSE = new Set([')', ']', '}']);

/**
 * Whether `source` could nest deeper than the engine's stack: a long run of commas at one bracket level with no `;` between
 * (a sequence expression, or a large literal: the engine tells which), or very many `else`. Strings, templates and comments
 * are skipped; a regular expression is not recognised, which can only make the answer "ask the engine" more often.
 */
export function looksDeeplyNested(source: string): boolean {
  const runs: number[] = [0];
  let elses = 0;
  for (let at = 0; at < source.length; at++) {
    const char = source[at]!;
    if (char === '"' || char === "'" || char === '`') {
      for (at++; at < source.length && source[at] !== char; at++) if (source[at] === '\\') at++;
    } else if (char === '/' && source[at + 1] === '/') {
      at = source.indexOf('\n', at);
      if (at < 0) break;
    } else if (char === '/' && source[at + 1] === '*') {
      at = source.indexOf('*/', at + 2);
      if (at < 0) break;
      at++;
    } else if (OPEN.has(char)) runs.push(0);
    else if (CLOSE.has(char)) {
      if (runs.length > 1) runs.pop();
    } else if (char === ';') runs[runs.length - 1] = 0;
    else if (char === ',') {
      if (++runs[runs.length - 1]! >= COMMA_RUN) return true;
    } else if (char === 'e' && source.startsWith('else', at) && ++elses >= ELSE_COUNT) return true;
  }
  return false;
}

/** The engine's answers, by content: `true` is "cannot be bundled". Kept in the project's files, so they outlive the page. */
export interface VerdictStore {
  get(contents: string): boolean | undefined;
  set(contents: string, unparseable: boolean): void;
}

const keyOf = (contents: string) => `${contents.length}-${contentHash(contents, 16)}`;

export function createVerdictStore(fs: VirtualFileSystem, path: string = VERDICTS_PATH): VerdictStore {
  let verdicts: Record<string, boolean> = {};
  try {
    const stored = JSON.parse(fs.readText(path) ?? '{}') as { verdicts?: Record<string, boolean> };
    if (stored.verdicts && typeof stored.verdicts === 'object') verdicts = stored.verdicts;
  } catch {
    // error-logging: an unreadable verdict file is only a cache lost; every module is asked again and the file rewritten
  }
  return {
    get: (contents) => verdicts[keyOf(contents)],
    set(contents, unparseable) {
      verdicts[keyOf(contents)] = unparseable;
      fs.mkdir(dirname(path));
      fs.writeFile(path, JSON.stringify({ verdicts }));
    },
  };
}

export interface UnparseableModulesOptions {
  fs: VirtualFileSystem;
  /** Its `transformer` is how one module is asked of the engine; a bundler without one leaves nothing out. */
  bundler: Bundler;
  /** One line per module left out, for the service's log. */
  onWarning?(message: string): void;
  /** A project path as the process that runs the bundle sees it (default: unchanged): the external a left-out module becomes. */
  inProcess?(path: string): string;
  verdicts?: VerdictStore;
}

/**
 * `bundle(host)` with the modules the engine cannot take left out (see the file comment). `host` is the Worker's own; the one
 * `bundle` receives answers an import of such a module with an external at its path.
 */
export async function bundleLeavingOutUnparseable(options: UnparseableModulesOptions, host: BundleHost, bundle: (host: BundleHost) => Promise<BundleOutput>): Promise<BundleOutput> {
  const { fs, bundler } = options;
  const verdicts = options.verdicts ?? createVerdictStore(fs);
  const leftOut = new Set<string>();
  /** Per path, for this call: the answer, or the question in flight. */
  const asked = new Map<string, boolean | Promise<boolean>>();
  /** Scripts the bundle read, with their size: what a crash asks about. */
  const loaded = new Map<string, number>();

  const leaveOut = (path: string): BundleResolution => {
    if (!leftOut.has(path)) {
      leftOut.add(path);
      options.onWarning?.(`${path} is too deeply nested for the in-browser bundler; it is loaded unbundled`);
    }
    return { external: options.inProcess?.(path) ?? path };
  };

  /** Questions are asked one at a time: the engine that dies takes every call in flight with it, so only then is a death the asked module's. */
  let questions: Promise<unknown> = Promise.resolve();
  /** Modules found unparseable so far: a bundle that crashed while one was found crashed BECAUSE the question killed its engine. */
  let found = 0;

  /** Ask the engine about one module. True: it dies on it. */
  function probe(path: string, contents: string): Promise<boolean> {
    const dies = async (): Promise<boolean> => {
      try {
        await bundler.transformer!.transform(contents, { loader: 'js', sourcefile: path, define: {}, jsx: { runtime: 'automatic', importSource: 'react' } });
        return false;
      } catch (error) {
        // error-logging: a crash IS the answer sought; any other failure (a syntax error) is the bundle's to report, with the module's importer
        return isBundlerCrash(error);
      }
    };
    const answer = questions.then(async () => {
      // A first death may have been the bundle's own (it shares the engine); the second is asked of a fresh engine with that bundle gone.
      const unparseable = (await dies()) && (await dies());
      verdicts.set(contents, unparseable);
      if (unparseable) found++;
      return unparseable;
    });
    questions = answer;
    return answer;
  }

  /** Known now (true: leave it out), or a promise when the engine has to be asked first. */
  function unparseable(path: string): boolean | Promise<boolean> {
    const known = asked.get(path);
    if (known !== undefined) return known;
    const contents = PLAIN_SCRIPT.test(path) ? fs.readText(path) : undefined;
    let answer: boolean | Promise<boolean> = false;
    if (contents !== undefined && bundler.transformer) {
      answer = verdicts.get(contents) ?? (looksDeeplyNested(contents) ? probe(path, contents).then((verdict) => (asked.set(path, verdict), verdict)) : false);
    }
    asked.set(path, answer);
    return answer;
  }

  const guarded: BundleHost = {
    resolve(specifier, importer, kind) {
      const decide = (resolved: BundleResolution | undefined): BundleResolution | undefined | Promise<BundleResolution | undefined> => {
        if (!resolved || 'external' in resolved || resolved.query) return resolved;
        const answer = unparseable(resolved.path);
        if (typeof answer === 'boolean') return answer ? leaveOut(resolved.path) : resolved;
        return answer.then((verdict) => (verdict ? leaveOut(resolved.path) : resolved));
      };
      const resolved = host.resolve(specifier, importer, kind);
      return resolved instanceof Promise ? resolved.then(decide) : decide(resolved);
    },
    async load(path, query) {
      const load = await host.load(path, query);
      if (PLAIN_SCRIPT.test(path) && fs.isFile(path)) loaded.set(path, load.contents.length);
      return load;
    },
  };

  for (let crashes = 0; ; ) {
    const foundBefore = found;
    loaded.clear();
    try {
      return await bundle(guarded);
    } catch (error) {
      if (!isBundlerCrash(error)) throw error;
      await questions; // the ones this bundle asked finish first, so the next bundle starts on an engine nothing else is about to kill
      if (found > foundBefore) continue; // the engine died answering a question: that module is left out now, and the bundle runs again
      crashes++;
      const culprit = bundler.transformer ? await largestUnparseable() : undefined;
      if (!culprit) throw new Error(`${error.message}. No module that could be loaded unbundled caused it${leftOut.size > 0 ? ` (already left out: ${[...leftOut].join(', ')})` : ''}.`, { cause: error });
      if (crashes >= MAX_CRASHES) throw new Error(`${error.message}. The bundler crashed ${crashes} times; the last module it could not take was ${culprit} (left out from the next start on).`, { cause: error });
    }
  }

  /** After a crash: the first script the engine dies on, of the largest it has not been asked about. */
  async function largestUnparseable(): Promise<string | undefined> {
    const candidates = [...loaded].filter(([path]) => asked.get(path) !== true && !leftOut.has(path)).sort((a, b) => b[1] - a[1]).slice(0, MAX_PROBES_PER_CRASH);
    for (const [path] of candidates) {
      const contents = fs.readText(path);
      if (contents === undefined || verdicts.get(contents) === false) continue; // asked in an earlier bundle, and it passed
      const verdict = await probe(path, contents);
      asked.set(path, verdict);
      if (verdict) return path;
    }
    return undefined;
  }
}
