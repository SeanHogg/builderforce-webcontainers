import type * as TS from '@typescript/typescript6';

export type DiagnosticCategory = 'error' | 'warning' | 'suggestion' | 'message';

/**
 * One problem, in a shape an editor (or an agent) can act on without the
 * TypeScript API: positions are 1-based like an editor's gutter, and `file` is
 * the project-relative path (`src/App.tsx`), the same key `FlatFiles` uses.
 */
export interface CheckDiagnostic {
  /** Project-relative path; absent for global problems (compiler options, a missing lib). */
  file?: string;
  line: number;
  column: number;
  message: string;
  /** TypeScript's code (2322 for TS2322); for `source: 'angular'`, this runtime's own (1 for BFWC-NG001). */
  code: number;
  category: DiagnosticCategory;
  /**
   * Who reported it. Absent means TypeScript; `'angular'` is the Angular pre-run scan (check/angular.ts),
   * `'eslint'` the lint pass (check/lint) and `'component'` a `.vue`/`.svelte` script that could not be extracted.
   */
  source?: DiagnosticSource;
  /** ESLint's rule id (`no-unused-vars`); absent for a parse error. Only with `source: 'eslint'`, whose `code` is 0. */
  rule?: string;
}

export type DiagnosticSource = 'typescript' | 'angular' | 'eslint' | 'component';

/** `TS2322`, `BFWC-NG001` for the Angular scan, `BFWC-CMP001` for a component, `eslint/no-undef` for a lint rule. */
export function diagnosticCode(diagnostic: CheckDiagnostic): string {
  switch (diagnostic.source) {
    case 'angular':
      return `BFWC-NG${String(diagnostic.code).padStart(3, '0')}`;
    case 'component':
      return `BFWC-CMP${String(diagnostic.code).padStart(3, '0')}`;
    case 'eslint':
      return `eslint/${diagnostic.rule ?? 'parse-error'}`;
    default:
      return `TS${diagnostic.code}`;
  }
}

const CATEGORIES: Record<number, DiagnosticCategory> = { 0: 'warning', 1: 'error', 2: 'suggestion', 3: 'message' };

export function toCheckDiagnostic(ts: typeof TS, diagnostic: TS.Diagnostic): CheckDiagnostic {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  const category = CATEGORIES[diagnostic.category] ?? 'error';
  if (!diagnostic.file || diagnostic.start === undefined) return { line: 1, column: 1, message, code: diagnostic.code, category };
  const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return { file: diagnostic.file.fileName.replace(/^\//, ''), line: line + 1, column: character + 1, message, code: diagnostic.code, category };
}

/** `src/App.tsx(3,7): error TS2322: Type 'number' is not assignable to type 'string'.` — tsc's own format. */
export function formatDiagnostic(diagnostic: CheckDiagnostic): string {
  const where = diagnostic.file ? `${diagnostic.file}(${diagnostic.line},${diagnostic.column}): ` : '';
  return `${where}${diagnostic.category} ${diagnosticCode(diagnostic)}: ${diagnostic.message}`;
}

/** Stable order (file, then position) and no duplicates — a file in two tsconfig projects reports once. */
export function sortDiagnostics(diagnostics: CheckDiagnostic[]): CheckDiagnostic[] {
  const seen = new Set<string>();
  return diagnostics
    .filter((d) => {
      const key = `${d.file ?? ''}:${d.line}:${d.column}:${diagnosticCode(d)}:${d.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (a.file ?? '').localeCompare(b.file ?? '') || a.line - b.line || a.column - b.column);
}

/** 1-based line and column of `offset` in `text`, like an editor's gutter. */
export function lineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}
