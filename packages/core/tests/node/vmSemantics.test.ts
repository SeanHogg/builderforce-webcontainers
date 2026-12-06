/**
 * The runtime's `vm` against Node's own, case by case: each script runs in a fresh context of both, and what it gives back
 * (or the error it throws) must match. The cases are the places a `with`-scope emulation can drift from a real global
 * object: `in`, `typeof` on an undeclared name, reading one, `delete`, `Object.keys(globalThis)`, `this`, `var`, and
 * functions and assignments landing on the context.
 */
import * as nodeVm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createVmModule } from '../../src/node/misc.js';

type Vm = { createContext(c?: object): Record<string, unknown>; runInContext(code: string, c: object): unknown };
const ours = createVmModule() as Vm;

/** What a script yields in a context: its JSON result, or the name of the error it throws. */
function outcome(vm: Vm, code: string, seed: () => Record<string, unknown>): string {
  const context = vm.createContext(seed());
  try {
    const result = vm.runInContext(code, context);
    return JSON.stringify({ result, keys: Object.keys(context).sort() });
  } catch (error) {
    return `throws ${(error as Error)?.constructor?.name ?? typeof error}`;
  }
}

const SEED = () => ({ given: 1 });

const CASES: ReadonlyArray<readonly [string, string]> = [
  ['`in` on an unset name', `'missing' in globalThis`],
  ['`in` on a context name', `'given' in globalThis`],
  ['`in` on a builtin', `'Array' in globalThis`],
  ['`in` after globalThis.x = …', `globalThis.later = 1; 'later' in globalThis`],
  ['typeof an undeclared name', `typeof missing`],
  ['typeof a context name', `typeof given`],
  ['assigning an undeclared name (sloppy)', `assigned = 2; [assigned, globalThis.assigned]`],
  ['a top-level var lands on the context', `var v = 3; [v, globalThis.v]`],
  ['a top-level function lands on the context', `function f() { return 4 } [f(), typeof globalThis.f]`],
  ['delete globalThis.x', `globalThis.gone = 1; [delete globalThis.gone, 'gone' in globalThis]`],
  ['delete of a bare name', `globalThis.gone = 1; [delete gone, typeof gone]`],
  ['delete of a context name', `[delete given, typeof given]`],
  ['Object.keys(globalThis)', `globalThis.added = 1; Object.keys(globalThis).sort()`],
  ['top-level this is globalThis', `this === globalThis`],
  ['top-level this.x reads the context', `this.given`],
  ['globalThis.globalThis is itself', `globalThis.globalThis === globalThis`],
  ['a builtin through globalThis', `typeof globalThis.JSON.stringify`],
  ['hasOwnProperty on a context name', `Object.prototype.hasOwnProperty.call(globalThis, 'given')`],
  ['an inner function reads a context name', `(function () { return given })()`],
  ['an inner function assigns an undeclared name', `(function () { inner = 5 })(); globalThis.inner`],
];

describe('the runtime vm matches Node vm', () => {
  it.each(CASES)('%s', (_name, code) => {
    expect(outcome(ours, code, SEED)).toBe(outcome(nodeVm as unknown as Vm, code, SEED));
  });

  it("regression: top-level `this` is the code's globalThis, so `this === globalThis` holds", () => {
    expect(outcome(ours, 'this === globalThis', SEED)).toBe(JSON.stringify({ result: true, keys: ['given'] }));
  });

  it('regression: a declared function reads through globalThis while the script still runs', () => {
    expect(outcome(ours, 'function f() { return 4 } [f(), typeof globalThis.f, "f" in globalThis]', SEED)).toBe(JSON.stringify({ result: [4, 'function', true], keys: ['f', 'given'] }));
  });
});

/**
 * The one known difference. The scope claims every free name so that a sloppy assignment to an undeclared name lands on the
 * context, as in Node, rather than on the process's own global; a `with` scope cannot tell that write from a read, so reading
 * an undeclared name gives `undefined` where Node throws a ReferenceError. `typeof` agrees either way.
 */
describe('where the runtime vm differs from Node vm, on purpose', () => {
  it.each([
    ['reading an undeclared name', 'missing', 'throws ReferenceError', JSON.stringify({ keys: ['given'] })],
    ['reading an undeclared name in a try', `(() => { try { missing; return 'read' } catch (e) { return e.name } })()`, JSON.stringify({ result: 'ReferenceError', keys: ['given'] }), JSON.stringify({ result: 'read', keys: ['given'] })],
  ])('%s', (_name, code, node, runtime) => {
    expect(outcome(nodeVm as unknown as Vm, code, SEED)).toBe(node);
    expect(outcome(ours, code, SEED)).toBe(runtime);
  });
});
