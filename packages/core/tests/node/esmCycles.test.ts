import { beforeAll, describe, expect, it } from 'vitest';
import { esmReady } from '../../src/node/esm.js';
import { runNode } from './helpers.js';

beforeAll(async () => {
  await esmReady;
});

describe('esm cycles', () => {
  it('regression: a two-module cycle evaluates each module once and a function export works from the other side', async () => {
    const { output, code } = await runNode(
      {
        'package.json': JSON.stringify({ name: 'esm', type: 'module' }),
        'a.mjs': `import { b, bump } from './b.mjs'; export let count = 1; export function inc() { count++; } console.log('A sees b=' + b); bump(); export { b };`,
        'b.mjs': `import { count, inc } from './a.mjs'; export let b = 'b-ready'; export function bump() { inc(); console.log('B sees count=' + count); }`,
        'main.mjs': `import { count, inc } from './a.mjs'; console.log('MAIN count=' + count); inc(); console.log('MAIN after inc=' + count);`,
      },
      'main.mjs',
    );
    expect(output).toBe('A sees b=b-ready\nB sees count=2\nMAIN count=2\nMAIN after inc=3\n');
    expect(code).toBe(0);
  });

  it('regression: top-level code can call a hoisted function exported by a module still loading in the cycle', async () => {
    const { output, code } = await runNode(
      {
        'main.mjs': `import './a.mjs';`,
        // b is entered first from a; b's body runs while a is mid-load and calls a's hoisted function.
        'a.mjs': `import { fromB } from './b.mjs'; export function helper() { return 'a-helper'; } export default function dflt() { return 'a-default'; } console.log(fromB);`,
        'b.mjs': `import { helper } from './a.mjs'; import dflt from './a.mjs'; export const fromB = helper() + '+' + dflt();`,
      },
      'main.mjs',
    );
    expect(output).toBe('a-helper+a-default\n');
    expect(code).toBe(0);
  });

  it('regression: a hoisted function named by `export { f }` is callable early too', async () => {
    const { output } = await runNode(
      {
        'a.mjs': `import { fromB } from './b.mjs'; function f() { return 'f'; } export { f as g }; console.log(fromB);`,
        'b.mjs': `import { g } from './a.mjs'; export const fromB = g();`,
      },
      'a.mjs',
    );
    expect(output).toBe('f\n');
  });

  it('regression: reading a not-yet-evaluated exported const in a cycle throws a ReferenceError (TDZ)', async () => {
    const { output, code } = await runNode(
      {
        'main.mjs': `import './b.mjs';`,
        // b loads a first; a's body reads b's const before b has evaluated it.
        'a.mjs': `import { late } from './b.mjs'; try { console.log(late); } catch (e) { console.log(e.name); }`,
        'b.mjs': `import './a.mjs'; export const late = 'L';`,
      },
      'main.mjs',
    );
    expect(output).toBe('ReferenceError\n');
    expect(code).toBe(0);
  });

  it('regression: a function export captured while an import is still awaiting keeps working (one scope, one run)', async () => {
    const { output } = await runNode(
      {
        'main.mjs': "import './a.mjs'; import { captured } from './grab.mjs'; console.log(captured(), captured());",
        'slow.mjs': "await Promise.resolve(); export const v = 1;",
        // grab runs while a's import of slow is still awaiting and captures a's hoisted function.
        'a.mjs': "import './slow.mjs'; import './grab.mjs'; let n = 10; export function bump() { return ++n; }",
        'grab.mjs': "import { bump } from './a.mjs'; export const captured = bump;",
      },
      'main.mjs',
    );
    // a rerun in a fresh scope would leave the captured function on a dead scope where n is in its TDZ
    expect(output).toBe('11 12\n');
  });

  it('regression: a module waiting for an awaiting import runs its top-level side effects once, after it settles', async () => {
    const { output } = await runNode(
      {
        'main.mjs': "import './user.mjs'; console.log('main');",
        'slow.mjs': "console.log('slow start'); await Promise.resolve(); export const v = 'v'; console.log('slow end');",
        'user.mjs': "import { v } from './slow.mjs'; console.log('user ran ' + v); export function f() {}",
      },
      'main.mjs',
    );
    expect(output).toBe('slow start\nslow end\nuser ran v\nmain\n');
  });

  it('regression: an error thrown by an ES module that needs no waiting propagates synchronously to its importer', async () => {
    const { output } = await runNode(
      {
        'main.js': "try { require('./bad.mjs'); } catch (e) { console.log('caught', e.message); }",
        'bad.mjs': "import './ok.mjs'; throw new Error('boom');",
        'ok.mjs': "export const x = 1;",
      },
      'main.js',
    );
    expect(output).toBe('caught boom\n');
  });

  it('regression: "export { x } from" is visible to a cycle member that reads it while the exporter is still importing', async () => {
    const { output } = await runNode(
      {
        'main.mjs': "import './c.mjs'; import './a.mjs';",
        'c.mjs': "export const v = 'cv';",
        'a.mjs': "import './b.mjs'; export { v } from './c.mjs';",
        'b.mjs': "import * as a from './a.mjs'; console.log(a.v);",
      },
      'main.mjs',
    );
    expect(output).toBe('cv\n');
  });

  it('regression: "export * as ns from" is visible to a cycle member during the exporter\'s imports', async () => {
    const { output } = await runNode(
      {
        'main.mjs': "import './c.mjs'; import './a.mjs';",
        'c.mjs': "export const v = 'cv';",
        'a.mjs': "import './b.mjs'; export * as ns from './c.mjs';",
        'b.mjs': "import * as a from './a.mjs'; console.log(a.ns.v);",
      },
      'main.mjs',
    );
    expect(output).toBe('cv\n');
  });

  it('regression: "export * from" binds when its source loads, so a later cyclic import sees the names', async () => {
    const { output } = await runNode(
      {
        'main.mjs': "import './a.mjs';",
        'c.mjs': "export const v = 'cv'; export function f() { return 'cf'; }",
        'a.mjs': "export * from './c.mjs'; import './b.mjs';",
        'b.mjs': "import * as a from './a.mjs'; console.log(a.v, a.f());",
      },
      'main.mjs',
    );
    expect(output).toBe('cv cf\n');
  });


  it('regression: an importer of a module still loading holds its live namespace, not an empty copy', async () => {
    const { output } = await runNode(
      {
        'a.mjs': `import { read } from './b.mjs'; export const late = 'L'; console.log(read());`,
        'b.mjs': `import * as a from './a.mjs'; export function read() { return a.late; }`,
      },
      'a.mjs',
    );
    expect(output).toBe('L\n');
  });
});
