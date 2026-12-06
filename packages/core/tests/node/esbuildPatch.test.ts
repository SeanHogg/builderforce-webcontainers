import { describe, expect, it } from 'vitest';
import { createModuleSystem } from '../../src/node/loader.js';
import { esbuildTransformSync } from '../../src/node/patches/esbuild.js';
import { VirtualFileSystem } from '../../src/vfs.js';
import { exec, kernelWith, runNode } from './helpers.js';

const stubEsbuild = {
  '/node_modules/esbuild/package.json': JSON.stringify({ name: 'esbuild', main: 'lib/main.js' }),
  '/node_modules/esbuild/lib/main.js': `
    exports.transformSync = () => ({ code: 'REAL-transformSync' });
    exports.buildSync = () => ({ errors: [], real: true });
  `,
};

function loadEsbuild(syncSpawn: boolean, files: Record<string, string> = stubEsbuild) {
  const fs = new VirtualFileSystem();
  fs.writeTree({ ...files, '/index.js': '' });
  const modules = createModuleSystem({ fs, isBuiltin: () => false, builtin: () => ({}), globals: {}, syncSpawn });
  return modules.Module._load('esbuild', new modules.Module('/index.js'));
}

describe('esbuild define', () => {
  it('regression: define never rewrites a string, a comment or template text', () => {
    const { code } = esbuildTransformSync('const s = "import.meta.url"; // import.meta.url\nconst t = `import.meta.url ${import.meta.url}`;\nconst u = import.meta.url;', {
      loader: 'js',
      format: 'esm',
      define: { 'import.meta.url': '"file:///x"' },
    });
    expect(code).toContain('"import.meta.url"');
    expect(code).toContain('// import.meta.url');
    expect(code).toContain('`import.meta.url ${"file:///x"}`');
    expect(code).toContain('const u = "file:///x"');
  });

  it('regression: define leaves object keys and destructuring alone, and expands object shorthand like esbuild', () => {
    const { code } = esbuildTransformSync('const {DEBUG} = cfg;\nconst o = {DEBUG};\nconst p = { DEBUG: 1 };\nconst q = a.DEBUG;\nconst t = DEBUG ? 1 : 2;', {
      loader: 'js',
      define: { DEBUG: 'false' },
    });
    expect(code).toContain('const {DEBUG} = cfg');
    expect(code).toContain('const o = {DEBUG: false}');
    expect(code).toContain('{ DEBUG: 1 }');
    expect(code).toContain('a.DEBUG');
    expect(code).toContain('false ? 1 : 2');
  });

  it('regression: a block-position { DEBUG } is rewritten and a label is not', () => {
    const { code } = esbuildTransformSync('if (x) { DEBUG }\nDEBUG: for (;;) { break DEBUG; }', { loader: 'js', define: { DEBUG: 'false' } });
    expect(code).toContain('if (x) { false }');
    expect(code).toContain('DEBUG: for');
  });

  it('regression: a regex after a keyword is a regex, so a string after it is not rewritten', () => {
    const { code } = esbuildTransformSync('function f(s) { return /[\'"`]/.test(s) ? "DEBUG" : DEBUG; }', { loader: 'js', define: { DEBUG: 'false' } });
    expect(code).toContain('"DEBUG"');
    expect(code).toContain(': false;');
  });

  it('regression: class members, private names and modifiers are never rewritten', () => {
    const { code } = esbuildTransformSync('class A { x = 1; DEBUG() {} get DEBUG2(){} #DEBUG = 1; static DEBUG3 = DEBUG }', {
      loader: 'js',
      define: { DEBUG: 'false', DEBUG2: 'false', DEBUG3: 'false' },
    });
    expect(code).toContain('DEBUG() {}');
    expect(code).toContain('get DEBUG2(){}');
    expect(code).toContain('#DEBUG = 1');
    expect(code).toContain('static DEBUG3 = false');
  });

  it('regression: a property after a dot and a newline, and a unicode identifier, are handled', () => {
    const { code } = esbuildTransformSync('const a = obj. DEBUG;\nconst b = obj.\n  DEBUG;\nconst c = ünï + DEBUG;', { loader: 'js', define: { DEBUG: 'false' } });
    expect(code).toContain('obj. DEBUG');
    expect(code).toContain('obj.\n  DEBUG');
    expect(code).toContain('ünï + false');
  });

  it('regression: an object-literal define value is parenthesised', () => {
    const { code } = esbuildTransformSync('DEBUG.x;', { loader: 'js', define: { DEBUG: '{"a":1}' } });
    expect(code).toContain('({"a":1}).x');
  });

  it('regression: jsx "preserve" skips define and says so', () => {
    const { code, warnings } = esbuildTransformSync('const a = <div>{DEBUG}</div>;', { loader: 'jsx', jsx: 'preserve', define: { DEBUG: 'false' } });
    expect(code).toContain('{DEBUG}');
    expect(warnings.some((w) => w.text.includes('define'))).toBe(true);
  });

  it('regression: the inline source map is appended after define, so it stays valid', () => {
    const { code, map } = esbuildTransformSync('const a = DEBUG;', { loader: 'ts', sourcefile: 'DEBUG.ts', define: { DEBUG: 'false' }, sourcemap: 'inline' });
    const encoded = /sourceMappingURL=data:application\/json;base64,(\S+)/.exec(code)![1]!;
    expect(JSON.parse(atob(encoded)).sources).toContain('DEBUG.ts');
    expect(map).toBe('');
  });
});

describe('esbuild import.meta under cjs', () => {
  it('regression: a leftover import.meta becomes {} with a warning', () => {
    const { code, warnings } = esbuildTransformSync('export const d = import.meta.dirname;', { loader: 'js', format: 'cjs' });
    expect(code).not.toContain('import.meta');
    expect(code).toContain('({}).dirname');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.text).toContain('import.meta');
  });

  it('regression: import.meta at a statement start and inside an arrow body stays valid JavaScript', () => {
    const { code } = esbuildTransformSync('import.meta.hot?.accept();\nexport const f = () => import.meta.url;', { loader: 'js', format: 'cjs' });
    expect(code).toContain('({}).hot?.accept()');
    expect(code).toContain('() => ({}).url');
    expect(() => new Function(code.replace(/^"use strict";/, ''))).not.toThrow();
  });

  it('keeps import.meta for esm output', () => {
    const { code, warnings } = esbuildTransformSync('export const d = import.meta.dirname;', { loader: 'js', format: 'esm' });
    expect(code).toContain('import.meta.dirname');
    expect(warnings).toEqual([]);
  });
});

describe('esbuild banner and source map', () => {
  it('regression: a banner shifts the map down by its lines', () => {
    const plain = esbuildTransformSync('const x: number = 1;', { loader: 'ts', sourcefile: 'a.ts', sourcemap: true });
    const withBanner = esbuildTransformSync('const x: number = 1;', { loader: 'ts', sourcefile: 'a.ts', sourcemap: true, banner: '/*a*/\n/*b*/' });
    expect(JSON.parse(withBanner.map).mappings).toBe(';;' + JSON.parse(plain.map).mappings);
  });
});

describe('esbuild patch branches', () => {
  it('regression: on a sync-spawn host the real transformSync and buildSync are kept', () => {
    const esbuild = loadEsbuild(true);
    expect(esbuild.transformSync('x', {}).code).toBe('REAL-transformSync');
    expect(esbuild.buildSync({}).real).toBe(true);
  });

  it('regression: without sync spawn transformSync is the sucrase port and buildSync throws', () => {
    const esbuild = loadEsbuild(false);
    expect(esbuild.transformSync('const x: number = 1;', { loader: 'ts', format: 'cjs' }).code).not.toContain(': number');
    let caught: { code?: string; message?: string } | undefined;
    try {
      esbuild.buildSync({});
    } catch (error) {
      caught = error as { code?: string; message?: string };
    }
    expect(caught?.code).toBe('ERR_FEATURE_UNAVAILABLE_ON_PLATFORM');
    expect(caught?.message).toContain('build()');
  });

  it('regression: a user-set ESBUILD_WORKER_THREADS other than 0 uses the sucrase path even on a sync-spawn host', () => {
    const fs = new VirtualFileSystem();
    fs.writeTree({ ...stubEsbuild, '/index.js': '' });
    const modules = createModuleSystem({ fs, isBuiltin: () => false, builtin: () => ({}), globals: { process: { env: { ESBUILD_WORKER_THREADS: '1' } } }, syncSpawn: true });
    const esbuild = modules.Module._load('esbuild', new modules.Module('/index.js'));
    expect(esbuild.transformSync('const x: number = 1;', { loader: 'ts' }).code).not.toContain('REAL');
  });

  it('regression: a scoped package is patched at its exports["."] require target only', () => {
    const files = {
      '/node_modules/@scope/pkg/package.json': JSON.stringify({ name: '@scope/pkg', exports: { '.': { require: './dist/main.js' } } }),
      '/node_modules/@scope/pkg/dist/main.js': 'exports.v = 1;',
      '/node_modules/@scope/pkg/dist/other.js': 'exports.o = 1;',
    };
    const fs = new VirtualFileSystem();
    fs.writeTree({ ...files, '/index.js': '' });
    const patches = new Map([['@scope/pkg', (exports: object) => ({ ...exports, patched: true })]]);
    const modules = createModuleSystem({ fs, isBuiltin: () => false, builtin: () => ({}), globals: {}, patches });
    const parent = new modules.Module('/index.js');
    expect(modules.Module._load('@scope/pkg', parent)).toEqual({ v: 1, patched: true });
    expect(modules.Module._load('/node_modules/@scope/pkg/dist/other.js', parent)).toEqual({ o: 1 });
  });
});

describe('esbuild env default', () => {
  it('regression: every process defaults ESBUILD_WORKER_THREADS=0 and keeps a value the user set', async () => {
    const files = { 'index.js': 'console.log("w=" + process.env.ESBUILD_WORKER_THREADS)' };
    const plain = await runNode(files);
    expect(plain.output).toContain('w=0');
    const kernel = kernelWith(files);
    const set = await exec(kernel, 'node', ['index.js'], { env: { ESBUILD_WORKER_THREADS: '1' } });
    expect(set.output).toContain('w=1');
  });
});

describe('worker_threads MessagePort scan', () => {
  it('regression: a large Uint8Array and a cyclic object in workerData are not mistaken for a port', async () => {
    const { output, code } = await runNode({
      'worker.js': '',
      'index.js': `
        const { Worker } = require('worker_threads');
        const cyc = {}; cyc.self = cyc;
        const w = new Worker('./worker.js', { workerData: { big: new Uint8Array(5000000), cyc } });
        console.log('spawned');
        w.terminate();
      `,
    });
    expect(output).toContain('spawned');
    expect(code).toBe(0);
  });

  it('a port nested inside plain objects is still caught', async () => {
    const { output } = await runNode({
      'worker.js': '',
      'index.js': `
        const { Worker, MessageChannel } = require('worker_threads');
        const { port1 } = new MessageChannel();
        try { new Worker('./worker.js', { workerData: { a: { b: [port1] } } }); console.log('no throw'); } catch (e) { console.log(e.code); }
        port1.close();
      `,
    });
    expect(output).toContain('ERR_FEATURE_UNAVAILABLE_ON_PLATFORM');
  });
});

describe('require hooks', () => {
  const hook = `
    const Module = require('module');
    const fs = require('fs');
    const { transformSync } = require('esbuild');
    Module._extensions['.ts'] = (module, filename) => {
      module._compile(transformSync(fs.readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: filename }).code, filename);
    };
  `;
  const esbuild = {
    '/node_modules/esbuild/package.json': JSON.stringify({ name: 'esbuild', main: 'lib/main.js' }),
    '/node_modules/esbuild/lib/main.js': 'exports.transformSync = () => { throw new Error("worker path"); };',
  };

  it('regression: a user-replaced Module._resolveFilename mapping .js to .ts takes effect (the tsx pattern)', async () => {
    const { output, code } = await runNode({
      ...esbuild,
      'x.ts': 'export const v: number = 5;',
      'index.js': `${hook}
        const original = Module._resolveFilename;
        Module._resolveFilename = function (request, ...rest) {
          try { return original.call(this, request, ...rest); } catch (e) {
            if (request.endsWith('.js')) return original.call(this, request.slice(0, -3) + '.ts', ...rest);
            throw e;
          }
        };
        console.log(require('./x.js').v);
      `,
    });
    expect(output).toContain('5');
    expect(code).toBe(0);
  });

  it('regression: a .ts hook in one process does not leak into another', async () => {
    const kernel = kernelWith({ ...esbuild, 'x.ts': 'export const v: number = 5;', 'a.js': `${hook} console.log(require('./x').v);`, 'b.js': `try { require('./x'); console.log('leaked'); } catch (e) { console.log(e.code); }` });
    const first = await exec(kernel, 'node', ['a.js']);
    expect(first.output).toContain('5');
    const second = await exec(kernel, 'node', ['b.js']);
    expect(second.output).toContain('MODULE_NOT_FOUND');
    expect(second.output).not.toContain('leaked');
  });

  it('regression: an ES import() resolves an extensionless .ts through the hook', async () => {
    const { output, code } = await runNode({
      ...esbuild,
      'x.ts': 'export const value: number = 9;',
      'index.js': `${hook}
        import('./x').then((m) => console.log('value=' + m.value));
      `,
    });
    expect(output).toContain('value=9');
    expect(code).toBe(0);
  });
});
