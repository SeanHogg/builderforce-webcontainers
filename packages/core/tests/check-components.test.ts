import { describe, expect, it, vi } from 'vitest';
import * as compilerSfc from '@vue/compiler-sfc';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { formatDiagnostic } from '../src/check/diagnostics.js';
import { blankOutside, definePropsType, extractVueComponent } from '../src/check/components/vue.js';
import { hasTypeScriptScript } from '../src/check/components/svelte.js';
import type { ComponentScriptProviders, SvelteTsx } from '../src/check/components/index.js';
import { checkWith } from './checkFetch.js';

const vue: ComponentScriptProviders = { vue: async () => compilerSfc };

const APP_VUE = (script: string) => `<script setup lang="ts">\n${script}\n</script>\n\n<template><p>{{ title }}</p></template>\n`;

describe('Vue script extraction', () => {
  it('blanks everything outside the script, keeping every offset and line', () => {
    const source = '<template>\n  <p/>\n</template>\n<script lang="ts">\nlet a = 1;\n</script>\n';
    const start = source.indexOf('\nlet a');
    const end = source.indexOf('</script>');
    const blanked = blankOutside(source, [{ start, end }]);
    expect(blanked).toHaveLength(source.length);
    expect(blanked.split('\n')).toHaveLength(source.split('\n').length);
    expect(blanked).toContain('let a = 1;');
    expect(blanked).not.toContain('template');
  });

  it('reads the type argument of defineProps, and none for the runtime form or a string that looks like one', () => {
    expect(definePropsType('const props = defineProps<{ a: string; fn: (x: number) => void }>();')).toBe('{ a: string; fn: (x: number) => void }');
    expect(definePropsType('const props = withDefaults(defineProps<Props>(), { a: 1 });')).toBe('Props');
    expect(definePropsType('const props = defineProps({ a: String });')).toBeUndefined();
    expect(definePropsType("const s = 'defineProps<X>()';")).toBeUndefined();
  });

  it('maps a position in the virtual module to the same line and column of the component', () => {
    const source = APP_VUE('const a = 1;\nconst b = 2;');
    const { component } = extractVueComponent(compilerSfc, '/src/App.vue', source);
    expect(component?.virtualPath).toBe('/src/App.vue.ts');
    const offset = component!.text.indexOf('const b');
    expect(component!.locate(offset)).toEqual({ line: 3, column: 1 });
    expect(component!.locate(component!.text.length - 1)).toBeUndefined(); // generated glue
  });

  it('leaves a JavaScript script alone', () => {
    expect(extractVueComponent(compilerSfc, '/src/A.vue', '<script setup>\nconst a = 1;\n</script>').component).toBeUndefined();
  });
});

describe('type-checking inside .vue components', () => {
  it('regression: a type error inside <script setup lang="ts"> is reported at its line and column in the .vue file', async () => {
    const result = await checkWith(
      { 'src/main.ts': `import App from './App.vue';\nexport { App };`, 'src/App.vue': APP_VUE('const count: number = 1;\nconst bad: string = 42;') },
      { components: vue },
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ file: 'src/App.vue', line: 3, column: 7, code: 2322, category: 'error' }),
    ]);
    expect(formatDiagnostic(result.diagnostics[0]!)).toMatch(/^src\/App\.vue\(3,7\): error TS2322/);
    expect(result.files).toContain('src/App.vue');
  }, 30_000);

  it('regression: an import of a .vue component is typed by its defineProps type, not any', async () => {
    const result = await checkWith(
      {
        'src/main.ts': `import App from './App.vue';\nexport const app = new App({ title: 42 });`,
        'src/App.vue': APP_VUE('const props = defineProps<{ title: string }>();\nconsole.log(props.title);'),
      },
      { components: vue },
    );
    expect(result.diagnostics.map((d) => [d.file, d.code])).toEqual([['src/main.ts', 2322]]);
  }, 30_000);

  it('does not report imports the template uses as unused', async () => {
    const result = await checkWith(
      {
        'tsconfig.json': '{ "compilerOptions": { "strict": true, "noUnusedLocals": true, "module": "esnext", "moduleResolution": "bundler", "target": "es2020" }, "include": ["src"] }',
        'src/main.ts': `import App from './App.vue';\nexport { App };`,
        'src/helper.ts': 'export const helper = 1;',
        'src/App.vue': '<script setup lang="ts">\nimport { helper } from "./helper";\n</script>\n<template>{{ helper }}</template>\n',
      },
      { components: vue },
    );
    expect(result.diagnostics).toEqual([]);
  }, 30_000);

  it('keeps a JavaScript component typed as any', async () => {
    const result = await checkWith(
      { 'src/main.ts': `import App from './App.vue';\nexport const n: number = new App({ anything: 1 });`, 'src/App.vue': '<script setup>\nconst a = {};\na.b.c;\n</script>' },
      { components: vue },
    );
    expect(result.diagnostics).toEqual([]);
  }, 30_000);

  it('regression: without component providers, components stay any and their scripts are not read', async () => {
    const result = await checkWith({
      'src/main.ts': `import App from './App.vue';\nexport { App };`,
      'src/App.vue': APP_VUE('const bad: string = 42;'),
    });
    expect(result.diagnostics).toEqual([]);
  }, 30_000);

  it('reports a component that cannot be parsed, and does not stop the check', async () => {
    const result = await checkWith(
      { 'src/main.ts': 'export const n: string = 1;', 'src/Broken.vue': '<script setup lang="ts">\nconst a = 1;\n' },
      { components: vue },
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ file: 'src/Broken.vue', source: 'component', category: 'error' }),
      expect.objectContaining({ file: 'src/main.ts', code: 2322 }),
    ]);
    expect(formatDiagnostic(result.diagnostics[0]!)).toContain('BFWC-CMP001');
  }, 30_000);
});

// ---- Svelte -----------------------------------------------------------------

/**
 * svelte2tsx's output for `<script lang="ts">\n  const bad: string = 1;\n</script>`, with the
 * source map it would return: generated line 2 (`const bad…`) maps to component line 2, column 3.
 */
const COMPONENT = '<script lang="ts">\n  const bad: string = 1;\n</script>\n';
const GENERATED = 'export default class A { constructor(options: { target?: any }) {} }\nexport {};\nconst bad: string = 1;\n';
const MAPPINGS = ';;AACE';

function svelteDouble(): { tsx: SvelteTsx; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    tsx: {
      svelte2tsx: (source, options) => {
        calls.push(options.filename);
        return { code: GENERATED, map: { mappings: MAPPINGS } };
      },
      shims: [{ name: 'svelte-shims-v4.d.ts', text: 'declare function __sveltets_2_probe(): void;' }],
    },
  };
}

describe('Svelte script detection', () => {
  it('recognises a TypeScript script by lang or type', () => {
    expect(hasTypeScriptScript('<script lang="ts">')).toBe(true);
    expect(hasTypeScriptScript("<script context='module' lang='ts'>")).toBe(true);
    expect(hasTypeScriptScript('<script>')).toBe(false);
    expect(hasTypeScriptScript('<script lang="js">')).toBe(false);
  });
});

describe('type-checking inside .svelte components', () => {
  it('regression: a type error inside <script lang="ts"> is reported at its line and column in the .svelte file', async () => {
    const { tsx, calls } = svelteDouble();
    const result = await checkWith(
      { 'src/main.ts': `import A from './A.svelte';\nexport { A };`, 'src/A.svelte': COMPONENT },
      { components: { svelte: async () => tsx } },
    );
    expect(calls).toEqual(['/src/A.svelte']);
    expect(result.diagnostics).toEqual([expect.objectContaining({ file: 'src/A.svelte', line: 2, column: 9, code: 2322 })]);
  }, 30_000);

  it('types an import of the component from the generated default export', async () => {
    const { tsx } = svelteDouble();
    const result = await checkWith(
      { 'src/main.ts': `import A from './A.svelte';\nexport const n: number = new A({});`, 'src/A.svelte': COMPONENT.replace('bad: string = 1', 'ok = 1') },
      { components: { svelte: async () => tsx } },
    );
    expect(result.diagnostics.filter((d) => d.file === 'src/main.ts').map((d) => d.code)).toEqual([2322]);
  }, 30_000);

  it('does not load svelte2tsx for a JavaScript component or a project with none', async () => {
    const svelte = vi.fn(async () => svelteDouble().tsx);
    await checkWith({ 'src/main.ts': 'export const a = 1;', 'src/A.svelte': '<script>\nlet a = 1;\n</script>' }, { components: { svelte } });
    await checkWith({ 'src/main.ts': 'export const a = 1;' }, { components: { svelte } });
    expect(svelte).toHaveBeenCalledTimes(1); // loaded for the first project's .svelte file, which then needed no transform
  }, 30_000);

  it('reports a component svelte2tsx throws on', async () => {
    const tsx: SvelteTsx = { svelte2tsx: () => { throw new Error('Unexpected token'); }, shims: [] };
    const result = await checkWith({ 'src/main.ts': 'export {};', 'src/A.svelte': COMPONENT }, { components: { svelte: async () => tsx } });
    expect(result.diagnostics).toEqual([expect.objectContaining({ file: 'src/A.svelte', source: 'component', message: 'Unexpected token' })]);
  }, 30_000);
});

// The real svelte2tsx (devDependency): proves the map and shims line up. Skipped when it is not installed.
const require = createRequire(import.meta.url);
const real = await import('svelte2tsx').catch(() => undefined);

describe.skipIf(!real)('type-checking inside .svelte components (real svelte2tsx)', () => {
  it('regression: reports a type error inside <script lang="ts"> at the component line', async () => {
    const root = dirname(require.resolve('svelte2tsx/package.json'));
    const tsx: SvelteTsx = {
      svelte2tsx: (source, options) => real!.svelte2tsx(source, options) as unknown as ReturnType<SvelteTsx['svelte2tsx']>,
      shims: ['svelte-shims-v4.d.ts', 'svelte-jsx-v4.d.ts'].map((name) => ({ name, text: readFileSync(join(root, name), 'utf8') })),
    };
    const result = await checkWith(
      { 'src/main.ts': `import A from './A.svelte';\nexport { A };`, 'src/A.svelte': COMPONENT },
      { components: { svelte: async () => tsx } },
    );
    expect(result.diagnostics.filter((d) => d.code === 2322)).toEqual([expect.objectContaining({ file: 'src/A.svelte', line: 2 })]);
  }, 60_000);
});
