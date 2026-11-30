import type { LintOptions, LinterLike } from '@seanhogg/builderforce-webcontainers-core/check';
import { nativeImport, type ImportModule } from '../cdnModules.js';

/**
 * Loading ESLint in the check worker. ESLint 9 has no official browser build, so
 * the worker imports `eslint-linter-browserify` (the community bundle of the
 * real `Linter`) from a CDN, only when linting is switched on. The entry must be
 * `linter.mjs`: `linter.js` is a UMD script that exports nothing to `import()`.
 */
export const ESLINT_LINTER_VERSION = '9.39.2';
export const DEFAULT_LINTER_URL = `https://cdn.jsdelivr.net/npm/eslint-linter-browserify@${ESLINT_LINTER_VERSION}/linter.mjs`;

/** The linting a page asks for, as data that can cross to the worker. */
export interface LintSettings {
  /** An ES module exporting ESLint's `Linter`. Default: {@link DEFAULT_LINTER_URL}. */
  linterUrl?: string;
  /**
   * Plugins and shared configs the project's `eslint.config.*` imports that are not
   * installed in its `node_modules`, by package name → an ES module URL (esm.sh).
   * Each is imported in the worker and handed to the config as that module.
   */
  moduleUrls?: Record<string, string>;
}

interface LinterModule {
  Linter?: new (options: { configType: 'flat' }) => LinterLike;
  default?: { Linter?: new (options: { configType: 'flat' }) => LinterLike };
}

/** `LintOptions` for the core, with the linter and config modules loaded from `settings`. */
export async function loadLintOptions(settings: LintSettings, importModule: ImportModule = nativeImport): Promise<LintOptions> {
  const url = settings.linterUrl ?? DEFAULT_LINTER_URL;
  const loaded = (await importModule(url)) as LinterModule;
  const Linter = loaded.Linter ?? loaded.default?.Linter;
  if (!Linter) throw new Error(`${url} does not export ESLint's Linter.`);
  const modules: Record<string, unknown> = {};
  await Promise.all(Object.entries(settings.moduleUrls ?? {}).map(async ([name, moduleUrl]) => (modules[name] = await importModule(moduleUrl))));
  return { linter: new Linter({ configType: 'flat' }), modules };
}
