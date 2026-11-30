/**
 * regression: a development build must not load the production one (react-refresh's top-level throw), found by the compiler's own
 * constant folding, not by matching text; and the runtime require lookup must only be rewritten at real calls.
 */
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
import { createEsbuildTransformer } from '../src/transformer.js';
import { foldNodeEnv, requireSpecifiers, wrapCommonJs } from '../src/cjsInterop.js';

const transformer = createEsbuildTransformer(esbuild);
const fold = (source: string, mode: 'development' | 'production' = 'development') => foldNodeEnv(source, mode, transformer, '/x.js');
const requires = async (source: string, mode: 'development' | 'production' = 'development') => requireSpecifiers(await fold(source, mode));

describe('foldNodeEnv: the dead branch\'s requires are gone', () => {
  it('regression: the flat if/else shim keeps the side the mode takes', async () => {
    const shim = `if (process.env.NODE_ENV === 'production') {\n  module.exports = require('./p.js');\n} else {\n  module.exports = require('./d.js');\n}`;
    expect(await requires(shim, 'development')).toEqual(['./d.js']);
    expect(await requires(shim, 'production')).toEqual(['./p.js']);
  });

  it('regression: else if chains', async () => {
    const chain = `if (process.env.NODE_ENV === 'test') { require('./t.js'); } else if (process.env.NODE_ENV === 'production') { require('./p.js'); } else { require('./d.js'); }`;
    expect(await requires(chain, 'development')).toEqual(['./d.js']);
    expect(await requires(chain, 'production')).toEqual(['./p.js']);
  });

  it('regression: a parent if with no braces', async () => {
    const bare = `if (typeof module !== 'undefined') if (process.env.NODE_ENV === 'production') require('./p.js'); else require('./d.js');`;
    expect(await requires(bare, 'development')).toEqual(['./d.js']);
  });

  it('regression: braces inside strings and comments, and commented-out code, do not confuse it', async () => {
    const tricky = `if (process.env.NODE_ENV === 'production') {\n  var s = "}"; // }\n  /* } */ require('./p.js');\n} else {\n  var t = '{'; require('./d.js'); // require('./commented.js')\n}`;
    const found = await requires(tricky, 'development');
    expect(found).toEqual(['./d.js']);
  });

  it('minified, && and Yoda forms', async () => {
    expect(await requires(`"production"===process.env.NODE_ENV?module.exports=require("./p.js"):module.exports=require("./d.js");`, 'development')).toEqual(['./d.js']);
    expect(await requires(`process.env.NODE_ENV==="production"&&require("./p.js");process.env.NODE_ENV!=="production"&&require("./d.js");`, 'development')).toEqual(['./d.js']);
    expect(await requires(`if ('production' !== process.env.NODE_ENV) { require('./d.js'); }`, 'production')).toEqual([]);
  });

  it('a top-level return in the file is legal (it runs inside the wrapper function)', async () => {
    expect(await requires(`if (process.env.NODE_ENV === 'production') return; require('./d.js');`, 'development')).toEqual(['./d.js']);
  });

  it('carries no source map comment into the wrapped module', async () => {
    expect(await fold(`exports.a = 1;`)).not.toContain('sourceMappingURL');
  });
});

describe('wrapCommonJs indexedIds', () => {
  it('rewrites a real call to its position and keeps the import', () => {
    const wrapped = wrapCommonJs(`module.exports = require('./impl');`, { indexedIds: true });
    expect(wrapped).toContain('import * as __bfwc_r0 from "./impl";');
    expect(wrapped).toContain('module.exports = require("0");');
    expect(wrapped).toContain('case "0": return __bfwc_interop(__bfwc_r0);');
    expect(wrapped).not.toContain("case \"./impl\"");
  });

  it('regression: text that merely looks like a call (in a string, a template, a comment, a regex) is left alone', () => {
    const source = `const a = "require('./x')"; const b = \`say require('./x') \${1}\`; // require('./x')\nconst c = /require\\('\\.\\/x'\\)/; module.exports = require('./x');`;
    const wrapped = wrapCommonJs(source, { indexedIds: true });
    // a string that looks like a call makes the call count disagree, so nothing is indexed: the lookup stays keyed by specifier
    expect(wrapped).toContain(`const a = "require('./x')";`);
    expect(wrapped).toContain("say require('./x') ${1}");
    expect(wrapped).toContain("module.exports = require('./x');");
    expect(wrapped).toContain('case "./x":');
  });

  it("regression: a file that declares its own require (a UMD wrapper's) is not rewritten at all", () => {
    const umd = `(function (root, factory) { module.exports = factory(require); })(this, function (require) { return require('./x'); });`;
    const wrapped = wrapCommonJs(umd, { indexedIds: true });
    expect(wrapped).toContain("return require('./x');");
    expect(wrapped).toContain('case "./x":');
  });
});
