import { describe, expect, it } from 'vitest';
import { runNode } from './helpers.js';

const fakeEsbuild = {
  '/node_modules/esbuild/package.json': JSON.stringify({ name: 'esbuild', main: 'lib/main.js' }),
  '/node_modules/esbuild/lib/main.js': `exports.transformSync = () => { throw new Error('worker path'); };`,
};

/** A tsx / esbuild-register style hook: register `.ts` on the live `Module._extensions`. */
const hook = `
  const Module = require('module');
  const fs = require('fs');
  const { transformSync } = require('esbuild');
  Module._extensions['.ts'] = (module, filename) => {
    const { code } = transformSync(fs.readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: filename });
    module._compile(code, filename);
  };
`;

describe('extension probing follows the live Module._extensions', () => {
  it('regression: with a .ts hook, an extensionless barrel re-exporting extensionless .ts files loads', async () => {
    const { output, code } = await runNode({
      ...fakeEsbuild,
      'barrel.ts': "export * from './parts/a';\nexport const own: number = 1;",
      'parts/a.ts': 'export const fromA: string = "a";',
      'index.js': `${hook}
        const barrel = require('./barrel');
        console.log(barrel.fromA, barrel.own);
      `,
    });
    expect(output).toContain('a 1');
    expect(code).toBe(0);
  });

  it('regression: with a .ts hook, a directory resolves to its index.ts and to a package.json main without extension', async () => {
    const { output, code } = await runNode({
      ...fakeEsbuild,
      'dir/index.ts': 'export const v: number = 7;',
      'pkg/package.json': JSON.stringify({ main: 'entry' }),
      'pkg/entry.ts': 'export const w: number = 8;',
      'index.js': `${hook}
        console.log(require('./dir').v, require('./pkg').w);
      `,
    });
    expect(output).toContain('7 8');
    expect(code).toBe(0);
  });

  it('regression: without a .ts hook, extensionless resolution is unchanged', async () => {
    const { output, code } = await runNode({
      'a.ts': 'export const x = 1;',
      'b.js': 'module.exports = "js";',
      'b.ts': 'export const y = 1;',
      'c/index.js': 'module.exports = "index";',
      'index.js': `
        console.log(require('./b'), require('./c'));
        try { require('./a'); } catch (e) { console.log(e.code); }
      `,
    });
    expect(output).toContain('js index');
    expect(output).toContain('MODULE_NOT_FOUND');
    expect(code).toBe(0);
  });
});
