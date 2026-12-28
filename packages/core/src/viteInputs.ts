import { skipString } from './angular/scanner.js';
import type { VirtualFileSystem } from './vfs.js';
import { stripComments } from './projectConfig.js';
import { normalizePath } from './paths.js';

/**
 * The HTML pages a Vite project declares in `build.rollupOptions.input`, read
 * from its `vite.config.*` as text — the config is JavaScript this runtime does
 * not run, so only literal paths are found: a string, an array of strings, or an
 * object whose values are (or wrap, as `resolve(__dirname, 'a.html')` does) string
 * literals ending in `.html`. Anything computed is not seen.
 */
const CONFIG_FILES = ['/vite.config.ts', '/vite.config.mts', '/vite.config.js', '/vite.config.mjs', '/vite.config.cts', '/vite.config.cjs'];

/** The end of the expression that starts at `start`: the matching bracket, or the next top-level `,` / closing bracket. */
function expressionEnd(text: string, start: number): number {
  let depth = 0;
  let quote = '';
  /** An object or array literal ends with its own bracket; any other expression at the next top-level comma. */
  const literal = text[start] === '{' || text[start] === '[';
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '{' || ch === '[' || ch === '(') depth++;
    else if (ch === '}' || ch === ']' || ch === ')') {
      if (depth === 0) return i;
      if (--depth === 0 && literal) return i + 1;
    } else if (ch === ',' && depth === 0) return i;
  }
  return text.length;
}

/** The source of the `input` value inside `rollupOptions`, or undefined when there is none. */
function inputExpression(text: string): string | undefined {
  const rollup = text.search(/\brollupOptions\b/);
  if (rollup < 0) return undefined;
  const match = /\binput\s*:\s*/.exec(text.slice(rollup));
  if (!match) return undefined;
  const start = rollup + match.index + match[0].length;
  return text.slice(start, expressionEnd(text, start));
}

/** A literal as written (`./a.html`, `/a/b.html`) → the project file it names (`/a.html`). */
function pagePath(literal: string): string {
  return normalizePath(literal.startsWith('/') ? literal : `/${literal}`);
}

/** Existing project HTML files named by the config's `build.rollupOptions.input`, in order, without duplicates. */
export function readViteHtmlInputs(fs: VirtualFileSystem): string[] {
  const file = CONFIG_FILES.find((path) => fs.isFile(path));
  const expression = file && inputExpression(stripComments(fs.readText(file) ?? ''));
  if (!expression) return [];
  const pages = new Set<string>();
  for (let i = 0; i < expression.length; i++) {
    const quote = expression[i];
    if (quote !== '\'' && quote !== '"' && quote !== '`') continue;
    const end = skipString(expression, i);
    if (expression[end - 1] !== quote) break;
    const literal = expression.slice(i + 1, end - 1);
    i = end - 1;
    if (!/\.html$/i.test(literal) || literal.includes('${')) continue;
    const path = pagePath(literal);
    if (fs.isFile(path)) pages.add(path);
  }
  return [...pages];
}
