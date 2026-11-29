import type { VirtualFileSystem } from '../../vfs.js';
import type { CheckDiagnostic } from '../diagnostics.js';
import { loadFlatConfig } from './config.js';
import type { LintMessage, LintOptions, LintResult } from './types.js';

const LINTED = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const IGNORED = /(?:^|\/)(?:node_modules|dist|\.angular)\/|\.d\.[mc]?ts$/;
const DEFAULT_MAX_FILES = 2000;

/** ESLint's message as the check's one diagnostic shape; `source: 'eslint'` says who reported it. */
export function toLintDiagnostic(file: string, message: LintMessage): CheckDiagnostic {
  return {
    file,
    line: Math.max(1, message.line),
    column: Math.max(1, message.column),
    message: message.message,
    code: 0,
    category: message.severity === 2 || message.fatal ? 'error' : 'warning',
    source: 'eslint',
    ...(message.ruleId ? { rule: message.ruleId } : {}),
  };
}

function failure(file: string | undefined, message: string): CheckDiagnostic {
  return { ...(file ? { file } : {}), line: 1, column: 1, message, code: 0, category: 'error', source: 'eslint' };
}

/**
 * ESLint over a project held in memory: the project's flat config (or the
 * `config` passed) applied to every script file through the injected `Linter`.
 * A project with no config lints nothing — ESLint's own behaviour, not a failure.
 * A config that cannot be loaded, or a file the parser crashes on, is reported
 * as a diagnostic rather than thrown, so the type-check still returns.
 */
export async function lintProject(fs: VirtualFileSystem, options: LintOptions): Promise<LintResult> {
  let loaded: Awaited<ReturnType<typeof loadFlatConfig>>;
  try {
    loaded = await loadFlatConfig(fs, options);
  } catch (error) {
    return { diagnostics: [failure(undefined, `Could not load the ESLint config: ${error instanceof Error ? error.message : String(error)}`)], files: [] };
  }
  if (!loaded) return { diagnostics: [], files: [] };

  const diagnostics: CheckDiagnostic[] = [];
  const files = fs.list().filter((path) => LINTED.test(path) && !IGNORED.test(path)).slice(0, options.maxFiles ?? DEFAULT_MAX_FILES);
  for (const path of files) {
    const file = path.slice(1);
    try {
      for (const message of options.linter.verify(fs.readText(path) ?? '', loaded.config, { filename: file })) diagnostics.push(toLintDiagnostic(file, message));
    } catch (error) {
      diagnostics.push(failure(file, `ESLint failed on this file: ${error instanceof Error ? error.message : String(error)}`));
    }
  }
  return { diagnostics, ...(loaded.path ? { configPath: loaded.path } : {}), files: files.map((path) => path.slice(1)) };
}
