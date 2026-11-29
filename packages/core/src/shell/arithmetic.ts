/**
 * Shell arithmetic: the evaluator behind `$(( … ))`. Pure — variables come and
 * go through the two callbacks — so it is tested on its own.
 *
 * 64-bit signed integers (BigInt, wrapped), bash's operators and precedence, high
 * to low: `++ --` postfix; `++ --` prefix and unary `+ - ! ~`; `**` (right
 * associative, below the prefix operators); `* / %`; `+ -`; `<< >>`; `< <= > >=`; `== !=`; `&`; `^`; `|`;
 * `&&`; `||`; `?:`; `= += -= *= /= %= <<= >>= &= ^= |=`; `,`. Parentheses group.
 * A bare name is a variable: unset or empty is 0, a value that is itself an
 * expression is evaluated (`a=1+2` makes `$((a*2))` 6). Literals: decimal,
 * `0x` hex, leading-`0` octal, `base#digits`.
 */

export class ArithmeticError extends Error {}

export interface ArithmeticVariables {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
}

type Node =
  | { t: 'num'; value: bigint }
  | { t: 'var'; name: string }
  | { t: 'unary'; op: string; operand: Node }
  | { t: 'binary'; op: string; left: Node; right: Node }
  | { t: 'ternary'; test: Node; yes: Node; no: Node }
  | { t: 'assign'; op: string; name: string; value: Node }
  | { t: 'step'; delta: bigint; name: string; prefix: boolean };

const wrap = (value: bigint) => BigInt.asIntN(64, value);
const MAX_VARIABLE_DEPTH = 16;

const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '^=', '|=']);
/** Binary operators, loosest first; `**` is handled with the unary level. */
const LEVELS: string[][] = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '<=', '>', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
const OPERATORS = ['<<=', '>>=', '**', '++', '--', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '+=', '-=', '*=', '/=', '%=', '&=', '^=', '|=', '+', '-', '*', '/', '%', '<', '>', '&', '|', '^', '!', '~', '?', ':', '=', ',', '(', ')'];

interface Token {
  kind: 'num' | 'name' | 'op';
  text: string;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < source.length;) {
    const rest = source.slice(i);
    const space = /^\s+/.exec(rest);
    if (space) {
      i += space[0].length;
      continue;
    }
    const number = /^(?:\d+#[0-9a-zA-Z@_]+|0[xX][0-9a-fA-F]+|\d+)/.exec(rest);
    if (number) {
      tokens.push({ kind: 'num', text: number[0] });
      i += number[0].length;
      continue;
    }
    const name = /^[A-Za-z_]\w*/.exec(rest);
    if (name) {
      tokens.push({ kind: 'name', text: name[0] });
      i += name[0].length;
      continue;
    }
    const op = OPERATORS.find((o) => rest.startsWith(o));
    if (!op) throw new ArithmeticError(`${source.trim()}: syntax error: invalid arithmetic operator (error token is "${rest}")`);
    tokens.push({ kind: 'op', text: op });
    i += op.length;
  }
  return tokens;
}

/** A numeric literal's value, or undefined when it is not one (`08`, `3#9`). */
function literal(text: string): bigint | undefined {
  if (/^0[xX]/.test(text)) return BigInt(text);
  const based = /^(\d+)#(.+)$/.exec(text);
  if (based) {
    const base = Number(based[1]);
    if (base < 2 || base > 64) return undefined;
    const digits = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_';
    let value = 0n;
    for (const ch of based[2]!) {
      // Up to base 36 letters are case-insensitive; beyond it lower case comes first, then upper.
      const digit = base <= 36 ? digits.indexOf(ch.toLowerCase()) : digits.indexOf(ch);
      if (digit < 0 || digit >= base) return undefined;
      value = value * BigInt(base) + BigInt(digit);
    }
    return value;
  }
  if (/^0\d+$/.test(text)) return /^[0-7]+$/.test(text) ? BigInt('0o' + text.slice(1)) : undefined;
  return BigInt(text);
}

class Parser {
  private at = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly source: string,
  ) {}

  parse(): Node {
    if (!this.tokens.length) return { t: 'num', value: 0n };
    const node = this.comma();
    const extra = this.tokens[this.at];
    if (extra) throw this.syntax(extra.text);
    return node;
  }

  private syntax(token: string): ArithmeticError {
    return new ArithmeticError(`${this.source.trim()}: syntax error: ${token ? 'unexpected token' : 'operand expected'} (error token is "${token}")`);
  }

  private peek(): Token | undefined {
    return this.tokens[this.at];
  }

  private take(op: string): boolean {
    const token = this.peek();
    if (token?.kind === 'op' && token.text === op) {
      this.at++;
      return true;
    }
    return false;
  }

  private comma(): Node {
    let node = this.assignment();
    while (this.take(',')) node = { t: 'binary', op: ',', left: node, right: this.assignment() };
    return node;
  }

  private assignment(): Node {
    const token = this.peek();
    const op = this.tokens[this.at + 1];
    if (token?.kind === 'name' && op?.kind === 'op' && ASSIGN_OPS.has(op.text)) {
      this.at += 2;
      return { t: 'assign', op: op.text, name: token.text, value: this.assignment() };
    }
    return this.ternary();
  }

  private ternary(): Node {
    const test = this.binary(0);
    if (!this.take('?')) return test;
    const yes = this.assignment();
    if (!this.take(':')) throw this.syntax(this.peek()?.text ?? '');
    return { t: 'ternary', test, yes, no: this.assignment() };
  }

  private binary(level: number): Node {
    if (level === LEVELS.length) return this.exponent();
    let left = this.binary(level + 1);
    for (let token = this.peek(); token?.kind === 'op' && LEVELS[level]!.includes(token.text); token = this.peek()) {
      this.at++;
      left = { t: 'binary', op: token.text, left, right: this.binary(level + 1) };
    }
    return left;
  }

  /** `**` is right associative and looser than the prefix operators, as in bash (`-2**2` is 4, `2**-1` an error). */
  private exponent(): Node {
    const base = this.unary();
    return this.take('**') ? { t: 'binary', op: '**', left: base, right: this.exponent() } : base;
  }

  private unary(): Node {
    const token = this.peek();
    if (token?.kind === 'op' && (token.text === '++' || token.text === '--')) {
      this.at++;
      const name = this.peek();
      if (name?.kind !== 'name') throw this.syntax(name?.text ?? '');
      this.at++;
      return { t: 'step', delta: token.text === '++' ? 1n : -1n, name: name.text, prefix: true };
    }
    if (token?.kind === 'op' && ['+', '-', '!', '~'].includes(token.text)) {
      this.at++;
      return { t: 'unary', op: token.text, operand: this.unary() };
    }
    return this.postfix();
  }

  private postfix(): Node {
    const token = this.peek();
    if (!token) throw this.syntax('');
    this.at++;
    if (token.kind === 'num') {
      const value = literal(token.text);
      if (value === undefined) throw new ArithmeticError(`${this.source.trim()}: value too great for base (error token is "${token.text}")`);
      return { t: 'num', value };
    }
    if (token.kind === 'name') {
      const next = this.peek();
      if (next?.kind === 'op' && (next.text === '++' || next.text === '--')) {
        this.at++;
        return { t: 'step', delta: next.text === '++' ? 1n : -1n, name: token.text, prefix: false };
      }
      return { t: 'var', name: token.text };
    }
    if (token.text === '(') {
      const inner = this.comma();
      if (!this.take(')')) throw this.syntax(this.peek()?.text ?? '');
      return inner;
    }
    throw this.syntax(token.text);
  }
}

function apply(op: string, a: bigint, b: bigint, source: string): bigint {
  switch (op) {
    case '+': return a + b;
    case '-': return a - b;
    case '*': return a * b;
    case '/':
    case '%':
      if (b === 0n) throw new ArithmeticError(`${source.trim()}: division by 0 (error token is "${b}")`);
      return op === '/' ? a / b : a % b;
    case '**':
      if (b < 0n) throw new ArithmeticError(`${source.trim()}: exponent less than 0 (error token is "${b}")`);
      return a ** b;
    case '<<': return a << (b & 63n);
    case '>>': return a >> (b & 63n);
    case '<': return a < b ? 1n : 0n;
    case '<=': return a <= b ? 1n : 0n;
    case '>': return a > b ? 1n : 0n;
    case '>=': return a >= b ? 1n : 0n;
    case '==': return a === b ? 1n : 0n;
    case '!=': return a !== b ? 1n : 0n;
    case '&': return a & b;
    case '|': return a | b;
    case '^': return a ^ b;
    default: throw new ArithmeticError(`${source.trim()}: syntax error: unknown operator "${op}"`);
  }
}

function evaluate(source: string, variables: ArithmeticVariables, depth: number): bigint {
  if (depth > MAX_VARIABLE_DEPTH) throw new ArithmeticError(`${source.trim()}: expression recursion level exceeded`);
  const read = (name: string): bigint => {
    const text = variables.get(name)?.trim();
    return text ? evaluate(text, variables, depth + 1) : 0n;
  };
  const write = (name: string, value: bigint): bigint => {
    variables.set(name, String(wrap(value)));
    return wrap(value);
  };
  const run = (node: Node): bigint => {
    switch (node.t) {
      case 'num': return node.value;
      case 'var': return read(node.name);
      case 'unary': {
        const value = run(node.operand);
        return node.op === '-' ? wrap(-value) : node.op === '!' ? (value === 0n ? 1n : 0n) : node.op === '~' ? wrap(~value) : value;
      }
      case 'ternary': return run(node.test) !== 0n ? run(node.yes) : run(node.no);
      case 'step': {
        const before = read(node.name);
        const after = write(node.name, before + node.delta);
        return node.prefix ? after : before;
      }
      case 'assign': {
        const value = run(node.value);
        return write(node.name, node.op === '=' ? value : apply(node.op.slice(0, -1), read(node.name), value, source));
      }
      case 'binary': {
        if (node.op === ',') {
          run(node.left);
          return run(node.right);
        }
        if (node.op === '&&') return run(node.left) !== 0n && run(node.right) !== 0n ? 1n : 0n;
        if (node.op === '||') return run(node.left) !== 0n || run(node.right) !== 0n ? 1n : 0n;
        return wrap(apply(node.op, run(node.left), run(node.right), source));
      }
    }
  };
  return run(new Parser(tokenize(source), source).parse());
}

/** The value of `expression` as the decimal text `$(( ))` expands to; throws {@link ArithmeticError}. */
export function evaluateArithmetic(expression: string, variables: ArithmeticVariables): string {
  return String(evaluate(expression, variables, 0));
}
