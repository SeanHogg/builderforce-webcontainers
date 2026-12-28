/**
 * Where an ES module's imported names are READ, so esm.ts can rewrite each read
 * into a live lookup on the exporter's namespace (`x` → `__bfwc_get(ns, "x")`)
 * instead of a snapshot taken when the import statement ran.
 *
 * es-module-lexer (esm.ts's one parser) finds import/export statements; it does
 * not see identifiers inside code. This is a TOKEN scan, not a second parser, and
 * it is deliberately conservative: a name it cannot prove is only ever read — it
 * is also declared, a parameter, a class field, assigned, or sits where the
 * grammar is ambiguous — is reported `unsafe`, and esm.ts keeps the snapshot for
 * that name, exactly as before. A scan that cannot tokenise the source (an
 * unterminated literal, a regex/division guess gone wrong) reports everything
 * unsafe.
 */

export interface LiveReference {
  name: string;
  start: number;
  end: number;
  /** `{ x }` — the property key must survive: `{ x: <live read> }`. */
  shorthand: boolean;
  /** Directly after `new`: the live read needs parentheses (`new (read)()`). */
  afterNew: boolean;
}

export interface ReferenceScan {
  references: LiveReference[];
  unsafe: Set<string>;
}

type Kind = 'ident' | 'punct' | 'opaque';
interface Token {
  kind: Kind;
  text: string;
  start: number;
  end: number;
}

const IDENT_START = /[\p{L}_$]/u;
const IDENT_PART = /[\p{L}\p{N}_$‌‍]/u;
const NUMBER = /^(?:0[xXoObB][\da-fA-F_]+n?|\d[\d_]*\.?[\d_]*(?:[eE][+-]?\d+)?n?|\.\d[\d_]*(?:[eE][+-]?\d+)?)/;
/** After these a `/` starts a regular expression. */
const REGEX_AFTER = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
/** `keyword (…) {` is not a parameter list. */
const CONTROL = new Set(['if', 'while', 'for', 'switch', 'with']);
const DECLARES = new Set(['const', 'let', 'var', 'function', 'class']);
/** An identifier may be followed directly by one of these words; by any other identifier it is a contextual keyword (`get x`, `async function`). */
const WORD_OPERATORS = new Set(['in', 'of', 'instanceof']);

class Unscannable extends Error {}

/** Tokens of `source`, with strings, templates (their `${}` code included), regexes, numbers and comments handled; throws {@link Unscannable}. */
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const braces: Array<'brace' | 'template'> = [];
  let i = 0;

  const previous = () => tokens[tokens.length - 1];
  const regexAllowed = () => {
    const prev = previous();
    if (!prev) return true;
    if (prev.kind === 'ident') return REGEX_AFTER.has(prev.text);
    if (prev.kind === 'opaque') return false;
    return !(prev.text === ')' || prev.text === ']' || prev.text === '}' || prev.text === '++' || prev.text === '--');
  };
  const push = (kind: Kind, start: number, end: number) => tokens.push({ kind, text: source.slice(start, end), start, end });

  /** From just after a backtick or a template's closing `}`: through the next `${` (true) or the closing backtick (false). */
  const templateText = (): boolean => {
    for (; i < source.length; i++) {
      const ch = source[i];
      if (ch === '\\') i++;
      else if (ch === '`') {
        i++;
        return false;
      } else if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        return true;
      }
    }
    throw new Unscannable();
  };
  const startTemplate = (from: number) => {
    const opens = templateText();
    push('opaque', from, i);
    if (opens) {
      braces.push('template');
      tokens[tokens.length - 1] = { kind: 'punct', text: '${', start: i - 2, end: i };
    }
  };

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (/\s/.test(ch)) i++;
    else if (ch === '/' && next === '/') while (i < source.length && source[i] !== '\n') i++;
    else if (ch === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2);
      if (close < 0) throw new Unscannable();
      i = close + 2;
    } else if (ch === '"' || ch === "'") {
      const start = i++;
      while (i < source.length && source[i] !== ch) {
        if (source[i] === '\n') throw new Unscannable();
        i += source[i] === '\\' ? 2 : 1;
      }
      if (i >= source.length) throw new Unscannable();
      push('opaque', start, ++i);
    } else if (ch === '`') {
      const start = i++;
      startTemplate(start);
    } else if (ch === '}' && braces[braces.length - 1] === 'template') {
      braces.pop();
      push('punct', i, i + 1);
      const start = i++;
      startTemplate(start);
    } else if (ch === '/' && regexAllowed()) {
      const start = i++;
      for (let inClass = false; ; i++) {
        const c = source[i];
        if (c === undefined || c === '\n') throw new Unscannable();
        if (c === '\\') i++;
        else if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
      }
      i++;
      while (i < source.length && IDENT_PART.test(source[i]!)) i++;
      push('opaque', start, i);
    } else if (/\d/.test(ch) || (ch === '.' && /\d/.test(next ?? ''))) {
      const match = NUMBER.exec(source.slice(i, i + 80));
      if (!match) throw new Unscannable();
      push('opaque', i, i + match[0].length);
      i += match[0].length;
    } else if (IDENT_START.test(ch) || ch === '#') {
      const start = i++;
      while (i < source.length && IDENT_PART.test(source[i]!)) i++;
      push(ch === '#' ? 'opaque' : 'ident', start, i); // `#field` is never an import
    } else {
      const text =
        source.startsWith('=>', i) ? '=>'
        : source.startsWith('...', i) ? '...'
        : source.startsWith('++', i) ? '++'
        : source.startsWith('--', i) ? '--'
        : source.startsWith('?.', i) && !/\d/.test(source[i + 2] ?? '') ? '?.'
        : ch;
      if (text === '{') braces.push('brace');
      else if (text === '}') braces.pop();
      push('punct', i, i + text.length);
      i += text.length;
    }
  }
  return tokens;
}

/** For each opening bracket, the index of its closing one. */
function matchBrackets(tokens: Token[]): Map<number, number> {
  const matches = new Map<number, number>();
  const open: number[] = [];
  tokens.forEach((token, index) => {
    if (token.kind !== 'punct') return;
    if (token.text === '(' || token.text === '[' || token.text === '{' || token.text === '${') open.push(index);
    else if (token.text === ')' || token.text === ']' || token.text === '}') {
      const opener = open.pop();
      if (opener !== undefined) matches.set(opener, index);
    }
  });
  return matches;
}

/** `(…)` that declares parameters: before `=>`, or before a body `{` after a name/`]`/`function`/`catch`. */
function isParameterList(tokens: Token[], open: number, close: number): boolean {
  const after = tokens[close + 1];
  if (after?.text === '=>' && after.kind === 'punct') return true;
  if (after?.text !== '{' || after.kind !== 'punct') return false;
  const before = tokens[open - 1];
  if (!before) return false;
  if (before.kind === 'ident') return !CONTROL.has(before.text);
  return before.kind === 'punct' && before.text === ']';
}

const VALUE_KEYWORDS = new Set(['return', 'typeof', 'void', 'delete', 'await', 'yield', 'in', 'of', 'case', 'throw', 'default', 'instanceof']);
const VALUE_PUNCT = new Set(['(', '[', ',', ':', '=', '?', '!', '~', '+', '-', '*', '/', '%', '&', '|', '^', '<', '>', '...', '${']);

/** Is the `{` at `open` provably an object literal (it follows something that expects a value)? A block, class body or unknown position is not. */
function opensObjectLiteral(tokens: Token[], open: number): boolean {
  const before = tokens[open - 1];
  if (!before) return false;
  return before.kind === 'ident' ? VALUE_KEYWORDS.has(before.text) : before.kind === 'punct' && VALUE_PUNCT.has(before.text);
}

function hasNewline(text: string, start: number, end: number): boolean {
  for (let at = start; at < end; at++) if (text.charCodeAt(at) === 10) return true;
  return false;
}

const isPunct = (token: Token | undefined, text: string) => token?.kind === 'punct' && token.text === text;

/**
 * Every read of one of `names` in `source`, outside `skip` (spans esm.ts rewrites
 * itself: import/export statements). Names that cannot be proven read-only are `unsafe`.
 */
export function scanReferences(source: string, names: ReadonlySet<string>, skip: ReadonlyArray<readonly [number, number]>): ReferenceScan {
  const references: LiveReference[] = [];
  const unsafe = new Set<string>();
  if (!names.size) return { references, unsafe };
  let tokens: Token[];
  try {
    tokens = tokenize(source);
  } catch (error) {
    if (!(error instanceof Unscannable)) throw error;
    return { references, unsafe: new Set(names) };
  }
  const matches = matchBrackets(tokens);
  const params = new Set<number>();
  for (const [open, close] of matches) if (tokens[open]!.text === '(' && isParameterList(tokens, open, close)) params.add(open);
  // `catch (e)` has no body-brace test of its own beyond the rule above; `const { a } = …` / `let [a] = …` bind names too.
  const bindings = new Set(params);
  tokens.forEach((token, index) => {
    if (token.kind === 'ident' && (token.text === 'const' || token.text === 'let' || token.text === 'var') && (isPunct(tokens[index + 1], '{') || isPunct(tokens[index + 1], '['))) {
      const close = matches.get(index + 1);
      if (close !== undefined) bindings.add(index + 1);
    }
  });

  const enclosing: number[] = [];
  let bindingDepth = 0;
  // Tokens arrive in order. Discard each completed import/export span just once.
  const spans = [...skip].sort(([a], [b]) => a - b);
  let cursor = 0;
  const skipped = (at: number) => {
    while (cursor < spans.length && spans[cursor]![1] <= at) cursor++;
    return cursor < spans.length && spans[cursor]![0] <= at;
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.kind === 'punct') {
      if (token.text === '(' || token.text === '[' || token.text === '{' || token.text === '${') {
        enclosing.push(index);
        if (bindings.has(index)) bindingDepth++;
      } else if (token.text === ')' || token.text === ']' || token.text === '}') {
        const open = enclosing.pop();
        if (open !== undefined && bindings.has(open)) bindingDepth--;
      }
      continue;
    }
    if (token.kind !== 'ident' || !names.has(token.text) || skipped(token.start)) continue;
    const prev = tokens[index - 1];
    const following = tokens[index + 1];
    if (isPunct(prev, '.') || isPunct(prev, '?.')) continue; // a property name
    // An object key, or a statement label: `:` after a name that begins a member or a statement (a ternary's `:` follows an expression, a `case`'s follows `case`).
    if (isPunct(following, ':') && (!prev || isPunct(prev, '{') || isPunct(prev, ',') || isPunct(prev, ';') || isPunct(prev, '}'))) continue;
    const name = token.text;
    const declares = prev?.kind === 'ident' && DECLARES.has(prev.text);
    if (!declares && isPunct(following, '(') && params.has(index + 1)) continue; // `name(…) {` defines a method: not a read
    const declared =
      declares ||
      isPunct(following, '=>') ||
      (isPunct(following, '=') && !isPunct(tokens[index + 2], '=')) ||
      // Another word right after it on the same line is a contextual keyword (`get x`, `async function`); on the next line it is just the next statement.
      (following?.kind === 'ident' && !WORD_OPERATORS.has(following.text) && !hasNewline(source, token.end, following.start)) ||
      ((isPunct(prev, '{') || isPunct(prev, ';') || isPunct(prev, '}')) && isPunct(following, ';')) ||
      bindingDepth > 0;
    if (declared) {
      unsafe.add(name);
      continue;
    }
    const top = enclosing[enclosing.length - 1];
    const inBraces = top !== undefined && tokens[top]!.text === '{';
    const shorthand = inBraces && (isPunct(prev, '{') || isPunct(prev, ',')) && (isPunct(following, ',') || isPunct(following, '}'));
    // `{ a, x }` is only `{ a, x: read }` when the brace is an object literal; as a block statement that would be invalid code.
    if (shorthand && !opensObjectLiteral(tokens, top!)) {
      unsafe.add(name);
      continue;
    }
    references.push({ name, start: token.start, end: token.end, shorthand, afterNew: prev?.kind === 'ident' && prev.text === 'new' });
  }
  return { references, unsafe };
}
