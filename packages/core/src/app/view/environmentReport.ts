/**
 * `environmentReport(view, input, labels)`: an environment as diagnostics sections — the application, each service,
 * the issues and declines (worst first, up to {@link REPORT_MAX_ISSUES}), the errors a surface heard, and the latest
 * {@link REPORT_MAX_LOG_LINES} log lines. What is left out is counted. Pure; every word comes from `labels`.
 */
import { fillTemplate, type EnvironmentReportLabels } from './reportLabels.js';
import { diagnosticsSection as sectionOf, type DiagnosticsSection } from './renderDiagnostics.js';
import type { EnvironmentIssue, EnvironmentView, ServiceView } from './types.js';

/** The most issues and log lines a report lists, so it stays small enough to paste. */
export const REPORT_MAX_ISSUES = 200;
export const REPORT_MAX_LOG_LINES = 500;

/** A log line as the report reads it (`ServiceLogEntry` is one). */
export interface ReportLogLine {
  serviceId: string;
  source: 'output' | 'runtime';
  text: string;
}

/** A failure a surface heard about (`ServiceError` is one). */
export interface ReportError {
  serviceId: string;
  phase: string;
  message: string;
}

export interface EnvironmentReportInput {
  /** Oldest first. Absent: no output. */
  logs?: readonly ReportLogLine[];
  /** Lines the log history already lost before `logs` (a bounded buffer's count). */
  droppedLogs?: number;
  /** Absent: no errors section. */
  errors?: readonly ReportError[];
  /** Sections other surfaces contribute, placed after the environment's own. */
  extra?: readonly DiagnosticsSection[];
  /** Lines placed after the `Environment` line (the surface's own facts about it, a target). */
  afterEnvironment?: readonly string[];
  /** Lines at the end of the application's section (a status, a start error). */
  trailing?: readonly string[];
}

function environmentSection(view: EnvironmentView, input: EnvironmentReportInput, labels: EnvironmentReportLabels): DiagnosticsSection {
  const production = view.tier === 'production' ? labels.yes : view.tier === 'non-production' ? labels.no : labels.unknown;
  return {
    id: 'environment',
    title: labels.environmentTitle,
    lines: [
      `${labels.name}: ${view.name ?? labels.unknown}`,
      `${labels.environment}: ${view.environment ?? labels.none}`,
      ...(input.afterEnvironment ?? []),
      `${labels.production}: ${production}`,
      ...(input.trailing ?? []),
    ],
  };
}

function serviceLine(service: ServiceView, labels: EnvironmentReportLabels): string {
  const { fields } = labels;
  const parts = [service.id, `${fields.runtime}=${service.runtime}`, `${fields.state}=${service.state}`];
  if (service.port !== undefined) parts.push(`${fields.port}=${service.port}`);
  parts.push(`${fields.restarts}=${service.restarts}`);
  if (service.exitCode !== undefined) parts.push(`${fields.exit}=${service.exitCode}`);
  if (service.url) parts.push(`${fields.url}=${service.url}`);
  const line = `- ${parts.join(' ')}`;
  if (!service.lastError) return line;
  const { phase, message, exitCode, willRestart } = service.lastError;
  const exit = exitCode !== undefined ? fillTemplate(labels.failureExit, { code: exitCode }) : '';
  const restart = willRestart ? labels.failureWillRestart : '';
  return `${line}\n  ${fillTemplate(labels.failure, { phase, exit, restart, message })}`;
}

function issueLine(issue: EnvironmentIssue, labels: EnvironmentReportLabels): string {
  const kind = issue.kind === 'declined' ? labels.issueDeclined : issue.kind === 'skipped' ? fillTemplate(labels.issueSkipped, { severity: issue.severity }) : issue.severity;
  const line = `- [${kind}]${issue.subject ? ` ${issue.subject}:` : ''} ${issue.text}`;
  return issue.details?.length ? `${line}\n${issue.details.map((detail) => `  - ${detail}`).join('\n')}` : line;
}

/** Lower is listed first: what explains a failure must survive the cut. */
function issueRank(issue: EnvironmentIssue): number {
  if (issue.kind === 'skipped' && issue.subject) return 4; // one file each; the subject-less "project capped" summary ranks as a warning
  if (issue.severity === 'error') return 0;
  if (issue.kind === 'declined') return 1;
  return issue.severity === 'warning' ? 2 : 3;
}

function issuesSection(issues: readonly EnvironmentIssue[], labels: EnvironmentReportLabels): DiagnosticsSection {
  const listed = [...issues].sort((a, b) => issueRank(a) - issueRank(b)).slice(0, REPORT_MAX_ISSUES).map((issue) => issueLine(issue, labels));
  const cut = issues.length - listed.length;
  if (cut > 0) listed.push(`- ${fillTemplate(labels.issuesMore, { count: cut })}`);
  return sectionOf('issues', fillTemplate(labels.issuesTitle, { count: issues.length }), listed, labels.none);
}

function logsSection(lines: readonly ReportLogLine[], dropped: number, labels: EnvironmentReportLabels): DiagnosticsSection {
  const listed = lines.slice(-REPORT_MAX_LOG_LINES);
  const total = lines.length + dropped;
  let title = fillTemplate(labels.logsTitle, { count: lines.length });
  if (listed.length < lines.length) title = fillTemplate(labels.logsTitleCut, { shown: listed.length, total, omitted: total - listed.length });
  else if (dropped > 0) title = fillTemplate(labels.logsTitleDropped, { count: lines.length, dropped });
  const text = listed.map((line) => `[${line.serviceId}]${line.source === 'runtime' ? ` ${labels.logRuntimeMark}` : ''} ${line.text}`);
  return sectionOf('logs', title, text, labels.noOutput);
}

/** The sections, in order: `environment`, `services`, `issues`, `errors` (when given), `logs`, then `input.extra`. */
export function environmentReport(view: EnvironmentView, input: EnvironmentReportInput, labels: EnvironmentReportLabels): DiagnosticsSection[] {
  const sections = [
    environmentSection(view, input, labels),
    sectionOf('services', fillTemplate(labels.servicesTitle, { count: view.services.length }), view.services.map((service) => serviceLine(service, labels)), labels.none),
    issuesSection(view.issues, labels),
  ];
  if (input.errors) {
    const lines = input.errors.map((error) => `- ${fillTemplate(labels.errorLine, { phase: error.phase, serviceId: error.serviceId, message: error.message })}`);
    sections.push(sectionOf('errors', fillTemplate(labels.errorsTitle, { count: input.errors.length }), lines, labels.none));
  }
  sections.push(logsSection(input.logs ?? [], input.droppedLogs ?? 0, labels), ...(input.extra ?? []));
  return sections;
}
