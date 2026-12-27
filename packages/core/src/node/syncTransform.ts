/**
 * The runtime's synchronous transform port: TypeScript / TSX / JSX to JavaScript
 * without blocking on a child process, so it needs neither cross-origin
 * isolation nor `worker_threads` message ports.
 *
 * ONE port, ONE adapter: sucrase (pure JS). Every caller that needs a sync
 * transpile — the esbuild module patch today, anything like it later — goes
 * through `transformSync` here, and one that needs a script's top-level
 * declarations (the `vm` module) through `topLevelFunctionDeclarations`;
 * nothing else imports sucrase.
 *
 * Limits (sucrase is a transpiler, not a type checker or a downleveler): types
 * are stripped without type information (no `const enum` inlining across files,
 * no `isolatedModules` diagnostics), and syntax is never lowered to a `target`.
 */
import { transform, type Transform } from 'sucrase';
// The package's browser mappings select the same ESM parser as transform in
// browser bundles. Native Node needs the CommonJS paths below.
import { parse } from 'sucrase/dist/parser/index.js';
import { IdentifierRole } from 'sucrase/dist/parser/tokenizer/index.js';

export type SyncLoader = 'ts' | 'tsx' | 'js' | 'jsx';

export interface SyncTransformOptions {
  loader: SyncLoader;
  /** `cjs` rewrites `import`/`export` to `require`/`exports`; `esm` (or unset) keeps them. */
  format?: 'cjs' | 'esm';
  sourcefile?: string;
  /** How JSX is compiled. Defaults to the classic `React.createElement` transform. */
  jsx?: 'transform' | 'preserve' | 'automatic';
  jsxFactory?: string;
  jsxFragment?: string;
  /** Produce `map`, with `sourcesContent`. Inlining it is the caller's job (`withInlineSourceMap`), after any rewrite of `code`. */
  sourcemap?: boolean;
}

export interface SyncTransformWarning {
  text: string;
}

export interface SyncTransformResult {
  code: string;
  /** The source map as JSON, or `''` when none was asked for. */
  map: string;
  /** Callers add theirs (the esbuild patch records the `define` / `import.meta` ones); sucrase itself reports none. */
  warnings: SyncTransformWarning[];
}

export class SyncTransformError extends Error {
  readonly errors: { text: string; location: { file: string; line: number; column: number } | null }[];
  readonly warnings: SyncTransformWarning[] = [];
  constructor(message: string, file: string, loc?: { line: number; column: number }) {
    super(`Transform failed with 1 error:\n${file}${loc ? `:${loc.line}:${loc.column}` : ''}: ERROR: ${message}`);
    this.name = 'SyncTransformError';
    this.errors = [{ text: message, location: loc ? { file, line: loc.line, column: loc.column } : null }];
  }
}

function transformsFor(options: SyncTransformOptions): Transform[] {
  const transforms: Transform[] = [];
  if (options.loader === 'ts' || options.loader === 'tsx') transforms.push('typescript');
  if (options.loader === 'tsx' || options.loader === 'jsx') transforms.push('jsx');
  if (options.format === 'cjs') transforms.push('imports');
  return transforms;
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** `code` with `mapJson` appended as an inline `sourceMappingURL` comment. */
export function withInlineSourceMap(code: string, mapJson: string): string {
  return `${code}\n//# sourceMappingURL=data:application/json;base64,${toBase64(mapJson)}\n`;
}

export function transformSync(code: string, options: SyncTransformOptions): SyncTransformResult {
  const file = options.sourcefile ?? `<stdin>.${options.loader}`;
  const transforms = transformsFor(options);
  let result: ReturnType<typeof transform>;
  try {
    result = transform(code, {
      transforms,
      filePath: file,
      // Keep modern syntax as written: this is a transpile of types/JSX/modules, never a downlevel.
      disableESTransforms: true,
      jsxRuntime: options.jsx === 'automatic' ? 'automatic' : options.jsx === 'preserve' ? 'preserve' : 'classic',
      jsxPragma: options.jsxFactory,
      jsxFragmentPragma: options.jsxFragment,
      production: true,
      ...(options.sourcemap ? { sourceMapOptions: { compiledFilename: file } } : {}),
    });
  } catch (error) {
    const e = error as { message?: string; loc?: { line: number; column: number } };
    throw new SyncTransformError(String(e.message ?? error).replace(/ \(\d+:\d+\)$/, ''), file, e.loc);
  }
  const map = options.sourcemap && result.sourceMap ? JSON.stringify({ ...result.sourceMap, sourcesContent: [code] }) : '';
  return { code: result.code, map, warnings: [] };
}

/**
 * The names of a script's top-level function declarations (`function f`, `async function f`, `function* f`,
 * `async function* f`), read by sucrase's parser: never a function in a block, a class body, an object or an expression.
 * Throws the parser's error for a script it cannot read.
 */
export function topLevelFunctionDeclarations(code: string): string[] {
  // A `#!` line is not JavaScript the parser takes; blanking it keeps every offset.
  const source = code.startsWith('#!') ? code.replace(/^#![^\n]*/, (line) => ' '.repeat(line.length)) : code;
  const { tokens } = parse(source, false, false, false);
  const names: string[] = [];
  for (let at = 1; at < tokens.length; at++) {
    const token = tokens[at]!;
    if (token.identifierRole !== IdentifierRole.TopLevelDeclaration) continue;
    // The name of a declaration whose keyword is `function` (or `function*`).
    const before = tokens[at - 1]!;
    const keyword = source.slice(before.start, before.end) === '*' && at > 1 ? tokens[at - 2]! : before;
    if (source.slice(keyword.start, keyword.end) === 'function') names.push(source.slice(token.start, token.end));
  }
  return [...new Set(names)];
}
