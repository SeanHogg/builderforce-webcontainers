/** A script's top-level function declarations become properties of its vm context, as in Node. */
import { describe, expect, it } from 'vitest';
import { topLevelFunctionNames } from '../../src/node/vmDeclarations.js';
import { createVmModule } from '../../src/node/misc.js';
import { runNode } from './helpers.js';

describe('topLevelFunctionNames', () => {
  const names = (code: string) => topLevelFunctionNames(code, (message) => { throw new Error(message); });

  it('finds plain, async, generator and async generator declarations at the top level', () => {
    expect(names('function a() {}\nasync function f() {}\nfunction* g() {}\nasync function* h() {}\nfunction  d (x) { return x }')).toEqual(['a', 'f', 'g', 'h', 'd']);
  });

  it('skips function expressions, IIFEs and arguments', () => {
    expect(names('const x = function named() {};\n(function iife() {})();\nfoo(function arg() {});\nconst y = async function z() {};\nfunction top() {}')).toEqual(['top']);
  });

  it('does not hoist a declaration inside a function, a block, an if, a for or a labelled statement', () => {
    const code = 'function outer() { function inner() {} }\n{ function inBlock() {} }\nif (x) { function inIf() {} }\nfor (;;) { function inFor() {} break }\nlabel: { function inLabel() {} }\nfunction top() {}';
    expect(names(code)).toEqual(['outer', 'top']);
  });

  it('does not hoist class methods or object methods', () => {
    expect(names('class C { f() {} static g() {} async h() {} *i() {} }\nconst o = { f() {}, async g() {}, *h() {}, j: function k() {} };\nfunction top() {}')).toEqual(['top']);
  });

  it('tells regex literals (with braces, quotes or a slash) from division, and skips strings, templates and comments', () => {
    const code = [
      'const r1 = /[{}\'"]/g;',
      String.raw`const r2 = /\//;`,
      'const d = a / b / c; function afterDivision() {}',
      String.raw`const r3 = x.replace(/function fake\(\) {/, "");`,
      '// function c1() {}',
      '/* function c2() {} */',
      'const s = "function s1() {";',
      'const t = `function t1() { ${"}"} } function t2() {}`;',
      'function real() {}',
    ].join('\n');
    expect(names(code)).toEqual(['afterDivision', 'real']);
  });

  it('reads a script that starts with a #! line', () => {
    expect(names('#!/usr/bin/env node\nfunction main() {}\nmain()')).toEqual(['main']);
  });

  it('reads unicode identifiers', () => {
    expect(names('function ñandú() {}\nfunction 函数() {}\nfunction $_\u00e9() {}')).toEqual(['ñandú', '函数', '$_é']);
  });

  it('a script the parser cannot read gets no names, and says why', () => {
    const warnings: string[] = [];
    expect(topLevelFunctionNames('function ( {', (message) => warnings.push(message))).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^vm: could not read the script's top-level declarations/);
  });
});

describe('vm: declarations land on the context', () => {
  it('runInContext hands a declared function to the context, and the script still calls it itself', () => {
    const vm = createVmModule() as { createContext(c?: object): Record<string, unknown>; runInContext(code: string, c: object): unknown };
    const context = vm.createContext({ self: undefined });
    expect(vm.runInContext('function addEventListener(type) { return "added " + type }\naddEventListener("x")', context)).toBe('added x');
    expect((context.addEventListener as (type: string) => string)('error')).toBe('added error');
  });

  it("the code's globalThis is the context: assignments land on it and builtins still read through it", () => {
    const vm = createVmModule() as { createContext(c?: object): Record<string, unknown>; runInContext(code: string, c: object): unknown };
    const context = vm.createContext({ given: 1 });
    expect(vm.runInContext('globalThis.later = 2; [globalThis.given, typeof globalThis.Array, "given" in globalThis, "Array" in globalThis]', context)).toEqual([1, 'function', true, true]);
    expect(context.later).toBe(2);
  });

  it("regression: `'_ENTRIES' in globalThis` is false until the code sets it (Next.js middleware globals)", () => {
    const vm = createVmModule() as { createContext(c?: object): Record<string, unknown>; runInContext(code: string, c: object): unknown };
    const context = vm.createContext({});
    expect(vm.runInContext("'_ENTRIES' in globalThis && _ENTRIES.middleware_instrumentation", context)).toBe(false);
    vm.runInContext('globalThis._ENTRIES = { middleware_instrumentation: "m" }', context);
    expect(vm.runInContext("'_ENTRIES' in globalThis && _ENTRIES.middleware_instrumentation", context)).toBe('m');
  });

  it('regression: the Edge runtime pattern (declare addEventListener in the context, call it off the context) works in a node process', async () => {
    const script = `const vm = require('vm'); const context = vm.createContext({}); context.self = context;
      vm.runInContext("Object.defineProperty(self, '__listeners', { value: {}, writable: true }); function addEventListener(type, handler) { (self.__listeners[type] ??= []).push(handler) } function removeEventListener() {}", context);
      context.addEventListener('unhandledrejection', () => {});
      vm.runInContext('var later = typeof addEventListener', context);
      console.log(typeof context.addEventListener, typeof context.removeEventListener, context.__listeners.unhandledrejection.length, context.later);`;
    const { output, code } = await runNode({ 'index.js': script });
    expect(output).toBe('function function 1 function\n');
    expect(code).toBe(0);
  });
});
