import { describe, expect, it } from 'vitest';
import { runNode } from './helpers.js';

/** A stand-in for esbuild-wasm whose own transformSync is the worker path that cannot run here. */
const fakeEsbuild = {
  '/node_modules/esbuild/package.json': JSON.stringify({ name: 'esbuild', main: 'lib/main.js' }),
  '/node_modules/esbuild/lib/main.js': `
    exports.transformSync = () => { throw new Error('DataCloneError: A MessagePort could not be cloned'); };
    exports.buildSync = () => { throw new Error('real buildSync'); };
    exports.transform = async () => ({ code: 'async-untouched' });
  `,
};

describe('esbuild transformSync without isolation', () => {
  it('regression: require("esbuild").transformSync strips types and returns CJS without throwing', async () => {
    const { output, code } = await runNode({
      ...fakeEsbuild,
      'index.js': `
        const esbuild = require('esbuild');
        const r = esbuild.transformSync('const x: number = 1; export default x', { loader: 'ts', format: 'cjs' });
        console.log(JSON.stringify(Object.keys(r).sort()));
        console.log(r.code.includes(': number') + ' ' + /exports. ?default/.test(r.code));
        console.log(r.map === '' && r.warnings.length === 0);
      `,
    });
    expect(code).toBe(0);
    expect(output).toContain('["code","legalComments","mangleCache","map","warnings"]');
    expect(output).toContain('false true');
    expect(output).toContain('true');
  });

  it('applies banner, footer and define, and leaves async transform untouched', async () => {
    const { output, code } = await runNode({
      ...fakeEsbuild,
      'index.js': `
        const esbuild = require('esbuild');
        const r = esbuild.transformSync('const a = process.env.NODE_ENV;', { loader: 'js', define: { 'process.env.NODE_ENV': '"production"' }, banner: '/*b*/', footer: '/*f*/' });
        console.log(r.code.startsWith('/*b*/') + ' ' + r.code.includes('"production"') + ' ' + r.code.endsWith('/*f*/'));
        esbuild.transform().then((x) => console.log(x.code));
      `,
    });
    expect(code).toBe(0);
    expect(output).toContain('true true true');
    expect(output).toContain('async-untouched');
  });

  it('regression: buildSync without sync spawn throws ERR_FEATURE_UNAVAILABLE_ON_PLATFORM naming the async API', async () => {
    const { output, code } = await runNode({
      ...fakeEsbuild,
      'index.js': `try { require('esbuild').buildSync({}) } catch (e) { console.log(e.code, /esbuild\\.build\\(\\)/.test(e.message)) }`,
    });
    expect(code).toBe(0);
    expect(output).toContain('ERR_FEATURE_UNAVAILABLE_ON_PLATFORM true');
  });

  it('regression: a tsx-style require hook loads a .ts file through transformSync', async () => {
    const { output, code } = await runNode({
      ...fakeEsbuild,
      'schema.ts': `
        import { helper } from './helper.ts';
        export interface Row { id: number }
        export const table: Row = { id: helper(2) };
        export default 'schema';
      `,
      'helper.ts': 'export function helper(n: number): number { return n * 21; }',
      'index.js': `
        const Module = require('module');
        const fs = require('fs');
        const { transformSync } = require('esbuild');
        const load = (module, filename) => {
          const { code } = transformSync(fs.readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: filename });
          module._compile(code, filename);
        };
        Module._extensions['.ts'] = load;
        require.extensions['.ts'] = load;
        const schema = require('./schema.ts');
        console.log(JSON.stringify(schema.table), schema.default);
      `,
    });
    expect(code).toBe(0);
    expect(output).toContain('{"id":42} schema');
  });
});

describe('worker_threads', () => {
  it('regression: a Worker given a MessagePort in workerData/transferList throws ERR_FEATURE_UNAVAILABLE_ON_PLATFORM', async () => {
    const { output, code } = await runNode({
      'worker.js': '',
      'index.js': `
        const { Worker, MessageChannel } = require('worker_threads');
        const { port1 } = new MessageChannel();
        try {
          new Worker('./worker.js', { workerData: { port: port1 }, transferList: [port1] });
          console.log('no throw');
        } catch (e) {
          console.log(e.code, e.message);
        }
        port1.close();
      `,
    });
    expect(code).toBe(0);
    expect(output).toContain('ERR_FEATURE_UNAVAILABLE_ON_PLATFORM MessagePort transfer to worker threads is not supported in this runtime');
  });
});
