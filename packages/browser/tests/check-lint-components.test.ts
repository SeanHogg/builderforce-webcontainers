import { describe, expect, it, vi } from 'vitest';
import { checkInputs, createChecker, DEFAULT_LINTER_URL, DEFAULT_SVELTE2TSX_URL } from '../src/check/index.js';
import { CHECK, type CheckRequest } from '../src/check/protocol.js';
import { loadLintOptions } from '../src/check/lintLoader.js';
import { createComponentProviders } from '../src/check/componentProviders.js';

function recordingWorker() {
  const posted: CheckRequest[] = [];
  const worker = { addEventListener() {}, postMessage: (m: CheckRequest) => posted.push(m), terminate() {} };
  return { worker: worker as unknown as Worker, posted };
}

describe('checker options', () => {
  it('regression: sends .vue and .svelte files to the worker, so their scripts are checked', () => {
    expect(checkInputs({ 'src/App.vue': '<script/>', 'src/A.svelte': '<script/>', 'node_modules/x/B.vue': '', 'logo.png': '' })).toEqual({
      'src/App.vue': '<script/>',
      'src/A.svelte': '<script/>',
    });
  });

  it('sends no lint request unless asked, and `true` means the default linter', () => {
    const { worker, posted } = recordingWorker();
    const checker = createChecker({ createWorker: () => worker });
    void checker.check({});
    expect(posted[0]).not.toHaveProperty('lint');
    const on = recordingWorker();
    void createChecker({ createWorker: () => on.worker, lint: true }).check({});
    expect(on.posted[0]).toMatchObject({ type: CHECK, lint: {} });
    const custom = recordingWorker();
    void createChecker({ createWorker: () => custom.worker, lint: { linterUrl: 'https://x/linter.js' }, svelte2tsxUrl: 'https://x/s.js' }).check({});
    expect(custom.posted[0]).toMatchObject({ lint: { linterUrl: 'https://x/linter.js' }, svelte2tsxUrl: 'https://x/s.js' });
  });
});

describe('loadLintOptions', () => {
  class Linter {
    constructor(readonly options: unknown) {}
    verify() {
      return [];
    }
  }

  it('imports the linter from the default URL and builds a flat-config Linter', async () => {
    const importModule = vi.fn(async () => ({ Linter }));
    const options = await loadLintOptions({}, importModule);
    expect(importModule).toHaveBeenCalledWith(DEFAULT_LINTER_URL);
    expect((options.linter as unknown as Linter).options).toEqual({ configType: 'flat' });
  });

  it('accepts a default-exported bundle, and imports each plugin module by name', async () => {
    const plugin = { default: { rules: {} } };
    const importModule = vi.fn(async (url: string) => (url === 'https://x/plugin.js' ? plugin : { default: { Linter } }));
    const options = await loadLintOptions({ linterUrl: 'https://x/l.js', moduleUrls: { 'eslint-plugin-x': 'https://x/plugin.js' } }, importModule);
    expect(options.modules).toEqual({ 'eslint-plugin-x': plugin });
  });

  it('fails clearly when the URL does not export a Linter', async () => {
    await expect(loadLintOptions({ linterUrl: 'https://x/l.js' }, async () => ({}))).rejects.toThrow(/does not export ESLint's Linter/);
  });
});

describe('createComponentProviders', () => {
  it('loads the Vue parser at the project\'s vue range, once', async () => {
    const importModule = vi.fn(async () => ({ parse: () => ({}) }));
    const providers = createComponentProviders({ importModule, fetch: vi.fn() });
    await providers.vue!({ vue: '^3.4.0' });
    await providers.vue!({ vue: '^3.4.0' });
    expect(importModule).toHaveBeenCalledTimes(1);
    expect(importModule).toHaveBeenCalledWith(expect.stringContaining('@vue/compiler-sfc@^3.4.0/'));
  });

  it('loads svelte2tsx and its two shim declaration files', async () => {
    const importModule = vi.fn(async () => ({ svelte2tsx: () => ({}) }));
    const fetched: string[] = [];
    const fetch = async (url: string) => (fetched.push(url), { ok: true, url, headers: { get: () => null }, text: async () => `// ${url}` });
    const tsx = await createComponentProviders({ importModule, fetch }).svelte!({});
    expect(importModule).toHaveBeenCalledWith(DEFAULT_SVELTE2TSX_URL);
    expect(tsx.shims.map((s) => s.name)).toEqual(['svelte-shims-v4.d.ts', 'svelte-jsx-v4.d.ts']);
    expect(fetched.every((url) => url.includes('svelte2tsx@'))).toBe(true);
  });

  it('rejects when a shim cannot be fetched', async () => {
    const fetch = async (url: string) => ({ ok: false, url, headers: { get: () => null }, text: async () => '' });
    await expect(createComponentProviders({ importModule: async () => ({}), fetch }).svelte!({})).rejects.toThrow(/svelte-shims-v4/);
  });
});

// Needs a real browser (a Worker, dynamic import() of CDN URLs, network): documented, not run here.
describe.skip('e2e in a real browser (not run in CI: needs a Worker and the network)', () => {
  it('lints with eslint-linter-browserify and typescript-eslint inside the check worker', () => {});
  it('type-checks a .svelte script through the esm.sh build of svelte2tsx', () => {});
});
