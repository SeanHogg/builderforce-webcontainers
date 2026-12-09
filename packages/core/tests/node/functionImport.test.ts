/**
 * `import()` inside code compiled with `Function` (`new Function('file', 'return import(file)')`): Vite 4 loads its
 * bundled `vite.config.js.timestamp-….mjs` that way, lilconfig an ESM `postcss.config`. It must load through the
 * process's module system (the virtual file system), never the host's native `import()`, which in a browser Worker
 * asks the browser for `file:///home/…` ("Not allowed to load local resource") and fails Vite at startup.
 */
import { describe, expect, it } from 'vitest';
import { createProcessFunction } from '../../src/node/globalObject.js';
import { exec, kernelWith } from './helpers.js';

describe('import() in Function-compiled code', () => {
  it("regression: Vite 4's config loader shape loads the timestamped .mjs from the virtual file system", async () => {
    // Only the virtual file system has this file: the host's native import() of it would fail (ERR_MODULE_NOT_FOUND here, a refused file:// load in a browser).
    const kernel = kernelWith({
      '/home/project/vite.config.js.timestamp-1700000000000-abc.mjs': 'import { answer } from "./answer.js";\nexport default { answer };\n',
      '/home/project/answer.js': 'export const answer = 42;\n',
      '/home/project/package.json': '{ "type": "module" }',
      '/home/project/node_modules/dep/package.json': '{ "name": "dep", "main": "index.js" }',
      '/home/project/node_modules/dep/index.js': 'module.exports = "from-dep";\n',
      '/home/project/index.js': [
        "import { pathToFileURL } from 'node:url';",
        "const dynamicImport = new Function('file', 'return import(file)');",
        "const config = await dynamicImport(`${pathToFileURL('/home/project/vite.config.js.timestamp-1700000000000-abc')}.mjs`);",
        "const loadEsm = Function('path', 'return import(path).then(m => m.default)');",
        "const viaPath = await loadEsm('/home/project/vite.config.js.timestamp-1700000000000-abc.mjs');",
        "const bare = await dynamicImport('dep');",
        'console.log(JSON.stringify([config.default, viaPath, bare.default]));',
      ].join('\n'),
    });
    // Bare specifiers resolve from the working directory, as they do for code that is not a module file.
    const { output, code } = await exec(kernel, 'node', ['index.js'], { cwd: '/home/project' });
    expect(output).toContain('[{"answer":42},{"answer":42},"from-dep"]');
    expect(code).toBe(0);
  });

  it('a dedicated worker’s Function (no scope): an import() body goes to the module system; any other body is the native compile', async () => {
    const asked: string[] = [];
    const ProcessFunction = createProcessFunction(async (specifier) => {
      asked.push(specifier);
      return { default: 'loaded' };
    });
    const load = new ProcessFunction('file', 'return import(file)') as (file: string) => Promise<{ default: string }>;
    expect(await load('file:///home/project/x.mjs')).toEqual({ default: 'loaded' });
    expect(asked).toEqual(['file:///home/project/x.mjs']);
    expect(load.length).toBe(1);

    const plain = ProcessFunction('a', 'b', 'return this === undefined ? a + b : [this.k, a + b]') as (this: unknown, a: number, b: number) => unknown;
    expect(plain.toString()).toBe(Function('a', 'b', 'return this === undefined ? a + b : [this.k, a + b]').toString());
    expect(plain.call({ k: 'self' }, 1, 2)).toEqual(['self', 3]);
    expect(plain instanceof ProcessFunction).toBe(true);
    expect(asked).toHaveLength(1);
  });
});
