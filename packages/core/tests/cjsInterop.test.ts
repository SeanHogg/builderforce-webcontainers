import { describe, expect, it } from 'vitest';
import { commonJsExportNames, requireSpecifiers, wrapCommonJs } from '../src/cjsInterop.js';

describe('requireSpecifiers', () => {
  it('lists distinct string-literal requires in order, relative and bare', () => {
    const source = `const a = require('react'); const b = require("./b.js"); const c = require('react'); require(name);`;
    expect(requireSpecifiers(source)).toEqual(['react', './b.js']);
  });

  it('ignores requires in comments and property accesses', () => {
    const source = `// require('nope')\n/* require('also-no') */\nobj.require('x'); const y = require('yes');`;
    expect(requireSpecifiers(source)).toEqual(['yes']);
  });
});

describe('wrapCommonJs', () => {
  it('turns each literal require into an import and exports module.exports as default', () => {
    const wrapped = wrapCommonJs(`module.exports = require('./impl');`);
    expect(wrapped).toContain('import * as __bfwc_r0 from "./impl";');
    expect(wrapped).toContain('case "./impl": return __bfwc_interop(__bfwc_r0);');
    expect(wrapped).toContain('export default __bfwc_exports;');
  });

  it('re-exports only names that are valid, non-reserved identifiers', () => {
    const wrapped = wrapCommonJs('exports.a = 1;', { exportNames: ['useState', 'default', 'not-valid', 'class', '__esModule'] });
    expect(wrapped).toContain('export const useState = __bfwc_exports.useState;');
    expect(wrapped).not.toContain('export const default');
    expect(wrapped).not.toContain('not-valid');
    expect(wrapped).not.toContain('export const class');
    expect(wrapped).not.toContain('export const __esModule');
  });

  it('runs the source with `this`, exports and module bound, and throws on an unknown id', () => {
    const wrapped = wrapCommonJs(`exports.answer = 42; exports.self = this === exports;`, { exportNames: ['answer', 'self'] });
    const body = wrapped.replace('export default __bfwc_exports;', '').replace(/export const (\w+) = (.*);/g, 'result.$1 = $2;');
    const result: Record<string, unknown> = {};
    new Function('result', body)(result);
    expect(result).toEqual({ answer: 42, self: true });
    // an id that is not a literal require is refused at run time, as Node refuses a missing module
    const unknown = wrapCommonJs(`require(process.env.DYNAMIC);`).replace('export default __bfwc_exports;', '');
    expect(() => new Function(unknown)()).toThrow(/Cannot find module/);
  });
});

describe('commonJsExportNames', () => {
  const none = () => undefined;

  it('finds exports.x, module.exports.x, bracket and defineProperty assignments', () => {
    const source = `exports.a = 1; module.exports.b = 2; exports['c'] = 3; Object.defineProperty(exports, "d", { value: 1 }); exports.e == 1;`;
    expect(commonJsExportNames(source, none).sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('reads the keys of a module.exports object literal, shorthand and quoted', () => {
    const source = `module.exports = { alpha, beta: function () { return { nested: 1 }; }, 'gamma': 3, delta() {}, ...rest };`;
    expect(commonJsExportNames(source, none).sort()).toEqual(['alpha', 'beta', 'delta', 'gamma']);
  });

  it("follows `module.exports = require('./x')` into the target's names", () => {
    const files: Record<string, string> = { './cjs/react.js': 'exports.useState = 1; exports.useEffect = 2;' };
    const source = `if (process.env.NODE_ENV === 'production') { module.exports = require('./cjs/react.js'); }`;
    expect(commonJsExportNames(source, (spec) => files[spec]).sort()).toEqual(['useEffect', 'useState']);
  });

  it('follows tslib __exportStar and stops at the depth limit', () => {
    const files: Record<string, string> = { './a': '__exportStar(require("./b"), exports); exports.fromA = 1;', './b': 'exports.fromB = 1;' };
    expect(commonJsExportNames(`__exportStar(require('./a'), exports);`, (spec) => files[spec]).sort()).toEqual(['fromA', 'fromB']);
    expect(commonJsExportNames(`__exportStar(require('./a'), exports);`, (spec) => files[spec], 0)).toEqual([]);
  });
});
