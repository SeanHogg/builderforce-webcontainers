/**
 * CommonJS → ES module, one file at a time. A bundler's own CommonJS wrapper
 * cannot `require` a package that stays outside the bundle (an ES module output
 * has no `require`), so each CommonJS file is wrapped here instead: its string-literal
 * `require()`s become `import`s the bundler resolves (relative ones are bundled,
 * bare ones stay URLs to other packages), and the file exports `module.exports`.
 * The entry module also re-exports the names a static scan finds, so
 * `import { useState } from 'react'` works against a CommonJS build.
 */

import type { Transformer } from './transformer.js';

const REQUIRE_CALL = /(?<![\w$.])require\s*\(\s*(['"])([^'"\\\n]+)\1\s*\)/g;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const RESERVED = new Set(
  ('break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await async arguments eval undefined NaN Infinity __esModule').split(' '),
);

/** Source with comments blanked, for scanning only (a `require` in a comment is not a dependency). */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, '');
}

/** The distinct string-literal `require()` specifiers, in order of appearance. */
export function requireSpecifiers(source: string): string[] {
  const found = new Set<string>();
  for (const match of withoutComments(source).matchAll(REQUIRE_CALL)) found.add(match[2]!);
  return [...found];
}

/** The wrapper `foldNodeEnv` compiles the file inside: a NAMED function, so its header and trailer are recognisable in esbuild's output. */
const FOLD_WRAPPER = '__bfwc_cjs';

/**
 * `source` (a CommonJS file) with `process.env.NODE_ENV` folded to `mode` and the code that makes dead removed, by the
 * compiler itself (esbuild `define` + dead-code elimination). `wrapCommonJs` hoists EVERY `require()` it finds into an
 * `import`, dead branch or not, so without this a development build also loads the production one, which can throw on load
 * (react-refresh: "should not be included in the production bundle") or run a second copy of the library beside the one
 * it exports. The file is compiled as the body of a function (as `wrapCommonJs` runs it), so a top-level `return` is legal;
 * `require` stays a free name, which esbuild would rename if it were a parameter.
 *
 * A file that never names `NODE_ENV` is returned as it is. When the compiler's output is not the shape this reads, or there
 * is no compiler, the source is returned UNFOLDED and `warn` is told: a silent fallback would hide a production build loading in dev.
 */
export async function foldNodeEnv(
  source: string,
  mode: 'development' | 'production',
  transformer: Transformer | undefined,
  sourcefile: string,
  warn: (message: string) => void = (message) => console.warn(message),
): Promise<string> {
  if (!source.includes('NODE_ENV')) return source;
  if (!transformer) {
    warn(`${sourcefile}: no compiler to fold process.env.NODE_ENV with, so its production and development branches both load.`);
    return source;
  }
  const { code } = await transformer.transform(`export function ${FOLD_WRAPPER}(exports, module) {\n${source}\n}`, {
    loader: 'js',
    sourcefile,
    define: { 'process.env.NODE_ENV': JSON.stringify(mode) },
    jsx: { runtime: 'classic', importSource: 'react' },
    deadCode: true,
  });
  // esbuild prints `function __bfwc_cjs(exports, module) {` BODY `}` then the trailer `export { __bfwc_cjs };`
  const header = `function ${FOLD_WRAPPER}(exports, module) {\n`;
  const trailer = new RegExp(`\\nexport \\{\\n  ${FOLD_WRAPPER}\\n\\};\\n$`);
  const start = code.indexOf(header);
  const trailerAt = code.search(trailer);
  const close = trailerAt < 0 ? -1 : code.lastIndexOf('}', trailerAt);
  if (start < 0 || close < start + header.length) {
    warn(`${sourcefile}: the compiler's output was not the shape the NODE_ENV fold reads, so its production and development branches both load.`);
    return source;
  }
  return code.slice(start + header.length, close);
}

/** Words after which a `/` starts a regular expression, not a division. */
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'in', 'of', 'void', 'delete', 'throw', 'new', 'yield', 'await', 'instanceof']);

/** Where `source` is code: 0 inside strings, template text, comments and regular-expression literals (a lexical approximation). */
function codeMask(source: string): Uint8Array {
  const mask = new Uint8Array(source.length);
  let prev = ''; // the last significant character
  let prevPrev = '';
  let word = ''; // the identifier ending at `prev`, if any
  const significant = (ch: string) => {
    word = /[\w$]/.test(ch) ? (/[\w$]/.test(prev) ? word + ch : ch) : '';
    prevPrev = prev;
    prev = ch;
  };
  const regexAllowed = () => {
    if (prev === '') return true;
    if (/[\w$]/.test(prev)) return REGEX_AFTER_WORD.has(word);
    if ((prev === '+' || prev === '-') && prevPrev === prev) return false; // `a++ / b`
    return /[(,=:[!&|?{};+\-*%<>~^]/.test(prev);
  };

  /** Scans a template literal starting at its opening backtick; returns the index after its closing one. */
  const template = (from: number): number => {
    let i = from + 1;
    while (i < source.length && source[i] !== '`') {
      if (source[i] === '\\') i += 2;
      else if (source[i] === '$' && source[i + 1] === '{') i = code(i + 2, true);
      else i++;
    }
    return i + 1;
  };

  /** Scans code from `from`; with `untilBrace`, stops after the `}` that closes the `${` it began in. Returns the index after it. */
  const code = (from: number, untilBrace: boolean): number => {
    let depth = 0;
    let i = from;
    while (i < source.length) {
      const ch = source[i]!;
      const next = source[i + 1];
      if (ch === '/' && next === '/') {
        while (i < source.length && source[i] !== '\n') i++;
      } else if (ch === '/' && next === '*') {
        const end = source.indexOf('*/', i + 2);
        i = end < 0 ? source.length : end + 2;
      } else if (ch === '"' || ch === "'") {
        i++;
        while (i < source.length && source[i] !== ch && source[i] !== '\n') i += source[i] === '\\' ? 2 : 1;
        i++;
        significant('a');
      } else if (ch === '`') {
        i = template(i);
        significant('a');
      } else if (ch === '/' && regexAllowed()) {
        i++;
        let inClass = false;
        while (i < source.length && (inClass || source[i] !== '/') && source[i] !== '\n') {
          if (source[i] === '\\') i++;
          else if (source[i] === '[') inClass = true;
          else if (source[i] === ']') inClass = false;
          i++;
        }
        i++;
        significant('a');
      } else {
        if (untilBrace && ch === '}' && depth === 0) return i + 1;
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        mask[i] = 1;
        if (!/\s/.test(ch)) significant(ch);
        i++;
      }
    }
    return i;
  };

  code(0, false);
  return mask;
}

/** Whether `source` declares its own `require` (a parameter, `var`/`let`/`const`, a function), as a UMD wrapper does: its calls are not the module system's. */
const shadowsRequire = (source: string): boolean =>
  /\b(?:var|let|const|function|class)\s+require\b|\bfunction\b[^(]*\([^)]*\brequire\b[^)]*\)|(?:^|[(,\s])require\s*=>|\(\s*[^()]*\brequire\b[^()]*\)\s*=>/.test(source);

/**
 * `source` with each real `require('x')` call (see {@link codeMask}) of a listed specifier turned into `require("<index>")`, or
 * undefined when that cannot be done safely: every call the specifier scan (`requireSpecifiers`) sees must be one the mask
 * classifies as code. One it calls text (a string that merely looks like a call) or one the mask got wrong would otherwise
 * be left asking for its specifier while the lookup is keyed by index ("Cannot find module").
 */
function indexCalls(source: string, specifiers: readonly string[]): string | undefined {
  const mask = codeMask(source);
  let rewritten = 0;
  const out = source.replace(REQUIRE_CALL, (call: string, _quote: string, specifier: string, offset: number) => {
    if (mask[offset] !== 1 || !specifiers.includes(specifier)) return call;
    rewritten++;
    return `require("${specifiers.indexOf(specifier)}")`;
  });
  return rewritten === withoutComments(source).match(REQUIRE_CALL)?.length ? out : undefined;
}

/** Turn a CommonJS file into an ES module whose default export is its `module.exports`. */
export function wrapCommonJs(source: string, options: { exportNames?: readonly string[]; indexedIds?: boolean } = {}): string {
  const specifiers = requireSpecifiers(source);
  // `indexedIds`: each literal `require('./x')` asks for its position (`require("0")`) instead, so the specifier the bundler
  // already resolved into the output is not repeated in the runtime lookup (a bundled package shows no internal paths).
  // Only real calls are rewritten (never text in a string, template or comment), and not at all when the file declares its
  // own `require` (a UMD wrapper's): there a rewritten call would reach a function that is not ours.
  const indexed = options.indexedIds === true && !shadowsRequire(source);
  const indexedBody = indexed ? indexCalls(source, specifiers) : undefined;
  const idOf = (specifier: string) => (indexedBody !== undefined ? String(specifiers.indexOf(specifier)) : specifier);
  const body = indexedBody ?? source;
  const imports = specifiers.map((specifier, i) => `import * as __bfwc_r${i} from ${JSON.stringify(specifier)};`);
  const cases = specifiers.map((specifier, i) => `case ${JSON.stringify(idOf(specifier))}: return __bfwc_interop(__bfwc_r${i});`);
  const names = (options.exportNames ?? []).filter((name) => IDENTIFIER.test(name) && !RESERVED.has(name));
  return [
    ...imports,
    'const __bfwc_interop = (ns) => (ns && ns.__esModule ? ns : ns && "default" in ns ? ns.default : ns);',
    'const __bfwc_module = { exports: {} };',
    '(function (exports, module, require) {',
    body,
    '\n}).call(__bfwc_module.exports, __bfwc_module.exports, __bfwc_module, function (id) {',
    `  switch (id) { ${cases.join(' ')} default: throw new Error("Cannot find module '" + id + "'"); }`,
    '});',
    'const __bfwc_exports = __bfwc_module.exports;',
    'export default __bfwc_exports;',
    ...names.map((name) => `export const ${name} = __bfwc_exports.${name};`),
    '',
  ].join('\n');
}

/** Keys of an object literal starting at `source[open] === '{'`: its top-level `a`, `b: x`, `'c': y`, `d() {}` entries. */
function objectLiteralKeys(source: string, open: number): string[] {
  const segments: string[] = [];
  let depth = 0;
  let quote = '';
  let start = open + 1;
  for (let i = open; i < source.length; i++) {
    const ch = source[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '{' || ch === '(' || ch === '[') depth++;
    else if (ch === '}' || ch === ')' || ch === ']') {
      depth--;
      if (depth === 0) {
        segments.push(source.slice(start, i));
        break;
      }
    } else if (ch === ',' && depth === 1) {
      segments.push(source.slice(start, i));
      start = i + 1;
    }
  }
  const keys: string[] = [];
  for (const segment of segments) {
    const key = /^\s*(?:(['"])([^'"]+)\1|([A-Za-z_$][\w$]*))\s*(?::|\(|$)/.exec(segment) ?? /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(segment);
    const name = key ? (key[2] ?? key[3] ?? key[1]) : undefined;
    if (name) keys.push(name);
  }
  return keys;
}

/**
 * The export names a CommonJS file declares, found statically (`exports.a =`,
 * `module.exports.a =`, `Object.defineProperty(exports, "a"`, `module.exports = { a, b }`),
 * following `module.exports = require('./x')` and `__exportStar(require('./x'), exports)`
 * into `read(specifier)`'s source (undefined: not followable). It sees what a
 * lexer sees: a name assigned in a computed or conditional way is missed, and a
 * consumer then uses the default export.
 */
export function commonJsExportNames(source: string, read: (specifier: string) => string | undefined, depth = 3): string[] {
  const text = withoutComments(source);
  const names = new Set<string>();
  const add = (name: string | undefined) => name && IDENTIFIER.test(name) && !RESERVED.has(name) && names.add(name);
  for (const match of text.matchAll(/(?<![\w$.])(?:module\.)?exports\s*\.\s*([A-Za-z_$][\w$]*)\s*=(?!=)/g)) add(match[1]);
  for (const match of text.matchAll(/(?<![\w$.])(?:module\.)?exports\s*\[\s*(['"])([^'"]+)\1\s*\]\s*=(?!=)/g)) add(match[2]);
  for (const match of text.matchAll(/Object\.defineProperty\(\s*(?:module\.)?exports\s*,\s*(['"])([^'"]+)\1/g)) add(match[2]);
  for (const match of text.matchAll(/(?<![\w$.])module\.exports\s*=\s*\{/g)) for (const key of objectLiteralKeys(text, match.index! + match[0].length - 1)) add(key);
  if (depth > 0) {
    const followed = [
      ...[...text.matchAll(/(?<![\w$.])module\.exports\s*=\s*require\s*\(\s*(['"])([^'"]+)\1\s*\)/g)].map((m) => m[2]!),
      ...[...text.matchAll(/__exportStar\(\s*require\s*\(\s*(['"])([^'"]+)\1\s*\)\s*,\s*exports\s*\)/g)].map((m) => m[2]!),
      // `if (production) module.exports = require('./a'); else module.exports = require('./b');`
    ];
    for (const specifier of followed) {
      const next = read(specifier);
      if (next !== undefined) for (const name of commonJsExportNames(next, read, depth - 1)) add(name);
    }
  }
  return [...names];
}
