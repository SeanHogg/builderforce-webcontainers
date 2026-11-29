import type { CheckDiagnostic } from '../diagnostics.js';

/**
 * Linting inside the check, with ESLint's own `Linter`. ESLint 9 has no official
 * browser build, so the core never imports it: the caller injects a
 * {@link LinterLike} (the browser worker loads `eslint-linter-browserify`; Node
 * tests pass the real `Linter` or a double).
 */

/** One `Linter#verify` message (ESLint's `Linter.LintMessage`, as far as it is read). */
export interface LintMessage {
  ruleId: string | null;
  /** 1 warning, 2 error. */
  severity: number;
  message: string;
  line: number;
  column: number;
  fatal?: boolean;
}

/** The flat-config half of ESLint's `Linter`. `config` is the evaluated `eslint.config.*` array. */
export interface LinterLike {
  verify(text: string, config: unknown, options: { filename: string }): LintMessage[];
}

export interface LintOptions {
  /** ESLint's `Linter`, configured for flat config (`new Linter({ configType: 'flat' })`). */
  linter: LinterLike;
  /**
   * The flat config itself, when the project's file should not be read (the host
   * built it, or evaluated it already). Default: evaluate the project's `eslint.config.*`.
   */
  config?: unknown;
  /**
   * Modules the config may import that are not in the project's `node_modules`
   * (plugins loaded from a CDN by the host), by package name. Each value is the
   * module's `exports`: a plugin object, or `{ default, ...named }` for an ES module.
   */
  modules?: Readonly<Record<string, unknown>>;
  /** `typescript`-style transpile for a `.ts` config; without it only `.js` / `.mjs` / `.cjs` configs load. */
  transformConfig?: (source: string, path: string) => Promise<string>;
  /** Cap on linted files. Default 2000. */
  maxFiles?: number;
}

export interface LintResult {
  diagnostics: CheckDiagnostic[];
  /** The config file used, project-relative; undefined when `config` was passed or none exists. */
  configPath?: string;
  /** Project files that were linted, project-relative. */
  files: string[];
}
