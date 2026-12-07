/**
 * The module bodies webpack's `devtool: 'eval'` emits: `eval("<module code>\n//# sourceURL=webpack-internal:///…")`.
 * The code is a string LITERAL, so nothing that reads the surrounding file's syntax (the async lowering) ever sees it.
 *
 * The `eval(` call is DIRECT and stays so — the module's code must keep the lexical scope it is evaluated in — so only
 * the literal inside it is ever replaced. A literal counts only when it is one double-quoted string, the whole argument
 * of a bare `eval(`, and carries webpack's `sourceURL=webpack-internal:` marker; `window.eval(…)`, `(0, eval)(…)`,
 * a shadowed `eval` under another name and a computed argument are left alone.
 *
 * "Bare `eval(`" is decided on tokens, not text: an `eval("…")` inside a string, template literal or comment is not a
 * call, and a file that declares `eval` itself is skipped whole.
 */
import { tokenizer, tokTypes as tt, type TokenType } from 'acorn';

export interface WebpackEvalLiteral {
  /** Offsets of the quoted literal in the source: `source.slice(start, end)` is `"…"`. */
  start: number;
  end: number;
  /** The decoded module code. */
  code: string;
}

const MARKER = 'sourceURL=webpack-internal:';
const EVAL = 'eval';

/** The part of an Acorn token this scan reads. */
interface Tok {
  type: TokenType;
  /** The source text of a name token; undefined for every other token. */
  name: string | undefined;
  start: number;
  end: number;
}

/** An `eval` identifier whose role is still open: it is settled by the tokens that follow it. */
interface Pending {
  prev: Tok | undefined;
  following: Tok[];
}

type Verdict = 'open' | 'call' | 'ignore' | 'binding';

const BINDING_KEYWORDS = new Set<TokenType>([tt._function, tt._class, tt._var, tt._const, tt._import]);
/** What may sit before `eval` without it being a direct call: `new eval(…)`, `typeof eval`, `x.eval`. */
const NOT_A_CALL_SITE = new Set<TokenType>([tt._new, tt._typeof, tt._void, tt._delete, tt.dot, tt.questionDot]);

function isName(token: Tok | undefined, name: string): boolean {
  return token?.type === tt.name && token.name === name;
}

/** Whether the identifier right after `prev` (and `beforePrev`) is being declared rather than used. */
function declaresEval(prev: Tok | undefined, beforePrev: Tok | undefined): boolean {
  if (!prev) return false;
  if (BINDING_KEYWORDS.has(prev.type) || isName(prev, 'let') || isName(prev, 'as')) return true;
  return prev.type === tt.parenL && beforePrev?.type === tt._catch;
}

/**
 * What an `eval` identifier is, given the tokens after it. `call` is the one shape this module rewrites —
 * `eval(` one string `)`. A member, optional or indirect call (`(0, eval)(…)`) and any other call are `ignore`;
 * every other use of the bare name (an assignment, a parameter, a shorthand property, `x = eval`) is a possible
 * binding, which `binding` reports because the file's `eval` may then not be the global one.
 */
function settle(pending: Pending, source: string): Verdict {
  const [first, second, third] = pending.following;
  if (!first) return 'open';
  if (first.type === tt.questionDot) return 'ignore';
  if (first.type === tt.parenL) {
    if (!second) return 'open';
    if (second.type !== tt.string || source[second.start] !== '"') return 'ignore';
    if (!third) return 'open';
    return third.type === tt.parenR ? 'call' : 'ignore';
  }
  const before = pending.prev?.type;
  if (first.type === tt.parenR && (before === tt.comma || before === tt.parenL)) {
    if (!second) return 'open';
    return second.type === tt.parenL ? 'ignore' : 'binding';
  }
  if (first.type === tt.colon && (before === tt.braceL || before === tt.comma)) return 'ignore';
  return 'binding';
}

/**
 * Every real webpack eval-module literal in `source`. The source is lexed with Acorn's tokenizer — only when it holds
 * both the marker and `eval` — so an `eval("…")` inside a string, template or comment is never mistaken for a call.
 * A file Acorn cannot lex, or one that may bind `eval` itself, yields nothing: leaving a module unlowered is safe,
 * rewriting text that is not webpack's is not.
 */
export function webpackEvalLiterals(source: string): WebpackEvalLiteral[] {
  const found: WebpackEvalLiteral[] = [];
  if (!source.includes(MARKER) || !source.includes(EVAL)) return found;
  const open: Pending[] = [];
  let prev: Tok | undefined;
  let beforePrev: Tok | undefined;
  try {
    for (const token of tokenizer(source, { ecmaVersion: 'latest', allowHashBang: true })) {
      const name = token.type === tt.name ? source.slice(token.start, token.end) : undefined;
      const current: Tok = { type: token.type, name, start: token.start, end: token.end };
      for (let index = open.length - 1; index >= 0; index--) {
        const pending = open[index]!;
        pending.following.push(current);
        const verdict = settle(pending, source);
        if (verdict === 'open') continue;
        open.splice(index, 1);
        if (verdict === 'binding') return [];
        if (verdict === 'call') {
          const literal = pending.following[1]!;
          const text = source.slice(literal.start, literal.end);
          if (text.includes(MARKER)) {
            try {
              found.push({ start: literal.start, end: literal.end, code: JSON.parse(text) as string });
            } catch {
              // Not JSON.stringify's output (a `\x41` or `\'` escape): not webpack's own literal, so not ours to rewrite.
            }
          }
        }
      }
      if (isName(current, EVAL) && current.end - current.start === EVAL.length) {
        if (declaresEval(prev, beforePrev)) return [];
        if (!prev || !NOT_A_CALL_SITE.has(prev.type)) open.push({ prev, following: [] });
      }
      beforePrev = prev;
      prev = current;
    }
  } catch {
    return [];
  }
  return found.sort((a, b) => a.start - b.start);
}

/** `code` as a double-quoted JS string literal (U+2028/2029 escaped for engines that predate JSON ⊂ ECMAScript). */
export function stringLiteral(code: string): string {
  return JSON.stringify(code)
    .replaceAll(String.fromCharCode(0x2028), '\\u2028')
    .replaceAll(String.fromCharCode(0x2029), '\\u2029');
}

/** The trailing `//# sourceURL=…` comment of an eval module, which webpack's devtools key on. */
export function trailingSourceUrl(code: string): string | undefined {
  return /\/\/# sourceURL=[^\n]*\s*$/.exec(code)?.[0].trim();
}
