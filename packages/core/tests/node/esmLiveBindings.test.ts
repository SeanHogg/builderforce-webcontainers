/**
 * ES module live bindings: an imported name reads through the exporter's
 * namespace each time, so cycles and `export let` updates are observed.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { esmReady, esmToCjs } from '../../src/node/esm.js';
import { runNode } from './helpers.js';

beforeAll(async () => {
  await esmReady;
});

describe('esm live bindings', () => {
  it('a cycle sees the initialised value once the other module finished (it read undefined before)', async () => {
    const { output, code } = await runNode(
      {
        'a.mjs': `import { b, readA } from './b.mjs'; export const a = 'A'; console.log(b, readA());`,
        'b.mjs': `import { a } from './a.mjs'; export const b = 'B'; export function readA() { return a; }`,
      },
      'a.mjs',
    );
    expect(code).toBe(0);
    expect(output).toBe('B A\n');
  });

  it('an `export let` updated later is observed by the importer, directly and through a re-export', async () => {
    const { output } = await runNode(
      {
        'lib.mjs': `export let n = 0; export function inc() { n++; }`,
        'reexport.mjs': `import { n } from './lib.mjs'; export { n };`,
        'main.mjs': `
          import { n, inc } from './lib.mjs';
          import { n as again } from './reexport.mjs';
          console.log(n, again);
          inc();
          console.log(n, again);
        `,
      },
      'main.mjs',
    );
    expect(output).toBe('0 0\n1 1\n');
  });

  it('a default import is live too', async () => {
    const { output } = await runNode(
      {
        'lib.mjs': `let current = 'one'; export default function get() { return current; } export function set(v) { current = v; }`,
        'main.mjs': `import get, { set } from './lib.mjs'; console.log(get()); set('two'); console.log(get());`,
      },
      'main.mjs',
    );
    expect(output).toBe('one\ntwo\n');
  });

  it('keeps `this` undefined for an imported function call, and supports new, shorthand and member reads', async () => {
    const { output } = await runNode(
      {
        'lib.mjs': `export class Cls { x = 7 } export function fn() { return this === undefined; } export const obj = { k: 'v' };`,
        'main.mjs': `
          import { Cls, fn, obj } from './lib.mjs';
          const box = { Cls, fn };
          console.log(new Cls().x, fn(), typeof box.Cls, box.fn === fn, obj.k, obj?.k, new (class extends Cls {})().x);
        `,
      },
      'main.mjs',
    );
    expect(output).toBe('7 true function true v v 7\n');
  });

  it('leaves names alone that are shadowed (parameters, class fields, labels, keys) and text inside strings, comments and templates', async () => {
    const { output } = await runNode(
      {
        'lib.mjs': `export const v = 'V';`,
        'main.mjs': `
          import { v } from './lib.mjs';
          function f(v) { return v + 1; }
          const g = (v) => v * 2;
          class K { v = 5; m() { return this.v; } }
          const o = { v: 'key', w: v };
          // v
          console.log(f(1), g(2), new K().m(), o.v, o.w, ((v) => v)(9), 'v', \`\${v} v\`, /v/.test('v'), 4 / 2 / 1);
        `,
      },
      'main.mjs',
    );
    expect(output).toBe('2 4 5 key V 9 v V v true 2\n');
  });

  it('works for source without semicolons', async () => {
    const { output } = await runNode(
      {
        'foo.mjs': `export default 'foo'`,
        'main.mjs': `import foo from './foo.mjs'\nconst a = foo\nconst b = 1\nconsole.log(a, b)`,
      },
      'main.mjs',
    );
    expect(output).toBe('foo 1\n');
  });

  it('regression: a name the scan cannot prove read-only keeps its snapshot binding and still runs', async () => {
    const { output } = await runNode(
      {
        'lib.mjs': `export const x = 1;`,
        'main.mjs': `import { x } from './lib.mjs'; const make = () => { const x = 2; return x; }; console.log(x, make());`,
      },
      'main.mjs',
    );
    expect(output).toBe('1 2\n');
  });
});

describe('esmToCjs output', () => {
  it('rewrites reads to the namespace and still declares the snapshot', () => {
    const out = esmToCjs(`import { a } from 'm';\nconsole.log(a);\nexport { a };`);
    expect(out).toContain('const a = __bfwc_get(__bfwc_m0, "a");');
    expect(out).toContain('console.log(__bfwc_get(__bfwc_m0, "a"));');
    expect(out).toContain('"a": () => __bfwc_get(__bfwc_m0, "a")');
  });

  it('expands a shorthand property and parenthesises a name after `new`', () => {
    const out = esmToCjs(`import { A } from 'm';\nconst o = { A };\nnew A();`);
    expect(out).toContain('{ A: __bfwc_get(__bfwc_m0, "A") }');
    expect(out).toContain('new (__bfwc_get(__bfwc_m0, "A"))();');
  });

  it('does not rewrite a shadowed name', () => {
    const out = esmToCjs(`import { a } from 'm';\nfunction f(a) { return a; }`);
    expect(out).toContain('function f(a) { return a; }');
  });
});
