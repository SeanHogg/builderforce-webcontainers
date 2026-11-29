import { describe, expect, it } from 'vitest';
import { ArithmeticError, evaluateArithmetic } from '../../src/shell/arithmetic.js';

function evaluate(expression: string, initial: Record<string, string> = {}): { value: string; vars: Record<string, string> } {
  const vars = { ...initial };
  const value = evaluateArithmetic(expression, { get: (name) => vars[name], set: (name, v) => void (vars[name] = v) });
  return { value, vars };
}
const value = (expression: string, vars?: Record<string, string>) => evaluate(expression, vars).value;

describe('evaluateArithmetic', () => {
  it('does integer arithmetic with bash precedence and parentheses', () => {
    expect(value('1 + 2 * 3')).toBe('7');
    expect(value('(1 + 2) * 3')).toBe('9');
    expect(value('10 - 4 - 3')).toBe('3');
    expect(value('2 + 3 * 4 - 6 / 2')).toBe('11');
  });

  it('truncates division toward zero and takes the dividend\'s sign for %', () => {
    expect(value('7 / 2')).toBe('3');
    expect(value('-7 / 2')).toBe('-3');
    expect(value('7 % 3')).toBe('1');
    expect(value('-7 % 3')).toBe('-1');
  });

  it('** is right associative and looser than a prefix minus, as in bash', () => {
    expect(value('2 ** 10')).toBe('1024');
    expect(value('2 ** 3 ** 2')).toBe('512');
    expect(value('-2 ** 2')).toBe('4');
    expect(value('2 * 3 ** 2')).toBe('18');
  });

  it('compares to 1 or 0 and supports logical and bitwise operators', () => {
    expect(value('3 < 4')).toBe('1');
    expect(value('3 >= 4')).toBe('0');
    expect(value('5 == 5')).toBe('1');
    expect(value('5 != 5')).toBe('0');
    expect(value('1 && 0')).toBe('0');
    expect(value('0 || 7')).toBe('1');
    expect(value('!0')).toBe('1');
    expect(value('6 & 3')).toBe('2');
    expect(value('6 | 3')).toBe('7');
    expect(value('6 ^ 3')).toBe('5');
    expect(value('~0')).toBe('-1');
    expect(value('1 << 4')).toBe('16');
    expect(value('256 >> 4')).toBe('16');
  });

  it('has a ternary and a comma', () => {
    expect(value('1 ? 10 : 20')).toBe('10');
    expect(value('0 ? 10 : 20')).toBe('20');
    expect(value('1, 2, 3')).toBe('3');
  });

  it('only evaluates the branch it takes', () => {
    expect(value('0 && 1 / 0')).toBe('0');
    expect(value('1 || 1 / 0')).toBe('1');
    expect(value('1 ? 5 : 1 / 0')).toBe('5');
  });

  it('reads variables: unset and empty are 0, a value that is an expression is evaluated', () => {
    expect(value('x + 1', { x: '4' })).toBe('5');
    expect(value('missing + 1')).toBe('1');
    expect(value('blank * 3', { blank: '' })).toBe('0');
    expect(value('a * 2', { a: '1+2' })).toBe('6');
    expect(value('a + b', { a: 'b', b: '5' })).toBe('10');
  });

  it('assigns, compounds and steps variables', () => {
    expect(evaluate('x = 5')).toEqual({ value: '5', vars: { x: '5' } });
    expect(evaluate('x += 3', { x: '2' })).toEqual({ value: '5', vars: { x: '5' } });
    expect(evaluate('i++', { i: '1' })).toEqual({ value: '1', vars: { i: '2' } });
    expect(evaluate('++i', { i: '1' })).toEqual({ value: '2', vars: { i: '2' } });
    expect(evaluate('i--', { i: '1' })).toEqual({ value: '1', vars: { i: '0' } });
    expect(evaluate('a = b = 4')).toEqual({ value: '4', vars: { a: '4', b: '4' } });
    expect(evaluate('x *= 2 + 1', { x: '2' }).vars.x).toBe('6');
  });

  it('reads hex, octal and base#n literals', () => {
    expect(value('0x1F')).toBe('31');
    expect(value('010')).toBe('8');
    expect(value('2#101')).toBe('5');
    expect(value('16#ff')).toBe('255');
  });

  it('wraps to 64 bits like bash', () => {
    expect(value('9223372036854775807 + 1')).toBe('-9223372036854775808');
    expect(value('2 ** 63')).toBe('-9223372036854775808');
  });

  it('is 0 for an empty expression', () => {
    expect(value('')).toBe('0');
    expect(value('   ')).toBe('0');
  });

  it('reports division by zero, negative exponents, bad literals and syntax errors', () => {
    expect(() => value('1 / 0')).toThrow(ArithmeticError);
    expect(() => value('1 % 0')).toThrow(/division by 0/);
    expect(() => value('2 ** -1')).toThrow(/exponent less than 0/);
    expect(() => value('08')).toThrow(/value too great for base/);
    expect(() => value('1 +')).toThrow(/syntax error/);
    expect(() => value('(1 + 2')).toThrow(/syntax error/);
    expect(() => value('1 2')).toThrow(/syntax error/);
    expect(() => value('1 @ 2')).toThrow(/invalid arithmetic operator/);
  });

  it('stops a variable that refers to itself', () => {
    expect(() => value('a', { a: 'a + 1' })).toThrow(/recursion/);
  });
});
