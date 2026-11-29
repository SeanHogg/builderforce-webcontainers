import { describe, expect, it } from 'vitest';
import { buildProject } from '../src/build.js';
import { componentKindFor, isSvelteModule } from '../src/components.js';
import { DevServer } from '../src/devServer.js';
import { createSvelteCompiler } from '../src/svelteCompiler.js';
import { typeStripper } from '../src/typeStripper.js';
import { bundler, components, project, text, transformer } from './helpers.js';

const BASE = '/__bfwc/s1/';

const COUNTER_TS = `export const counter: { count: number } = $state({ count: 0 });
export function increment(by: number = 1): void { counter.count += by; }`;

function svelteApp(counterPath = 'src/counter.svelte.ts', counter = COUNTER_TS): Record<string, string> {
  return {
    'package.json': JSON.stringify({ devDependencies: { svelte: '^5.0.0', vite: '^5.4.0' } }),
    'index.html': '<div id="app"></div><script type="module" src="/src/main.ts"></script>',
    'src/main.ts': `import { mount } from 'svelte';\nimport App from './App.svelte';\nmount(App, { target: document.getElementById('app')! });`,
    'src/App.svelte': `<script lang="ts">import { counter, increment } from './counter.svelte';</script><button onclick={() => increment()}>{counter.count}</button>`,
    [counterPath]: counter,
  };
}

describe('isSvelteModule', () => {
  it('matches .svelte.js and .svelte.ts only', () => {
    expect(isSvelteModule('/src/counter.svelte.ts')).toBe(true);
    expect(isSvelteModule('/src/counter.svelte.js')).toBe(true);
    for (const path of ['/src/App.svelte', '/src/util.ts', '/src/util.js', '/src/counter.svelte.d.ts', '/src/svelte.ts', '/node_modules/x/a.svelte.js', '/src/a.svelte.json']) {
      expect(isSvelteModule(path)).toBe(false);
    }
  });

  it('is the one rule componentKindFor uses: a rune module takes the Svelte compiler, a plain script none', () => {
    expect(componentKindFor('/src/counter.svelte.ts', {})).toBe('.svelte');
    expect(componentKindFor('/src/counter.svelte.js', {})).toBe('.svelte');
    expect(componentKindFor('/src/util.ts', {})).toBeUndefined();
    expect(componentKindFor('/src/util.js', {})).toBeUndefined();
    expect(componentKindFor('/src/App.svelte', {})).toBe('.svelte');
  });
});

describe('typeStripper', () => {
  const strip = typeStripper(transformer, { typescript: {}, jsx: { runtime: 'automatic', importSource: 'react' } }, '/src/a.svelte.ts');

  it('removes types and nothing else: runes, class fields and imports survive', async () => {
    const out = await strip(`import type { T } from './t';\nexport class C { n: number = $state(0); }\nexport const x: T = $state(1);`);
    expect(out).not.toContain(': number');
    expect(out).not.toContain('import type');
    expect(out).toContain('$state(0)');
    expect(out).toMatch(/class C \{\s*n = \$state\(0\)/); // not lowered to a constructor assignment
  });
});

describe('createSvelteCompiler on rune modules', () => {
  const fake = (version: string, withModule = true) => createSvelteCompiler({
    VERSION: version,
    compile: () => ({ js: { code: 'component' }, css: null }),
    ...(withModule ? { compileModule: (source: string) => ({ js: { code: `module(${source})` } }) } : {}),
  });

  it('compiles .svelte.js as a module as written, with no CSS', async () => {
    expect(await fake('5.1.0').compile('x', { path: '/a.svelte.js', dev: false })).toEqual({ code: 'module(x)', loader: 'js', css: '' });
  });

  it('strips types from .svelte.ts before compiling it', async () => {
    const out = await fake('5.1.0').compile('typed', { path: '/a.svelte.ts', dev: false, stripTypes: async (source) => `stripped:${source}` });
    expect(out.code).toBe('module(stripped:typed)');
  });

  it('says what is missing instead of compiling wrongly', async () => {
    await expect(fake('5.1.0').compile('x', { path: '/a.svelte.ts', dev: false })).rejects.toThrow(/TypeScript transform/);
    await expect(fake('4.2.0', false).compile('x', { path: '/a.svelte.js', dev: false })).rejects.toThrow(/Svelte 5/);
  });

  it('regression: a .svelte component still goes through compile(), whatever compileModule exists', async () => {
    expect((await fake('5.1.0').compile('<p/>', { path: '/a.svelte', dev: false })).code).toBe('component');
  });
});

describe('Svelte rune modules in the dev server', () => {
  const server = (files: Record<string, string>) => new DevServer({ fs: project(files), transformer, base: BASE, components });

  it('serves counter.svelte.ts compiled by Svelte: types stripped, $state compiled, runtime pinned', async () => {
    const res = await server(svelteApp()).handle('/src/counter.svelte.ts');
    const js = text(res.body);
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(js).not.toContain('$state(');
    expect(js).not.toContain(': number');
    expect(js).toMatch(/https:\/\/esm\.sh\/svelte@\^5\.0\.0\/internal\/client/);
    expect(js).toContain('increment');
  });

  it('serves a .svelte.js module the same way', async () => {
    const files = svelteApp('src/counter.svelte.js', `export const counter = $state({ count: 0 });\nexport function increment() { counter.count += 1; }`);
    const js = text((await server(files).handle('/src/counter.svelte.js')).body);
    expect(js).not.toContain('$state(');
    expect(js).toMatch(/svelte@\^5\.0\.0\/internal\/client/);
  });

  it('a component importing ./counter.svelte gets the module served from its file, not as an asset', async () => {
    const js = text((await server(svelteApp()).handle('/src/App.svelte')).body);
    expect(js).toContain(`"${BASE}src/counter.svelte.ts"`);
    expect(js).not.toContain('?url');
  });

  it('regression: plain .svelte components and plain .ts files are unaffected', async () => {
    const files = { ...svelteApp(), 'src/util.ts': `export const double = (n: number): number => n * 2;` };
    const app = text((await server(files).handle('/src/App.svelte')).body);
    expect(app).toMatch(/svelte@\^5\.0\.0\/internal\/client/);
    const util = text((await server(files).handle('/src/util.ts')).body);
    expect(util).toContain('double');
    expect(util).not.toContain(': number');
    expect(util).not.toContain('internal/client');
  });
});

describe('Svelte rune modules in the production build', () => {
  const files = async (app: Record<string, string>) => {
    const result = await buildProject({ files: app, bundler, components, minify: false });
    return new Map(result.files.map((file) => [file.path, text(file.data)]));
  };

  it('bundles counter.svelte.ts: compiled, types stripped, runtime on the CDN', async () => {
    const out = await files(svelteApp());
    const [, js] = [...out].find(([path]) => /^assets\/main-[A-Z0-9]+\.js$/.test(path))!;
    expect(js).toContain('increment');
    expect(js).not.toContain('$state(');
    expect(js).not.toContain(': number');
    expect(js).toMatch(/https:\/\/esm\.sh\/svelte@\^5\.0\.0\/internal\/client/);
  });

  it('bundles a .svelte.js module', async () => {
    const out = await files(svelteApp('src/counter.svelte.js', `export const counter = $state({ count: 0 });\nexport function increment() { counter.count += 1; }`));
    const [, js] = [...out].find(([path]) => /^assets\/main-[A-Z0-9]+\.js$/.test(path))!;
    expect(js).not.toContain('$state(');
    expect(js).toContain('increment');
  });

  it('regression: a plain .ts module in a Svelte project is bundled without the Svelte compiler', async () => {
    const out = await files({ ...svelteApp(), 'src/util.ts': `export const double = (n: number): number => n * 2;`, 'src/main.ts': `import { double } from './util';\nimport { mount } from 'svelte';\nimport App from './App.svelte';\nmount(App, { target: document.body });\ndocument.title = String(double(2));` });
    const [, js] = [...out].find(([path]) => /^assets\/main-[A-Z0-9]+\.js$/.test(path))!;
    expect(js).toContain('double');
    expect(js).not.toContain(': number');
  });
});
