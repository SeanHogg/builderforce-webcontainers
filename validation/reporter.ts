// Writes validation-report.json and validation-report.md: capability, case, pass/fail/skip, duration, and the
// error text of every failure. A skip always carries its reason (`skipWith` in lib/harness.ts); a skip with no
// reason is reported as a FAIL, so the matrix cannot hide an unexplained gap.
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, '');

interface Row {
  capability: string;
  case: string;
  status: 'pass' | 'fail' | 'skip';
  durationMs: number;
  error?: string;
  reason?: string;
  note?: string;
}

export default class ValidationReporter implements Reporter {
  private rows: Row[] = [];
  private started = Date.now();

  onBegin(_config: FullConfig, _suite: Suite) {
    this.started = Date.now();
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const path = test.titlePath().slice(3); // ['', project, file, ...describe/case titles]
    const capability = path.length > 1 ? path[0]! : test.parent.title || 'general';
    const name = path.slice(path.length > 1 ? 1 : 0).join(' > ');
    const skip = test.annotations.find((a) => a.type === 'skip');
    const note = test.annotations.filter((a) => a.type === 'note').map((a) => a.description).join('; ') || undefined;
    const row: Row = { capability, case: name, status: 'pass', durationMs: result.duration, ...(note ? { note } : {}) };
    if (result.status === 'skipped') {
      if (skip?.description) Object.assign(row, { status: 'skip', reason: skip.description });
      else Object.assign(row, { status: 'fail', error: 'Skipped without a reason (every skip must say why).' });
    } else if (result.status !== 'passed') {
      Object.assign(row, { status: 'fail', error: stripAnsi(result.errors.map((e) => e.message ?? e.stack ?? '').join('\n')).slice(0, 3000) });
    }
    this.rows.push(row);
  }

  onEnd(result: FullResult) {
    const order = (row: Row) => row.capability;
    this.rows.sort((a, b) => order(a).localeCompare(order(b), undefined, { numeric: true }) || a.case.localeCompare(b.case));
    const areas = [...new Set(this.rows.map((r) => r.capability))];
    const summary = areas.map((area) => {
      const rows = this.rows.filter((r) => r.capability === area);
      return { capability: area, pass: rows.filter((r) => r.status === 'pass').length, fail: rows.filter((r) => r.status === 'fail').length, skip: rows.filter((r) => r.status === 'skip').length };
    });
    const notesFile = join(here, '.build', 'build-notes.json');
    const buildNotes = existsSync(notesFile) ? JSON.parse(readFileSync(notesFile, 'utf8')) : [];
    const report = { generatedAt: new Date().toISOString(), runStatus: result.status, durationMs: Date.now() - this.started, summary, buildNotes, cases: this.rows };
    writeFileSync(join(here, 'validation-report.json'), JSON.stringify(report, null, 2));
    writeFileSync(join(here, 'validation-report.md'), this.markdown(report));
    const totals = summary.reduce((t, s) => ({ pass: t.pass + s.pass, fail: t.fail + s.fail, skip: t.skip + s.skip }), { pass: 0, fail: 0, skip: 0 });
    console.log(`\n[validate] ${totals.pass} pass, ${totals.fail} fail, ${totals.skip} skip -> validation/validation-report.md`);
  }

  private markdown(report: { generatedAt: string; durationMs: number; summary: { capability: string; pass: number; fail: number; skip: number }[]; buildNotes: { step: string; errors: string[]; total: number }[]; cases: Row[] }): string {
    const mark = { pass: 'PASS', fail: 'FAIL', skip: 'SKIP' } as const;
    const lines = [`# BuilderForce WebContainers validation report`, '', `Generated ${report.generatedAt} (${Math.round(report.durationMs / 1000)}s, Chromium via Playwright).`, '', '## Summary', '', '| Capability | Pass | Fail | Skip |', '|---|---:|---:|---:|'];
    for (const s of report.summary) lines.push(`| ${s.capability} | ${s.pass} | ${s.fail} | ${s.skip} |`);
    for (const s of report.summary) {
      lines.push('', `## ${s.capability}`, '', '| Case | Result | ms | Detail |', '|---|---|---:|---|');
      for (const row of report.cases.filter((r) => r.capability === s.capability)) {
        const detail = (row.status === 'fail' ? row.error : row.status === 'skip' ? row.reason : row.note) ?? '';
        lines.push(`| ${row.case} | ${mark[row.status]} | ${Math.round(row.durationMs)} | ${detail.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').slice(0, 400)} |`);
      }
    }
    const failures = report.cases.filter((r) => r.status === 'fail');
    if (failures.length) {
      lines.push('', '## Failures', '');
      for (const row of failures) lines.push(`### ${row.capability} > ${row.case}`, '', '```', row.error ?? '', '```', '');
    }
    if (report.buildNotes.length) {
      lines.push('', '## Build notes', '');
      for (const note of report.buildNotes) lines.push(`- **${note.step}** (${note.total}): ${note.errors.slice(0, 4).join(' / ').replace(/\n/g, ' ')}`);
    }
    return lines.join('\n') + '\n';
  }
}
