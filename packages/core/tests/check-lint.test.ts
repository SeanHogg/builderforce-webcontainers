import { describe, expect, it, vi } from 'vitest';
import { VirtualFileSystem } from '../src/vfs.js';
import { findFlatConfig, loadFlatConfig } from '../src/check/lint/config.js';
import { lintProject, toLintDiagnostic } from '../src/check/lint/lint.js';
import type { LinterLike, LintMessage } from '../src/check/lint/types.js';
import { diagnosticCode, formatDiagnostic } from '../src/check/diagnostics.js';
import { checkWith } from './checkFetch.js';

const project = (files: Record<string, string>): VirtualFileSystem => {
  const fs = new VirtualFileSystem();
  fs.writeTree(files);
  return fs;
};

/** An ESLint `Linter` stand-in: records each call, answers from `messages`. */
function linterDouble(messages: (file: string) => LintMessage[] = () => []) {
  const verify = vi.fn((_text: string, _config: unknown, options: { filename: string }) => messages(options.filename));
  return { linter: { verify } as LinterLike, verify };
}

const message = (over: Partial<LintMessage> = {}): LintMessage => ({ ruleId: 'no-unused-vars', severity: 2, message: "'a' is assigned a value but never used.", line: 1, column: 7, ...over });

describe('flat config resolution', () => {
  it('finds eslint.config.* in the order ESLint does, and none when absent', () => {
    expect(findFlatConfig(project({ 'eslint.config.mjs': '', 'eslint.config.js': '' }))).toBe('/eslint.config.js');
    expect(findFlatConfig(project({ 'eslint.config.cts': '', 'eslint.config.mjs': '' }))).toBe('/eslint.config.mjs');
    expect(findFlatConfig(project({ '.eslintrc.json': '{}' }))).toBeUndefined();
  });

  it('evaluates an ES module config through the in-VFS module system, with its relative imports', async () => {
    const fs = project({
      'eslint.config.js': `import { rules } from './shared.js';\nexport default [{ files: ['src/**/*.ts'], rules }];`,
      'shared.js': `export const rules = { semi: 'error' };`,
    });
    const loaded = await loadFlatConfig(fs, { linter: linterDouble().linter });
    expect(loaded).toEqual({ config: [{ files: ['src/**/*.ts'], rules: { semi: 'error' } }], path: 'eslint.config.js' });
  });

  it('evaluates a CommonJS config, wraps a single object, and awaits an async one', async () => {
    const linter = linterDouble().linter;
    expect((await loadFlatConfig(project({ 'eslint.config.cjs': `module.exports = [{ rules: { a: 1 } }];` }), { linter }))?.config).toEqual([{ rules: { a: 1 } }]);
    expect((await loadFlatConfig(project({ 'eslint.config.cjs': `module.exports = { rules: { a: 1 } };` }), { linter }))?.config).toEqual([{ rules: { a: 1 } }]);
    expect((await loadFlatConfig(project({ 'eslint.config.mjs': `export default (async () => [{ rules: { a: 2 } }])();` }), { linter }))?.config).toEqual([{ rules: { a: 2 } }]);
  });

  it('resolves a plugin installed under the project\'s node_modules', async () => {
    const fs = project({
      'eslint.config.js': `import plugin from 'eslint-plugin-x';\nexport default [{ plugins: { x: plugin } }];`,
      'node_modules/eslint-plugin-x/package.json': JSON.stringify({ name: 'eslint-plugin-x', main: 'index.js' }),
      'node_modules/eslint-plugin-x/index.js': `module.exports = { rules: { r: {} } };`,
    });
    expect((await loadFlatConfig(fs, { linter: linterDouble().linter }))?.config).toEqual([{ plugins: { x: { rules: { r: {} } } } }]);
  });

  it('resolves an import the host supplies (a plugin loaded from a CDN), default and named', async () => {
    const fs = project({ 'eslint.config.js': `import cdn, { named } from 'cdn-plugin';\nexport default [{ cdn, named }];` });
    const modules = { 'cdn-plugin': { default: { tag: 'cdn' }, named: 7 } };
    expect((await loadFlatConfig(fs, { linter: linterDouble().linter, modules }))?.config).toEqual([{ cdn: { tag: 'cdn' }, named: 7 }]);
  });

  it('fails with the specifier when an import is neither installed nor supplied', async () => {
    const fs = project({ 'eslint.config.js': `import plugin from 'not-installed';\nexport default [plugin];` });
    await expect(loadFlatConfig(fs, { linter: linterDouble().linter })).rejects.toThrow(/not-installed/);
  });

  it('loads a TypeScript config only through the supplied transform, and only that file', async () => {
    const fs = project({ 'eslint.config.ts': `export default [{ rules: { a: 1 as number } }] as const;` });
    await expect(loadFlatConfig(fs, { linter: linterDouble().linter })).rejects.toThrow(/TypeScript.*transformConfig/);
    const transformConfig = vi.fn(async () => `export default [{ rules: { a: 1 } }];`);
    expect(await loadFlatConfig(fs, { linter: linterDouble().linter, transformConfig })).toEqual({ config: [{ rules: { a: 1 } }], path: 'eslint.config.ts' });
    expect(transformConfig).toHaveBeenCalledWith(expect.stringContaining('as const'), '/eslint.config.ts');
  });

  it('uses the config passed in instead of the project\'s file', async () => {
    const fs = project({ 'eslint.config.js': `throw new Error('must not load');` });
    expect(await loadFlatConfig(fs, { linter: linterDouble().linter, config: { rules: { b: 1 } } })).toEqual({ config: [{ rules: { b: 1 } }] });
  });
});

describe('lintProject', () => {
  const CONFIG = { 'eslint.config.js': `export default [{ rules: { 'no-unused-vars': 'error' } }];` };

  it('lints script files with the evaluated config and reports the messages as diagnostics', async () => {
    const { linter, verify } = linterDouble((file) => (file === 'src/a.ts' ? [message(), message({ ruleId: null, severity: 2, message: 'Parsing error', fatal: true, line: 3, column: 1 })] : []));
    const fs = project({ ...CONFIG, 'src/a.ts': 'const a = 1;', 'src/b.js': 'export {};', 'src/c.d.ts': 'declare const c: 1;', 'node_modules/x/i.js': '', 'src/App.vue': '', 'dist/o.js': '' });
    const result = await lintProject(fs, { linter });
    expect(result.files).toEqual(['eslint.config.js', 'src/a.ts', 'src/b.js']);
    expect(result.configPath).toBe('eslint.config.js');
    expect(verify).toHaveBeenCalledWith('const a = 1;', [{ rules: { 'no-unused-vars': 'error' } }], { filename: 'src/a.ts' });
    expect(result.diagnostics).toEqual([
      { file: 'src/a.ts', line: 1, column: 7, message: "'a' is assigned a value but never used.", code: 0, category: 'error', source: 'eslint', rule: 'no-unused-vars' },
      { file: 'src/a.ts', line: 3, column: 1, message: 'Parsing error', code: 0, category: 'error', source: 'eslint' },
    ]);
  });

  it('maps severity 1 to a warning, and clamps a 0 position to the gutter\'s first line and column', () => {
    expect(toLintDiagnostic('a.ts', message({ severity: 1, line: 0, column: 0 }))).toMatchObject({ category: 'warning', line: 1, column: 1 });
  });

  it('lints nothing, without error, when the project has no ESLint config', async () => {
    const { linter, verify } = linterDouble();
    expect(await lintProject(project({ 'src/a.ts': 'x' }), { linter })).toEqual({ diagnostics: [], files: [] });
    expect(verify).not.toHaveBeenCalled();
  });

  it('reports a config that cannot be loaded instead of throwing', async () => {
    const { linter } = linterDouble();
    const result = await lintProject(project({ 'eslint.config.js': `throw new Error('boom');`, 'src/a.ts': 'x' }), { linter });
    expect(result.diagnostics).toEqual([expect.objectContaining({ source: 'eslint', category: 'error', message: expect.stringContaining('boom') })]);
    expect(result.files).toEqual([]);
  });

  it('reports a file the linter throws on, and carries on with the rest', async () => {
    const verify = vi.fn((_t: string, _c: unknown, o: { filename: string }) => {
      if (o.filename === 'src/a.ts') throw new Error('parser crashed');
      // Only the source files carry the finding; the project's own eslint.config.js (linted too, as ESLint does) is clean.
      return o.filename.startsWith('src/') ? [message()] : [];
    });
    const result = await lintProject(project({ ...CONFIG, 'src/a.ts': 'x', 'src/b.ts': 'y' }), { linter: { verify } });
    expect(result.diagnostics.map((d) => [d.file, d.message])).toEqual([
      ['src/a.ts', 'ESLint failed on this file: parser crashed'],
      ['src/b.ts', "'a' is assigned a value but never used."],
    ]);
  });

  it('caps the files linted', async () => {
    const { linter } = linterDouble();
    const result = await lintProject(project({ ...CONFIG, 'a.ts': '', 'b.ts': '', 'c.ts': '' }), { linter, maxFiles: 2 });
    expect(result.files).toHaveLength(2);
  });
});

describe('one diagnostics contract', () => {
  it('formats an ESLint diagnostic with its rule, like a TypeScript one', () => {
    const lint = toLintDiagnostic('src/a.ts', message({ severity: 1 }));
    expect(diagnosticCode(lint)).toBe('eslint/no-unused-vars');
    expect(formatDiagnostic(lint)).toBe("src/a.ts(1,7): warning eslint/no-unused-vars: 'a' is assigned a value but never used.");
    expect(diagnosticCode({ ...lint, rule: undefined })).toBe('eslint/parse-error');
  });

  it('regression: typecheckProject returns ESLint messages beside the type errors, sorted into one stream', async () => {
    const { linter } = linterDouble((file) => (file === 'src/a.ts' ? [message({ line: 1, column: 1 })] : []));
    const result = await checkWith(
      { 'eslint.config.js': 'export default [];', 'src/a.ts': 'export const n: string = 1;' },
      { lint: { linter } },
    );
    expect(result.diagnostics.map((d) => [d.file, d.line, d.column, d.source ?? 'typescript'])).toEqual([
      ['src/a.ts', 1, 1, 'eslint'],
      ['src/a.ts', 1, 14, 'typescript'],
    ]);
    expect(result.linted).toEqual(['eslint.config.js', 'src/a.ts']);
  }, 30_000);

  it('regression: linting is off unless asked for — no linter call, no `linted` in the result', async () => {
    const { verify } = linterDouble();
    const result = await checkWith({ 'eslint.config.js': 'export default [];', 'src/a.ts': 'export const n = 1;' });
    expect(verify).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty('linted');
    expect(result.diagnostics).toEqual([]);
  }, 30_000);
});
