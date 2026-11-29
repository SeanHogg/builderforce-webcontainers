/**
 * CommonJS → ES module, one file at a time. A bundler's own CommonJS wrapper
 * cannot `require` a package that stays outside the bundle (an ES module output
 * has no `require`), so each CommonJS file is wrapped here instead: its string-literal
 * `require()`s become `import`s the bundler resolves (relative ones are bundled,
 * bare ones stay URLs to other packages), and the file exports `module.exports`.
 * The entry module also re-exports the names a static scan finds, so
 * `import { useState } from 'react'` works against a CommonJS build.
 */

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

/** Turn a CommonJS file into an ES module whose default export is its `module.exports`. */
export function wrapCommonJs(source: string, options: { exportNames?: readonly string[] } = {}): string {
  const specifiers = requireSpecifiers(source);
  const imports = specifiers.map((specifier, i) => `import * as __bfwc_r${i} from ${JSON.stringify(specifier)};`);
  const cases = specifiers.map((specifier, i) => `case ${JSON.stringify(specifier)}: return __bfwc_interop(__bfwc_r${i});`);
  const names = (options.exportNames ?? []).filter((name) => IDENTIFIER.test(name) && !RESERVED.has(name));
  return [
    ...imports,
    'const __bfwc_interop = (ns) => (ns && ns.__esModule ? ns : ns && "default" in ns ? ns.default : ns);',
    'const __bfwc_module = { exports: {} };',
    '(function (exports, module, require) {',
    source,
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
