import { describe, expect, it } from 'vitest';
import { scanReferences } from '../../src/node/esmReferences.js';

const names = (...list: string[]) => new Set(list);
/** The text of each reference found for `x`, with what marks it. */
const scan = (source: string, skip: Array<[number, number]> = []) => {
  const { references, unsafe } = scanReferences(source, names('x'), skip);
  return { count: references.length, unsafe: [...unsafe], shorthand: references.map((r) => r.shorthand), afterNew: references.map((r) => r.afterNew) };
};

describe('scanReferences', () => {
  it('finds plain reads: calls, arguments, members, operators, spreads, computed keys', () => {
    expect(scan('f(x); x.y; x[0]; a = x + 1; [...x]; o[x]; typeof x; x?.y;').count).toBe(8);
  });

  it('ignores property names, object keys, labels and method definitions', () => {
    expect(scan('a.x; a?.x; ({ x: 1 }); x: for (;;) {} class A { x() {} get x() { return 1; } }')).toMatchObject({ count: 0, unsafe: [] });
  });

  it('ignores text in strings, templates (outside ${}), comments, regexes and private names', () => {
    const source = "'x'; \"x\"; `x ${1} x`; // x\n/* x */ /x/.test(a); this.#x;";
    expect(scan(source).count).toBe(0);
  });

  it('finds a read inside a template substitution', () => {
    expect(scan('`a ${x} b ${ { k: x } } c`').count).toBe(2);
  });

  it('tells division from a regex after a name, a number, a paren, and ++', () => {
    expect(scan('const r = x / 2 / 3; const s = (1) / x / 2; i++ / x / 2;').count).toBe(3);
  });

  it('regression: `{ a, x }` is live only as an object literal; as a block statement the name falls back to its snapshot', () => {
    expect(scan('({ a, x });')).toMatchObject({ count: 1, shorthand: [true], unsafe: [] });
    expect(scan('const o = { a, x };')).toMatchObject({ count: 1, shorthand: [true], unsafe: [] });
    expect(scan('f({ k: { a, x } });')).toMatchObject({ count: 1, unsafe: [] });
    for (const source of ['if (c) { a, x }', 'function f() { a, x }', '{ a, x }', 'const g = () => { a, x };']) {
      expect(scan(source), source).toMatchObject({ count: 0, unsafe: ['x'] });
    }
  });

  it('marks shorthand properties and `new x`', () => {
    expect(scan('const o = { x, y }; const p = { a, x };')).toMatchObject({ count: 2, shorthand: [true, true] });
    expect(scan('new x();')).toMatchObject({ count: 1, afterNew: [true] });
  });

  it('reports a name unsafe when it is declared, a parameter, a field, assigned, or a contextual keyword', () => {
    for (const source of [
      'function f(x) {}',
      'const f = (a, x) => 1;',
      'const f = x => 1;',
      'function f() { const x = 1; }',
      'function f() { let [x] = a; }',
      'const { x } = a;',
      'class A { x = 1; }',
      'try {} catch (x) {}',
      'function x() {}',
      'class A { static async x() {} } x = 1;',
    ]) {
      expect(scan(source).unsafe, source).toEqual(['x']);
    }
  });

  it('does not treat a call or a control statement as a parameter list', () => {
    expect(scan('if (x) { y(); } while (x) {} for (const a of x) {} switch (x) {} f(x);')).toMatchObject({ count: 5, unsafe: [] });
  });

  it('skips the spans esm.ts rewrites itself', () => {
    const source = 'import { x } from "m"; f(x);';
    expect(scan(source, [[0, source.indexOf('f(')]]).count).toBe(1);
  });

  it('reports every name unsafe when the source cannot be tokenised', () => {
    expect(scan("const s = 'unterminated\nf(x);").unsafe).toEqual(['x']);
  });

  it('is empty with no names', () => {
    expect(scanReferences('f(x)', new Set(), [])).toEqual({ references: [], unsafe: new Set() });
  });
});
