/**
 * A small scanner that rewrites identifier / member-expression chains
 * (`process.env.NODE_ENV`, `import.meta.url`) in JavaScript and never touches
 * strings, template-literal text, comments, regex literals, property names
 * (`a.DEBUG`, `obj. DEBUG`, `#DEBUG`), object keys, destructuring patterns,
 * labels, or class member names (`DEBUG() {}`, `get DEBUG2() {}`, `static x`).
 * Template `${…}` expressions ARE code and are scanned. An object-literal
 * shorthand entry (`{ DEBUG }`) is reported as `shorthand`, so the caller can
 * expand it to `DEBUG: <value>` as esbuild does.
 *
 * It is a scanner, not a parser. Its heuristics: regex-vs-division is decided by
 * the previous significant token (a keyword such as `return` starts a regex), and
 * a `{` is classified as a class body, destructuring pattern, block or object
 * literal from what precedes it and, for patterns, from what follows its
 * matching `}` (`=`, or `)` then `=>` / `{`).
 */

export interface ChainSite {
  /** The whole dotted chain at this position, e.g. `process.env.NODE_ENV.length`. */
  chain: string;
  /** An object-literal shorthand entry (`{ DEBUG }`): a replacement must be written `DEBUG: <value>`. */
  shorthand: boolean;
}

/** A replacement for the first `length` characters of the chain. */
export interface ChainReplacement {
  length: number;
  text: string;
}

type Frame = 'B' | 'O' | 'P' | 'C' | '(' | '[' | '${';

const ID_START = /[\p{ID_Start}$_]/u;
const ID_PART = /[\p{ID_Continue}$‌‍]/u;
const REGEX_AFTER = '(,=:[!&|?{};+-*%<>~^';
const REGEX_AFTER_WORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const BLOCK_AFTER_WORDS = new Set(['else', 'try', 'finally', 'do']);
const MEMBER_MODIFIERS = new Set(['get', 'set', 'static', 'async']);

/** Length (in UTF-16 units) of the identifier character at `at`, or 0. */
function identLength(code: string, at: number, start: boolean): number {
  const cp = code.codePointAt(at);
  if (cp === undefined) return 0;
  const ch = String.fromCodePoint(cp);
  return (start ? ID_START : ID_PART).test(ch) ? ch.length : 0;
}

/** Index of the `}` matching the `{` at `open`, or -1. Strings and comments are skipped; template text is not understood. */
function matchingBrace(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i]!;
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < code.length && code[i] !== c; i += code[i] === '\\' ? 2 : 1);
    } else if (c === '/' && code[i + 1] === '/') {
      const end = code.indexOf('\n', i);
      if (end < 0) return -1;
      i = end;
    } else if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      if (end < 0) return -1;
      i = end + 1;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

const skipSpace = (code: string, at: number): number => {
  while (at < code.length && /\s/.test(code[at]!)) at++;
  return at;
};

/** Is the `{` at `open` a destructuring pattern, judged by what follows its `}`? */
function closesAsPattern(code: string, open: number): boolean {
  const close = matchingBrace(code, open);
  if (close < 0) return false;
  const at = skipSpace(code, close + 1);
  if (code[at] === '=' && code[at + 1] !== '=' && code[at + 1] !== '>') return true;
  if (code[at] === ')') {
    const after = skipSpace(code, at + 1);
    return (code[after] === '=' && code[after + 1] === '>') || code[after] === '{';
  }
  return false;
}

export function rewriteIdentifierChains(code: string, visit: (site: ChainSite) => ChainReplacement | undefined): string {
  const n = code.length;
  const stack: Frame[] = [];
  let out = '';
  let i = 0;
  let prevSig = '';
  let prevSig2 = '';
  /** The previous significant token, when it was a bare word. */
  let prevWord = '';
  /** Stack depth at which a `class` keyword was seen and its body `{` is awaited. */
  let classDepth = -1;

  const setPrev = (sig: string, word = ''): void => {
    prevSig2 = prevSig;
    prevSig = sig;
    prevWord = word;
  };

  /** Copy template text from `i` up to the closing backtick or a `${`. */
  const templateText = (): void => {
    while (i < n) {
      const c = code[i]!;
      if (c === '\\') {
        out += code.slice(i, i + 2);
        i += 2;
      } else if (c === '`') {
        out += c;
        i++;
        setPrev('`');
        return;
      } else if (c === '$' && code[i + 1] === '{') {
        out += '${';
        i += 2;
        stack.push('${');
        setPrev('{');
        return;
      } else {
        out += c;
        i++;
      }
    }
  };

  const classify = (open: number): Frame => {
    const top = stack[stack.length - 1];
    if (classDepth === stack.length) {
      classDepth = -1;
      return 'C';
    }
    if (prevWord === 'const' || prevWord === 'let' || prevWord === 'var') return 'P';
    if (top === 'P') return 'P';
    if (closesAsPattern(code, open)) return 'P';
    if (prevSig === '' || prevSig === ')' || prevSig === ';' || prevSig === '{' || prevSig === '}' || (prevSig === '>' && prevSig2 === '=') || BLOCK_AFTER_WORDS.has(prevWord)) return 'B';
    return 'O';
  };

  while (i < n) {
    const c = code[i]!;
    const next = code[i + 1];
    if (c === '/' && next === '/') {
      const end = code.indexOf('\n', i);
      const stop = end < 0 ? n : end;
      out += code.slice(i, stop);
      i = stop;
    } else if (c === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      out += code.slice(i, stop);
      i = stop;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && code[j] !== c && code[j] !== '\n') j += code[j] === '\\' ? 2 : 1;
      out += code.slice(i, j + 1);
      i = j + 1;
      setPrev(c);
    } else if (c === '`') {
      out += c;
      i++;
      templateText();
    } else if (c === '}' && stack[stack.length - 1] === '${') {
      stack.pop();
      out += c;
      i++;
      templateText();
    } else if (c === '/' && (prevSig === '' || REGEX_AFTER.includes(prevSig) || REGEX_AFTER_WORDS.has(prevWord))) {
      let j = i + 1;
      let inClass = false;
      while (j < n && code[j] !== '\n') {
        const d = code[j]!;
        if (d === '\\') j += 2;
        else if (d === '[') (inClass = true), j++;
        else if (d === ']') (inClass = false), j++;
        else if (d === '/' && !inClass) break;
        else j++;
      }
      j++;
      while (j < n && identLength(code, j, false)) j += identLength(code, j, false);
      out += code.slice(i, j);
      i = j;
      setPrev(')');
    } else if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w.]/.test(code[j]!)) j++;
      out += code.slice(i, j);
      i = j;
      setPrev('0');
    } else if (identLength(code, i, true)) {
      let j = i;
      for (;;) {
        for (let w = identLength(code, j, j === i || code[j - 1] === '.'); w; w = identLength(code, j, false)) j += w;
        if (code[j] === '.' && identLength(code, j + 1, true)) j++;
        else break;
      }
      const chain = code.slice(i, j);
      const simple = !chain.includes('.');
      // A property (`a().b`, `a?.b`, `obj. b`) or a private name (`#b`): never a reference. `...b` is a spread.
      const property = (prevSig === '.' && prevSig2 !== '.') || prevSig === '#';
      const top = stack[stack.length - 1];
      const k = skipSpace(code, j);
      const following = code[k];
      // A class member name or its modifier (`DEBUG() {}`, `get DEBUG2() {}`, `static x`).
      const member = top === 'C' && (prevSig === '{' || prevSig === '}' || prevSig === ';' || prevSig === '*' || MEMBER_MODIFIERS.has(prevWord));
      // A key (`{ DEBUG: 1 }`), or a label (`DEBUG: for (;;) {}`).
      const keyOrLabel = following === ':' && (top === 'O' || top === 'P' || prevSig === '' || prevSig === ';' || prevSig === '{' || prevSig === '}') && prevSig !== '?';
      const inPattern = top === 'P' && (prevSig === '{' || prevSig === ',');
      const shorthand = top === 'O' && simple && (prevSig === '{' || prevSig === ',') && (following === ',' || following === '}');
      const skip = property || member || keyOrLabel || inPattern;
      const hit = skip ? undefined : visit({ chain, shorthand });
      if (hit) {
        const text = shorthand && hit.length === chain.length ? `${chain}: ${hit.text}` : hit.text;
        out += text + chain.slice(hit.length);
        setPrev(chain.length > hit.length ? chain[chain.length - 1]! : (text[text.length - 1] ?? prevSig));
      } else {
        out += chain;
        setPrev(chain[chain.length - 1]!, simple && !property ? chain : '');
      }
      if (!property && chain === 'class') classDepth = stack.length;
      i = j;
    } else {
      if (c === '{') stack.push(classify(i));
      else if (c === '(' || c === '[') stack.push(c);
      else if (c === '}' || c === ')' || c === ']') stack.pop();
      out += c;
      i++;
      if (!/\s/.test(c)) setPrev(c);
    }
  }
  return out;
}
