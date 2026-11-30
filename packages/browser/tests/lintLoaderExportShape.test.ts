import { describe, expect, it } from 'vitest';
import { DEFAULT_LINTER_URL, ESLINT_LINTER_VERSION, loadLintOptions } from '../src/check/lintLoader.js';

class FakeLinter {
  constructor(readonly options: { configType: 'flat' }) {}
}

describe('lintLoader against the real eslint-linter-browserify export shape', () => {
  it('regression: the default URL is the ES-module entry, not the UMD script that exports nothing', () => {
    expect(DEFAULT_LINTER_URL).toBe(`https://cdn.jsdelivr.net/npm/eslint-linter-browserify@${ESLINT_LINTER_VERSION}/linter.mjs`);
  });

  it('regression: reads linter.mjs, which is `export { Linter, eslintLinterBrowserify as default }`', async () => {
    const namespace = { Linter: FakeLinter, default: { Linter: FakeLinter } };
    const options = await loadLintOptions({}, async () => namespace);
    expect(options.linter).toBeInstanceOf(FakeLinter);
  });

  it('regression: a UMD script imported as a module has no Linter, and says so', async () => {
    await expect(loadLintOptions({}, async () => ({ default: undefined }))).rejects.toThrow(/does not export ESLint's Linter/);
  });
});
