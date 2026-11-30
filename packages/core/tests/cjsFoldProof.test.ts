/**
 * regressions: the NODE_ENV fold must actually fold (and say so when it cannot), and the lexical code mask behind
 * `indexedIds` must classify real calls as code or the output must not be indexed at all.
 */
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
import { foldNodeEnv, wrapCommonJs } from '../src/cjsInterop.js';
import { createEsbuildTransformer } from '../src/transformer.js';

const transformer = createEsbuildTransformer(esbuild);
const fold = (source: string) => foldNodeEnv(source, 'development', transformer, '/x.js');

describe('foldNodeEnv: proof and failure reporting', () => {
  it('regression: the development output of a react-refresh style shim contains ./dev and not ./prod', async () => {
    const shim = "'use strict';\nif (process.env.NODE_ENV === 'production') {\n  module.exports = require('./prod');\n} else {\n  module.exports = require('./dev');\n}\n";
    const folded = await fold(shim);
    expect(folded).toContain('./dev');
    expect(folded).not.toContain('./prod');
    expect(folded).not.toContain('NODE_ENV');
    expect(folded).not.toContain('__bfwc_cjs');
    console.log('FOLDED OUTPUT:', JSON.stringify(folded));
  });

  it('body text that looks like the compiler trailer or contains "export {" does not truncate or confuse it', async () => {
    const source = "var s = 'export {'; var t = '\\nexport {\\n  __bfwc_cjs\\n};\\n';\nif (process.env.NODE_ENV === 'production') { var p = 1; } else { require('./d'); }";
    const folded = await fold(source);
    expect(folded).toContain('./d');
    expect(folded).toContain('var s = "export {"');
  });

  it('a file that never names NODE_ENV is returned as it is, without compiling', async () => {
    let calls = 0;
    const spy = { transform: async () => { calls++; return { code: '' }; } };
    expect(await foldNodeEnv('exports.a = 1;', 'development', spy, '/a.js')).toBe('exports.a = 1;');
    expect(calls).toBe(0);
  });

  it('regression: no compiler is reported, not silently skipped', async () => {
    const warnings: string[] = [];
    const source = "if (process.env.NODE_ENV === 'production') require('./p');";
    expect(await foldNodeEnv(source, 'development', undefined, '/a.js', (message) => warnings.push(message))).toBe(source);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('/a.js');
  });

  it('regression: an output it cannot read is reported and the source kept', async () => {
    const warnings: string[] = [];
    const odd = { transform: async () => ({ code: 'var unexpected = 1;' }) };
    const source = "if (process.env.NODE_ENV === 'production') require('./p');";
    expect(await foldNodeEnv(source, 'development', odd, '/b.js', (message) => warnings.push(message))).toBe(source);
    expect(warnings).toHaveLength(1);
  });
});

describe('codeMask classification (through indexedIds: every real call is rewritten, or nothing is)', () => {
  const indexedCalls = (source: string) => (wrapCommonJs(source, { indexedIds: true }).match(/require\("\d+"\)/g) ?? []).length;

  it.each([
    ['return', 'function f() { return /a/.test(x) ? 1 : 0; }\nrequire("./x");'],
    ['return then the call', 'function f() { return /a/.test(x) || require("./x"); }'],
    ['typeof', 'var k = typeof /a/ === "object" && require("./x");'],
    ['case', 'switch (v) { case /a/.test(v): require("./x"); }'],
    ['in', 'var k = "a" in /a/; require("./x");'],
    ['void', 'void /a/.test(x); require("./x");'],
    ['throw', 'if (a) throw /x/; require("./x");'],
    ['yield', 'function* g() { yield /a/; require("./x"); }'],
    ['instanceof', 'var k = a instanceof /a/.constructor; require("./x");'],
    ['delete', 'var k = delete /a/.x; require("./x");'],
    ['new', 'var k = new /a/.constructor(); require("./x");'],
    ['await', 'async function f() { await /a/; require("./x"); }'],
    ['of', 'for (var m of /a/g.exec(s)) {} require("./x");'],
  ])('a regex after %s is a regex and the call is code', (_word, source) => {
    expect(indexedCalls(source)).toBe(1);
  });

  it('a++ / b is a division, not a regex that swallows the call after it', () => {
    expect(indexedCalls('var a = 1, b = 2; var c = a++ / b; require("./x"); var d = a-- / b / 2;')).toBe(1);
  });

  it('nested template substitutions, with braces and strings in them', () => {
    const source = 'var s = `a ${ `b ${ "}" + ({x:1}).x } c` } d`; require("./x");';
    expect(indexedCalls(source)).toBe(1);
  });

  it('regression: a call the mask misjudges leaves the output unindexed, so no id is asked that has no case', () => {
    const wrapped = wrapCommonJs('var s = "require(\'./y\')"; module.exports = require(\'./x\');', { indexedIds: true });
    const asked = [...wrapped.matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1]!);
    const cases = [...wrapped.matchAll(/case "([^"]+)":/g)].map((m) => m[1]!);
    for (const id of asked) expect(cases).toContain(id);
  });
});
