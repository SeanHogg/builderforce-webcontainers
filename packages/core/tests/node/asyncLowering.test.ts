import { transformSync as esbuildTransformSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { ASYNC_LOWERING_CACHE_CHARS, ASYNC_LOWERING_ENV, createAsyncLowering } from '../../src/node/asyncLowering.js';
import { createModuleSystem } from '../../src/node/loader.js';
import { stringLiteral, trailingSourceUrl, webpackEvalLiterals } from '../../src/node/webpackEval.js';
import { VirtualFileSystem } from '../../src/vfs.js';

/**
 * The injected SWC-shaped provider: a GUEST package (`/node_modules/swc-fixture`) whose `transformSync` is the host's
 * native esbuild at es2016. It reads the same options the loader hands SWC (`isModule`), and counts its calls.
 * Its own file contains an async function, which proves the bootstrap does not lower the provider with itself.
 */
function system(files: Record<string, string>, env: Record<string, string> = { [ASYNC_LOWERING_ENV]: 'swc-fixture' }, extra: Record<string, unknown> = {}) {
  const calls: { code: string; options: Record<string, any> }[] = [];
  const host = {
    transformSync(code: string, options: Record<string, any>) {
      calls.push({ code, options });
      return { code: esbuildTransformSync(code, { loader: 'js', target: 'es2016', format: options.isModule ? 'esm' : 'cjs' }).code };
    },
  };
  const fs = new VirtualFileSystem();
  fs.writeTree({
    '/node_modules/swc-fixture/package.json': JSON.stringify({ name: 'swc-fixture', main: 'index.js' }),
    '/node_modules/swc-fixture/index.js': 'exports.transformSync = (code, options) => __host.transformSync(code, options);\nexports.probe = async () => 1;',
    ...files,
  });
  const modules = createModuleSystem({ fs, isBuiltin: () => false, builtin: () => ({}), globals: { process: { env, cwd: () => '/' }, __host: host, ...extra } });
  return { modules, calls };
}

const isNativeAsync = (fn: unknown) => (fn as { constructor: { name: string } }).constructor.name === 'AsyncFunction';

describe('async lowering (BFWC_ASYNC_CONTEXT_SWC)', () => {
  it('regression: without the variable an async function stays native and the provider is never touched', () => {
    const { modules, calls } = system({ '/a.js': 'exports.f = async () => 1;' }, {});
    expect(isNativeAsync(modules.runMain('/a.js').exports.f)).toBe(true);
    expect(calls).toEqual([]);
  });

  it('regression: a CommonJS file with an async function is lowered through the guest provider before it runs', async () => {
    const { modules, calls } = system({ '/a.js': 'exports.f = async () => { await 0; return 1; };' });
    const { f } = modules.runMain('/a.js').exports;
    expect(isNativeAsync(f)).toBe(false);
    await expect(f()).resolves.toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.options).toMatchObject({
      filename: '/a.js',
      isModule: false,
      swcrc: false,
      env: { targets: { chrome: '130' }, include: ['transform-async-to-generator', 'transform-async-generator-functions'] },
      jsc: { externalHelpers: false, parser: { syntax: 'ecmascript', allowReturnOutsideFunction: true } },
    });
    expect(calls[0]!.options.jsc).not.toHaveProperty('target');
  });

  it('regression: the lowered helper awaits through the runtime context Promise, not the realm\'s', async () => {
    let made = 0;
    class ContextPromise<T> extends Promise<T> {
      constructor(executor: ConstructorParameters<typeof Promise<T>>[0]) {
        super(executor);
        made++;
      }
    }
    const { modules } = system({ '/a.js': 'exports.f = async () => { await 1; return 2; };' }, undefined, { Promise: ContextPromise });
    await expect(modules.runMain('/a.js').exports.f()).resolves.toBe(2);
    expect(made).toBeGreaterThan(0);
  });

  it('regression: for await is lowered', async () => {
    const { modules } = system({ '/a.js': 'exports.sum = async (items) => { let total = 0; for await (const n of items) total += n; return total; };' });
    async function* items() {
      yield 1;
      yield 2;
    }
    await expect(modules.runMain('/a.js').exports.sum(items())).resolves.toBe(3);
  });

  it('regression: a CJS top-level return and the strict directive survive', () => {
    const { modules } = system({ '/a.js': '"use strict";\nexports.strict = (function () { return this === undefined; })();\nexports.f = async () => 1;\nreturn;\nexports.after = true;' });
    const { exports } = modules.runMain('/a.js');
    expect(exports.strict).toBe(true);
    expect(exports.after).toBeUndefined();
    expect(isNativeAsync(exports.f)).toBe(false);
  });

  it('regression: an ES module is lowered before the ESM rewrite and keeps its exports', async () => {
    const { modules, calls } = system({ '/m.mjs': 'export const f = async () => { await 0; return 7; };\nexport default 5;' });
    const { exports } = modules.runMain('/m.mjs');
    expect(isNativeAsync(exports.f)).toBe(false);
    await expect(exports.f()).resolves.toBe(7);
    expect(exports.default).toBe(5);
    expect(calls[0]!.options.isModule).toBe(true);
  });

  it('regression: Module._compile lowers too, so a hook that compiles source itself gets the same behaviour', async () => {
    const { modules } = system({});
    const module = new modules.Module('/x.js');
    module._compile('module.exports = async () => 9;', '/x.js');
    expect(isNativeAsync(module.exports)).toBe(false);
    await expect(module.exports()).resolves.toBe(9);
  });

  it('a file with no async syntax never reaches the compiler', () => {
    const { modules, calls } = system({ '/a.js': 'exports.f = () => 1; // async_hooks' });
    expect(modules.runMain('/a.js').exports.f()).toBe(1);
    expect(calls).toEqual([]);
  });

  it('regression: a file without the words async/await never instantiates the provider', () => {
    const { modules, calls } = system({ '/a.js': 'exports.f = () => 1;' });
    expect(modules.runMain('/a.js').exports.f()).toBe(1);
    expect(modules.cache['/node_modules/swc-fixture/index.js']).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('regression: the provider loads only once a file really needs lowering', () => {
    const { modules, calls } = system({ '/a.js': 'exports.f = () => 1;', '/b.js': 'exports.g = async () => 2;' });
    modules.runMain('/a.js');
    expect(modules.cache['/node_modules/swc-fixture/index.js']).toBeUndefined();
    modules.Module._load('/b.js');
    expect(modules.cache['/node_modules/swc-fixture/index.js']).toBeDefined();
    expect(calls.map((c) => c.options.filename)).toEqual(['/b.js']);
  });

  it('boots the provider once, and does not lower the provider with itself', () => {
    const { modules, calls } = system({ '/a.js': 'exports.f = async () => 1;', '/b.js': 'exports.g = async () => 2;' });
    modules.runMain('/a.js');
    modules.Module._load('/b.js');
    expect(calls.map((c) => c.options.filename)).toEqual(['/a.js', '/b.js']);
    expect(modules.cache['/node_modules/swc-fixture/index.js']!.exports.probe.constructor.name).toBe('AsyncFunction');
  });

  it('reuses a result for the same source instead of compiling it again', () => {
    const { modules, calls } = system({});
    for (let run = 0; run < 2; run++) new modules.Module('/same.js')._compile('exports.f = async () => 1;', '/same.js');
    expect(calls).toHaveLength(1);
  });

  it('resolves the provider from the process cwd, as a guest package', () => {
    const files = { '/app/node_modules/swc-local/package.json': '{"name":"swc-local","main":"i.js"}', '/app/node_modules/swc-local/i.js': 'exports.transformSync = (c, o) => __host.transformSync(c, o);', '/app/a.js': 'exports.f = async () => 1;' };
    const fs = new VirtualFileSystem();
    fs.writeTree(files);
    const seen: string[] = [];
    const modules = createModuleSystem({
      fs,
      isBuiltin: () => false,
      builtin: () => ({}),
      globals: { process: { env: { [ASYNC_LOWERING_ENV]: 'swc-local' }, cwd: () => '/app' }, __host: { transformSync: (code: string) => (seen.push(code), { code: esbuildTransformSync(code, { loader: 'js', target: 'es2016', format: 'cjs' }).code }) } },
    });
    expect(isNativeAsync(modules.runMain('/app/a.js').exports.f)).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it('reports a provider that cannot be loaded instead of skipping the transform', () => {
    const { modules } = system({ '/a.js': 'exports.f = async () => 1;' }, { [ASYNC_LOWERING_ENV]: 'not-installed' });
    expect(() => modules.runMain('/a.js')).toThrow(/BFWC_ASYNC_CONTEXT_SWC=not-installed: cannot load it from \//);
  });

  it('reports a provider without transformSync', () => {
    const { modules } = system({ '/node_modules/no-swc/package.json': '{"name":"no-swc","main":"i.js"}', '/node_modules/no-swc/i.js': 'exports.other = 1;', '/a.js': 'exports.f = async () => 1;' }, { [ASYNC_LOWERING_ENV]: 'no-swc' });
    expect(() => modules.runMain('/a.js')).toThrow(/does not export a transformSync/);
  });

  describe('webpack devtool eval modules', () => {
    const evalModule = (code: string) => `module.exports = { run: function () { const local = 4; return eval(${JSON.stringify(`${code}\n//# sourceURL=webpack-internal:///./x.js`)}); } };`;

    it('regression: the async code inside a webpack eval literal is lowered and the eval stays lexical', async () => {
      const { modules, calls } = system({ '/w.js': evalModule('(async () => local)') });
      const fn = modules.runMain('/w.js').exports.run();
      expect(isNativeAsync(fn)).toBe(false);
      await expect(fn()).resolves.toBe(4);
      expect(calls.some((c) => c.options.isModule === false && c.code.includes('local'))).toBe(true);
    });

    it('compiles only the literal: the surrounding file is not sent when it has no async syntax of its own', () => {
      const { modules, calls } = system({ '/w.js': evalModule('(async () => local)') });
      modules.runMain('/w.js');
      expect(calls).toHaveLength(1);
      expect(calls[0]!.code).toContain('sourceURL=webpack-internal:///./x.js');
    });

    it('does not rewrite an eval of a dynamic string or of a literal that is not webpack\'s', () => {
      const { modules } = system({ '/d.js': 'const src = "(async () => 1)";\nexports.dynamic = eval(src);\nexports.plain = eval("(async () => 2)");' });
      const { exports } = modules.runMain('/d.js');
      expect(isNativeAsync(exports.dynamic)).toBe(true);
      expect(isNativeAsync(exports.plain)).toBe(true);
    });
  });

  describe('pre-filter: any async/await token reaches the compiler', () => {
    const cases: Record<string, string> = {
      'a private async method': 'class A { async #run() { await 0; return 1; } go() { return this.#run(); } }\nexports.f = () => new A().go();',
      'a string method name': 'exports.o = { async "do-it"() { await 0; return 1; } };\nexports.f = () => exports.o["do-it"]();',
      'a Unicode method name': 'exports.o = { async ünï() { await 0; return 1; } };\nexports.f = () => exports.o.ünï();',
      'a comment between async and function': 'exports.f = async /* why */ function () { await 0; return 1; };',
      'a comment between for and await': 'exports.f = async () => { let n = 0; for /* each */ await (const x of [1]) n += x; return n; };',
    };
    for (const [name, source] of Object.entries(cases)) {
      it(`regression: ${name} is lowered`, async () => {
        const { modules, calls } = system({ '/a.js': source });
        await expect(modules.runMain('/a.js').exports.f()).resolves.toBe(1);
        expect(calls).toHaveLength(1);
      });
    }

    it('a false positive (the word only in a string) costs a compile but changes nothing', () => {
      const { modules, calls } = system({ '/a.js': 'exports.f = () => "an async story";' });
      expect(modules.runMain('/a.js').exports.f()).toBe('an async story');
      expect(calls).toHaveLength(1);
    });
  });

  describe('parser options', () => {
    it('regression: an ES module is parsed with import attributes, a CommonJS file is not', () => {
      const { modules, calls } = system({ '/m.mjs': 'export const f = async () => 1;', '/c.js': 'exports.f = async () => 1;' });
      modules.runMain('/m.mjs');
      modules.Module._load('/c.js');
      expect(calls[0]!.options.jsc.parser).toMatchObject({ syntax: 'ecmascript', allowReturnOutsideFunction: true, importAttributes: true });
      expect(calls[1]!.options.jsc.parser).not.toHaveProperty('importAttributes');
    });
  });

  describe('providers: SWC and Babel shapes', () => {
    const repro = [
      'class A { async h() { return 1; } }',
      'class B extends A { async h() { const r = await t(async () => { await 0; return await super.h(); }); const r2 = await t(async () => super.h()); return [r, r2]; } m() { return t(async () => super.h()); } }',
      'function t(f) { return f(); }',
    ].join('\n');
    const SWC_ENV = 'BFWC_ASYNC_CONTEXT_SWC';
    const LOWERING_ENV = 'BFWC_ASYNC_CONTEXT_LOWERING';

    /** A host whose `load` hands back `pkgs[name]`, recording every name asked for. */
    function hostOf(env: Record<string, string>, pkgs: Record<string, unknown>) {
      const loaded: string[] = [];
      const lowering = createAsyncLowering({ env: () => env, cwd: () => '/', load: (name) => (loaded.push(name), pkgs[name]) });
      return { lowering, loaded };
    }

    it('regression: a Babel provider lowers an async arrow that uses super and keeps its return value', async () => {
      const babel = await import('@babel/standalone');
      const { lowering } = hostOf({ [LOWERING_ENV]: '@babel/standalone' }, { '@babel/standalone': babel });
      const lowered = lowering.lower(repro, '/repro.js', false);
      expect(lowered).toMatch(/_asyncToGenerator/);
      const B = new Function(`${lowered}\nreturn B;`)();
      const b = new B();
      expect([await b.h(), await b.m()]).toEqual([[1, 1], 1]);
    });

    it('regression: the same repro through the SWC shape still uses transformSync, never transform', () => {
      const calls: string[] = [];
      const swc = {
        transformSync: (code: string) => (calls.push('transformSync'), { code: `/* _async_to_generator */ ${code}` }),
        transform: () => (calls.push('transform'), { code: '' }),
      };
      const { lowering } = hostOf({ [LOWERING_ENV]: 'swc' }, { swc });
      expect(lowering.lower(repro, '/repro.js', false)).toContain('_async_to_generator');
      expect(calls).toEqual(['transformSync']);
    });

    it('detects the Babel shape (transform + availablePlugins), on the package or its default, and passes Babel options', () => {
      const seen: Array<{ code: string; options: Record<string, any> }> = [];
      const babel = {
        availablePlugins: {},
        transform: (code: string, options: Record<string, any>) => (seen.push({ code, options }), { code: `/* _asyncToGenerator */ ${code}` }),
      };
      for (const pkg of [babel, { default: babel }]) {
        const { lowering } = hostOf({ [LOWERING_ENV]: 'b' }, { b: pkg });
        expect(lowering.lower('async () => 1;', '/a.mjs', true)).toContain('_asyncToGenerator');
      }
      expect(seen).toHaveLength(2);
      expect(seen[0]!.options).toEqual({
        filename: '/a.mjs',
        sourceType: 'module',
        babelrc: false,
        configFile: false,
        compact: false,
        retainLines: true,
        sourceMaps: false,
        parserOpts: { allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true },
        plugins: ['transform-async-to-generator', 'transform-async-generator-functions'],
      });
      const { lowering } = hostOf({ [LOWERING_ENV]: 'b' }, { b: babel });
      lowering.lower('async () => 1;', '/c.js', false);
      expect(seen[2]!.options).toMatchObject({ sourceType: 'script', parserOpts: { allowReturnOutsideFunction: true, allowAwaitOutsideFunction: false } });
    });

    it('keeps Babel output only when it carries a Babel helper', () => {
      const babel = { availablePlugins: {}, transform: (code: string) => ({ code }) };
      const { lowering } = hostOf({ [LOWERING_ENV]: 'b' }, { b: babel });
      expect(lowering.lower('const x = "async";', '/a.js', false)).toBe('const x = "async";');
    });

    it('regression: a package of neither shape is reported naming both expected shapes', () => {
      const { lowering } = hostOf({ [LOWERING_ENV]: 'odd' }, { odd: { transform: () => ({ code: '' }) } });
      expect(() => lowering.lower('async () => 1;', '/a.js', false)).toThrow(/BFWC_ASYNC_CONTEXT_LOWERING=odd: .*transformSync.*transform\(code, options\) with availablePlugins/);
    });

    it('regression: BFWC_ASYNC_CONTEXT_LOWERING takes precedence over BFWC_ASYNC_CONTEXT_SWC', () => {
      const lowered = (code: string) => ({ code: `/* _async_to_generator */ ${code}` });
      const { lowering, loaded } = hostOf(
        { [SWC_ENV]: 'old', [LOWERING_ENV]: 'new' },
        { old: { transformSync: lowered }, new: { transformSync: lowered } },
      );
      lowering.lower('async () => 1;', '/a.js', false);
      expect(loaded).toEqual(['new']);
    });

    it('regression: BFWC_ASYNC_CONTEXT_SWC alone still opts in', () => {
      const { lowering, loaded } = hostOf({ [SWC_ENV]: 'old' }, { old: { transformSync: (code: string) => ({ code: `/* _async_to_generator */ ${code}` }) } });
      expect(lowering.lower('async () => 1;', '/a.js', false)).toContain('_async_to_generator');
      expect(loaded).toEqual(['old']);
    });

    it('regression: the cache key includes the provider, so switching the package re-lowers', () => {
      const env: Record<string, string> = { [LOWERING_ENV]: 'swc' };
      const calls: string[] = [];
      const pkgs = {
        swc: { transformSync: (code: string) => (calls.push('swc'), { code: `/* _async_to_generator */ ${code}` }) },
        babel: { availablePlugins: {}, transform: (code: string) => (calls.push('babel'), { code: `/* _asyncToGenerator */ ${code}` }) },
      };
      const lowering = createAsyncLowering({ env: () => env, cwd: () => '/', load: (name) => pkgs[name as keyof typeof pkgs] });
      const first = lowering.lower('async () => 1;', '/a.js', false);
      lowering.lower('async () => 1;', '/a.js', false);
      expect(calls).toEqual(['swc']);
      env[LOWERING_ENV] = 'babel';
      const second = lowering.lower('async () => 1;', '/a.js', false);
      expect(calls).toEqual(['swc', 'babel']);
      expect(second).not.toBe(first);
    });

    it('regression: an object with transformSync AND availablePlugins/transform is detected as Babel, not SWC', () => {
      const calls: string[] = [];
      const babelCore = {
        availablePlugins: {},
        transform: (code: string) => (calls.push('transform'), { code: `/* _asyncToGenerator */ ${code}` }),
        transformSync: (code: string) => (calls.push('transformSync'), { code }),
      };
      const { lowering } = hostOf({ [LOWERING_ENV]: 'core' }, { core: babelCore });
      expect(lowering.lower('async () => 1;', '/a.js', false)).toContain('_asyncToGenerator');
      expect(calls).toEqual(['transform']);
    });

    it('regression: a Babel transform that returns null means nothing was lowered, not a crash', () => {
      const babel = { availablePlugins: {}, transform: () => null };
      const { lowering } = hostOf({ [LOWERING_ENV]: 'b' }, { b: babel });
      expect(lowering.lower('const x = "async";', '/a.js', false)).toBe('const x = "async";');
    });

    it('regression: the cache key names the package, so two SWC packages never serve each other output', () => {
      const env: Record<string, string> = { [LOWERING_ENV]: 'swc-a' };
      const calls: string[] = [];
      const pkgs = {
        'swc-a': { transformSync: (code: string) => (calls.push('a'), { code: `/* _async_to_generator a */ ${code}` }) },
        'swc-b': { transformSync: (code: string) => (calls.push('b'), { code: `/* _async_to_generator b */ ${code}` }) },
      };
      const lowering = createAsyncLowering({ env: () => env, cwd: () => '/', load: (name) => pkgs[name as keyof typeof pkgs] });
      const first = lowering.lower('async () => 1;', '/a.js', false);
      env[LOWERING_ENV] = 'swc-b';
      const second = lowering.lower('async () => 1;', '/a.js', false);
      expect(calls).toEqual(['a', 'b']);
      expect(second).not.toBe(first);
    });

    it('regression: a compile error names the variable that selected the provider', () => {
      const bad = { transformSync: () => { throw new Error('parse failed'); } };
      const old = hostOf({ [SWC_ENV]: 'p' }, { p: bad });
      expect(() => old.lowering.lower('async () => 1;', '/a.js', false)).toThrow(/^BFWC_ASYNC_CONTEXT_SWC: \/a\.js: parse failed/);
      const neu = hostOf({ [LOWERING_ENV]: 'p' }, { p: bad });
      expect(() => neu.lowering.lower('async () => 1;', '/a.js', false)).toThrow(/^BFWC_ASYNC_CONTEXT_LOWERING: \/a\.js: parse failed/);
    });

    it('regression: a CommonJS file with a top-level new.target lowers through real Babel without a parse error', async () => {
      const babel = await import('@babel/standalone');
      const { lowering } = hostOf({ [LOWERING_ENV]: '@babel/standalone' }, { '@babel/standalone': babel });
      const lowered = lowering.lower('exports.target = new.target;\nexports.f = async () => { await 0; return 1; };', '/nt.js', false);
      expect(lowered).toMatch(/_asyncToGenerator/);
    });
  });

  describe('opt-out and result cache', () => {
    const lowered = (code: string) => ({ code: `/* _async_to_generator */ ${code}` });
    function direct(options: { env?: Record<string, string>; cacheChars?: number } = {}) {
      const compiled: string[] = [];
      let loads = 0;
      const lowering = createAsyncLowering(
        {
          env: () => options.env,
          cwd: () => '/',
          load: () => (loads++, { transformSync: (code: string) => (compiled.push(code), lowered(code)) }),
        },
        options.cacheChars,
      );
      return { lowering, compiled, loads: () => loads };
    }

    it('regression: without the variable the source is returned untouched and nothing is loaded or scanned', () => {
      const envs: Array<Record<string, string> | undefined> = [undefined, {}, { [ASYNC_LOWERING_ENV]: '' }];
      for (const env of envs) {
        const { lowering, compiled, loads } = direct({ env });
        const source = 'exports.f = async () => 1;\neval(' + JSON.stringify('async () => 1\n//# sourceURL=webpack-internal:///./x.js') + ');';
        expect(lowering.lower(source, '/a.js', false)).toBe(source);
        expect(compiled).toEqual([]);
        expect(loads()).toBe(0);
      }
    });

    it('exports the 32M character default bound', () => {
      expect(ASYNC_LOWERING_CACHE_CHARS).toBe(32_000_000);
    });

    it('regression: the bound counts the key AND the output, evicting the oldest entries', () => {
      // Each entry: key = 1 + filename(2) + 1 (NUL) + code(11) = 15, output = 26 + 11 = 37 -> 52 chars. Room for two, not three.
      const { lowering, compiled } = direct({ env: { [ASYNC_LOWERING_ENV]: 'p' }, cacheChars: 120 });
      const a = 'async 0001;', b = 'async 0002;', c = 'async 0003;';
      for (const code of [a, b]) lowering.lower(code, '/x', false);
      expect(compiled).toHaveLength(2);
      lowering.lower(a, '/x', false);
      lowering.lower(b, '/x', false);
      expect(compiled).toHaveLength(2); // both still cached
      lowering.lower(c, '/x', false); // 3 x 52 > 120: the oldest (a) goes
      lowering.lower(b, '/x', false);
      expect(compiled).toHaveLength(3); // b survived
      lowering.lower(a, '/x', false);
      expect(compiled).toHaveLength(4); // a was evicted
    });

    it('regression: an entry larger than the whole bound is compiled every time and never cached or evicting', () => {
      const { lowering, compiled } = direct({ env: { [ASYNC_LOWERING_ENV]: 'p' }, cacheChars: 200 });
      const small = 'async 1;';
      lowering.lower(small, '/s', false);
      const big = `async ${'x'.repeat(300)};`;
      lowering.lower(big, '/b', false);
      lowering.lower(big, '/b', false);
      expect(compiled.filter((code) => code === big)).toHaveLength(2);
      lowering.lower(small, '/s', false);
      expect(compiled.filter((code) => code === small)).toHaveLength(1); // the oversized entries did not push it out
    });

    it('regression: a source that fits only as a key but whose output would overflow is bypassed too', () => {
      const { lowering, compiled } = direct({ env: { [ASYNC_LOWERING_ENV]: 'p' }, cacheChars: 100 });
      const code = `async ${'y'.repeat(50)};`; // key 61 fits, key + output 61 + 83 = 144 > 100
      lowering.lower(code, '/k', false);
      lowering.lower(code, '/k', false);
      expect(compiled).toHaveLength(2);
    });
  });
});

/**
 * The same loader path as `system`, but the guest provider (`/node_modules/babel-fixture`) forwards to the REAL
 * `@babel/standalone`, so these exercise Babel's actual output through the module system.
 */
async function babelSystem(files: Record<string, string>, extra: Record<string, unknown> = {}) {
  const babel = await import('@babel/standalone');
  const fs = new VirtualFileSystem();
  fs.writeTree({
    '/node_modules/babel-fixture/package.json': JSON.stringify({ name: 'babel-fixture', main: 'index.js' }),
    '/node_modules/babel-fixture/index.js': 'exports.transform = (code, options) => __babel.transform(code, options);\nexports.availablePlugins = __babel.availablePlugins;',
    ...files,
  });
  const env = { BFWC_ASYNC_CONTEXT_LOWERING: 'babel-fixture' };
  return createModuleSystem({ fs, isBuiltin: () => false, builtin: () => ({}), globals: { process: { env, cwd: () => '/' }, __babel: babel, ...extra } });
}

describe('async lowering through the module system with real @babel/standalone', () => {
  it('regression: the context Promise passed through globals is the one the lowered helpers use', async () => {
    let made = 0;
    class ContextPromise<T> extends Promise<T> {
      constructor(executor: ConstructorParameters<typeof Promise<T>>[0]) {
        super(executor);
        made++;
      }
    }
    const modules = await babelSystem({ '/a.js': 'exports.f = async () => { await 1; return 2; };' }, { Promise: ContextPromise });
    const { f } = modules.runMain('/a.js').exports;
    expect(isNativeAsync(f)).toBe(false);
    await expect(f()).resolves.toBe(2);
    expect(made).toBeGreaterThan(0);
  });

  it('regression: an ES module with top-level await, a JSON import attribute and an async function runs correctly', async () => {
    const modules = await babelSystem({
      '/a.json': '{"n": 41}',
      '/m.mjs': "import data from './a.json' with { type: 'json' };\nconst v = await Promise.resolve(data.n);\nexport const f = async () => { await 0; return v + 1; };\nexport default v;",
    });
    const mod = modules.runMain('/m.mjs');
    await (mod as { __tla?: Promise<unknown> }).__tla;
    expect(isNativeAsync(mod.exports.f)).toBe(false);
    expect(mod.exports.default).toBe(41);
    await expect(mod.exports.f()).resolves.toBe(42);
  });

  it('regression: a CJS file with "use strict" and a top-level return after an async function keeps both', async () => {
    const modules = await babelSystem({ '/a.js': '"use strict";\nexports.strict = (function () { return this === undefined; })();\nexports.f = async () => { await 0; return 3; };\nreturn;\nexports.after = true;' });
    const { exports } = modules.runMain('/a.js');
    expect(exports.strict).toBe(true);
    expect(exports.after).toBeUndefined();
    expect(isNativeAsync(exports.f)).toBe(false);
    await expect(exports.f()).resolves.toBe(3);
  });

  it('regression: a webpack devtool eval literal with an async arrow using super returns the right value', async () => {
    const body = '(() => { class A { h() { return 5; } } class B extends A { m() { return (async () => { await 0; return super.h(); })(); } } return new B(); })()';
    const source = `module.exports = { run: function () { return eval(${JSON.stringify(`${body}\n//# sourceURL=webpack-internal:///./x.js`)}); } };`;
    const modules = await babelSystem({ '/w.js': source });
    const instance = modules.runMain('/w.js').exports.run();
    expect(isNativeAsync(instance.m)).toBe(false);
    await expect(instance.m()).resolves.toBe(5);
  });
});

describe('webpackEvalLiterals', () => {
  const body = 'async function f() {}\n//# sourceURL=webpack-internal:///./a.js';

  it('finds a bare eval of a double-quoted webpack literal and decodes it', () => {
    const source = `a();\n/***/ "./a.js": (function (m) {\neval(${JSON.stringify(body)});\n}),`;
    const [literal] = webpackEvalLiterals(source);
    expect(literal!.code).toBe(body);
    expect(source.slice(literal!.start, literal!.end)).toBe(JSON.stringify(body));
  });

  it('ignores a member eval, an identifier ending in eval, an expression argument and a literal without the marker', () => {
    const literal = JSON.stringify(body);
    expect(webpackEvalLiterals(`window.eval(${literal});`)).toEqual([]);
    expect(webpackEvalLiterals(`myeval(${literal});`)).toEqual([]);
    expect(webpackEvalLiterals(`eval(${literal} + extra);`)).toEqual([]);
    expect(webpackEvalLiterals('eval("async function f() {}");')).toEqual([]);
    expect(webpackEvalLiterals(`(0, eval)(${literal});`)).toEqual([]);
  });

  it('skips a literal that is not JSON.stringify output instead of failing', () => {
    expect(webpackEvalLiterals('eval("\\x41 sourceURL=webpack-internal:");')).toEqual([]);
  });

  it('finds several literals in one file', () => {
    const one = JSON.stringify('a\n//# sourceURL=webpack-internal:///1');
    const two = JSON.stringify('b\n//# sourceURL=webpack-internal:///2');
    expect(webpackEvalLiterals(`eval(${one});\neval(${two});`).map((l) => l.code[0])).toEqual(['a', 'b']);
  });

  describe('lexical decoys and shadowing', () => {
    const literal = JSON.stringify(body);
    const real = `eval(${literal});`;

    it('regression: an eval call inside a string literal is not a call', () => {
      expect(webpackEvalLiterals(`const s = ${JSON.stringify(`x; ${real}`)};`)).toEqual([]);
      expect(webpackEvalLiterals(`const s = 'eval(${literal.replaceAll("'", "\\'")})';`)).toEqual([]);
    });

    it('regression: an eval call inside a template literal is not a call', () => {
      expect(webpackEvalLiterals(`const t = \`before ${real} after\`;`)).toEqual([]);
    });

    it('regression: an eval call inside a line or block comment is not a call', () => {
      expect(webpackEvalLiterals(`// ${real}\nrun();`)).toEqual([]);
      expect(webpackEvalLiterals(`/* ${real} */ run();`)).toEqual([]);
    });

    it('regression: a decoy does not hide the real call after it', () => {
      const [found] = webpackEvalLiterals(`const s = ${JSON.stringify(real)};\n// ${real}\n${real}`);
      expect(found!.code).toBe(body);
      expect(found!.start).toBeGreaterThan(real.length * 2);
    });

    it('regression: code inside a template substitution is real code', () => {
      expect(webpackEvalLiterals(`const t = \`\${${real.slice(0, -1)}}\`;`)).toHaveLength(1);
    });

    it('skips optional, indirect and member calls', () => {
      expect(webpackEvalLiterals(`eval?.(${literal});`)).toEqual([]);
      expect(webpackEvalLiterals(`(0, eval)(${literal});`)).toEqual([]);
      expect(webpackEvalLiterals(`(eval)(${literal});`)).toEqual([]);
      expect(webpackEvalLiterals(`globalThis.eval(${literal});`)).toEqual([]);
      expect(webpackEvalLiterals(`globalThis?.eval(${literal});`)).toEqual([]);
      expect(webpackEvalLiterals(`new eval(${literal});`)).toEqual([]);
    });

    it('requires exactly one double-quoted string as the whole argument', () => {
      expect(webpackEvalLiterals(`eval(${literal}, scope);`)).toEqual([]);
      expect(webpackEvalLiterals(`eval('${body.replaceAll('\n', '\\n')}');`)).toEqual([]);
      expect(webpackEvalLiterals('eval();')).toEqual([]);
    });

    it('regression: a file that binds eval is skipped whole', () => {
      expect(webpackEvalLiterals(`var eval = wrap(); ${real}`)).toEqual([]);
      expect(webpackEvalLiterals(`${real} let eval = 1;`)).toEqual([]);
      expect(webpackEvalLiterals(`function run(eval) { ${real} }`)).toEqual([]);
      expect(webpackEvalLiterals(`const { eval } = vm; ${real}`)).toEqual([]);
      expect(webpackEvalLiterals(`try {} catch (eval) { ${real} }`)).toEqual([]);
      expect(webpackEvalLiterals(`function eval() {} ${real}`)).toEqual([]);
      expect(webpackEvalLiterals(`eval = wrap; ${real}`)).toEqual([]);
    });

    it('a property named eval or a method call on it does not count as a binding', () => {
      expect(webpackEvalLiterals(`const o = { eval: 1 }; o.eval(2); ${real}`)).toHaveLength(1);
    });

    it('a file Acorn cannot lex yields nothing instead of throwing', () => {
      expect(webpackEvalLiterals(`${real} const s = "unterminated;\n`)).toEqual([]);
    });

    it('regression: real generated webpack output is found, with the module wrapper around it', () => {
      const code = `__webpack_require__.r(__webpack_exports__);\nasync function load() { return await import('./b.js'); }\n//# sourceURL=webpack-internal:///./src/a.js\n`;
      const source = [
        '/******/ (() => { // webpackBootstrap',
        '/******/ \tvar __webpack_modules__ = ({',
        `/***/ "./src/a.js":\n/*!*****************!*\\\n  !*** ./src/a.js ***!\n  \\*****************/\n/***/ ((__unused_webpack_module, __webpack_exports__, __webpack_require__) => {\n\n${'eval'}(${JSON.stringify(code)});\n\n/***/ }),`,
        '/******/ });',
        '/******/ })();',
      ].join('\n');
      const [found] = webpackEvalLiterals(source);
      expect(found!.code).toBe(code);
      expect(source.slice(found!.start, found!.end)).toBe(JSON.stringify(code));
    });
  });
});

describe('stringLiteral / trailingSourceUrl', () => {
  it('round-trips through eval-able text, escaping the line separators', () => {
    const code = ['a', String.fromCharCode(0x2028), 'b', String.fromCharCode(0x2029), 'c"\\\n'].join('');
    const literal = stringLiteral(code);
    for (const separator of [0x2028, 0x2029]) expect(literal.includes(String.fromCharCode(separator))).toBe(false);
    expect(JSON.parse(literal)).toBe(code);
  });

  it('reads the trailing sourceURL comment only', () => {
    expect(trailingSourceUrl('x\n//# sourceURL=webpack-internal:///./a.js\n')).toBe('//# sourceURL=webpack-internal:///./a.js');
    expect(trailingSourceUrl('//# sourceURL=a\nx')).toBeUndefined();
  });
});
