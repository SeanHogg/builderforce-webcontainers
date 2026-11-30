import { expect, runCheck, test } from '../lib/harness';

const pkg = (deps: Record<string, string>) => JSON.stringify({ name: 'chk', private: true, type: 'module', dependencies: deps });

test.describe('3 Check', () => {
  test('a TypeScript error is reported with its file, line and column', async ({ host }) => {
    const { diagnostics } = await runCheck(host, {
      '/package.json': pkg({}),
      '/src/main.ts': `// first line\nexport {};\nconst n: number = 'text';\n`,
    });
    const hit = diagnostics.find((d) => d.file.endsWith('src/main.ts') && d.code === 2322);
    expect(hit, JSON.stringify(diagnostics)).toBeTruthy();
    expect(hit).toMatchObject({ line: 3, column: 7, category: 'error' });
    expect(hit!.message).toMatch(/not assignable to type 'number'/);
  });

  test('a clean project reports no errors', async ({ host }) => {
    const { diagnostics } = await runCheck(host, { '/package.json': pkg({}), '/src/main.ts': `export const n: number = 1;\n` });
    expect(diagnostics.filter((d) => d.category === 'error')).toEqual([]);
  });

  test('a .vue <script setup lang="ts"> error is found at its line and column in the component', async ({ host }) => {
    const { diagnostics } = await runCheck(host, {
      '/package.json': pkg({ vue: '3.5.13' }),
      '/src/main.ts': `import App from './App.vue';\nexport default App;\n`,
      '/src/App.vue': `<script setup lang="ts">\nconst count: number = 'oops';\n</script>\n<template><p>{{ count }}</p></template>\n`,
    });
    const hit = diagnostics.find((d) => d.file.endsWith('App.vue') && d.code === 2322);
    expect(hit, JSON.stringify(diagnostics)).toBeTruthy();
    expect(hit).toMatchObject({ line: 2, column: 7 });
  });

  test('a .svelte <script lang="ts"> error is found at its line and column in the component', async ({ host }) => {
    const { diagnostics } = await runCheck(host, {
      '/package.json': pkg({ svelte: '5.19.0' }),
      '/src/main.ts': `import App from './App.svelte';\nexport default App;\n`,
      '/src/App.svelte': `<script lang="ts">\n  let count: number = 'oops';\n</script>\n<p>{count}</p>\n`,
    });
    const hit = diagnostics.find((d) => d.file.endsWith('App.svelte') && d.code === 2322);
    expect(hit, JSON.stringify(diagnostics)).toBeTruthy();
    expect(hit).toMatchObject({ line: 2, column: 7 });
  });

  test('lint: true flags a rule of the project flat config (source eslint, with the rule id)', async ({ host }) => {
    const { diagnostics } = await runCheck(
      host,
      {
        '/package.json': pkg({}),
        '/eslint.config.js': `export default [{ files: ['**/*.js'], rules: { 'no-var': 'error' } }];\n`,
        '/src/legacy.js': `var legacy = 1;\nexport { legacy };\n`,
      },
      { lint: true },
    );
    const hit = diagnostics.find((d) => d.source === 'eslint' && d.rule === 'no-var');
    expect(hit, JSON.stringify(diagnostics)).toBeTruthy();
    expect(hit).toMatchObject({ file: expect.stringMatching(/src\/legacy\.js$/), line: 1 });
  });
});
