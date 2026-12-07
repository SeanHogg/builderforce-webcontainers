/**
 * The module bodies webpack's `devtool: 'eval'` emits: `eval("<module code>\n//# sourceURL=webpack-internal:///…")`.
 * The code is a string LITERAL, so nothing that reads the surrounding file's syntax (the async lowering) ever sees it.
 *
 * The `eval(` call is DIRECT and stays so — the module's code must keep the lexical scope it is evaluated in — so only
 * the literal inside it is ever replaced. A literal counts only when it is one double-quoted string, the whole argument
 * of a bare `eval(`, and carries webpack's `sourceURL=webpack-internal:` marker; `window.eval(…)`, `(0, eval)(…)`,
 * a shadowed `eval` under another name and a computed argument are left alone.
 */
export interface WebpackEvalLiteral {
  /** Offsets of the quoted literal in the source: `source.slice(start, end)` is `"…"`. */
  start: number;
  end: number;
  /** The decoded module code. */
  code: string;
}

const MARKER = 'sourceURL=webpack-internal:';
const CALL = 'eval("';

/** The offset of the quote that closes the literal opened at `open`, or -1 (a raw newline never occurs in webpack's output). */
function closingQuote(source: string, open: number): number {
  for (let at = open + 1; at < source.length; at++) {
    const char = source.charCodeAt(at);
    if (char === 92) at++;
    else if (char === 34) return at;
    else if (char === 10 || char === 13) return -1;
  }
  return -1;
}

export function webpackEvalLiterals(source: string): WebpackEvalLiteral[] {
  const found: WebpackEvalLiteral[] = [];
  if (!source.includes(MARKER)) return found;
  for (let at = source.indexOf(CALL); at >= 0; ) {
    const start = at + CALL.length - 1;
    const end = closingQuote(source, start) + 1;
    const previous = at > 0 ? source[at - 1]! : '';
    if (end > 0 && !/[\w$.]/.test(previous) && source[end] === ')') {
      const literal = source.slice(start, end);
      if (literal.includes(MARKER)) {
        try {
          found.push({ start, end, code: JSON.parse(literal) as string });
        } catch {
          // Not JSON.stringify's output (a `\x41` or `\'` escape): not webpack's own literal, so not ours to rewrite.
        }
      }
    }
    at = source.indexOf(CALL, end > 0 ? end : at + CALL.length);
  }
  return found;
}

/** `code` as a double-quoted JS string literal (U+2028/2029 escaped for engines that predate JSON ⊂ ECMAScript). */
export function stringLiteral(code: string): string {
  return JSON.stringify(code).replace(/ /g, '\\u2028').replace(/ /g, '\\u2029');
}

/** The trailing `//# sourceURL=…` comment of an eval module, which webpack's devtools key on. */
export function trailingSourceUrl(code: string): string | undefined {
  return /\/\/# sourceURL=[^\n]*\s*$/.exec(code)?.[0].trim();
}
