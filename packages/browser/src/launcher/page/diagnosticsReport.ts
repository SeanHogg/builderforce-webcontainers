/**
 * The launcher page's "Copy diagnostics" text: what the page shows, as one
 * plain-text report a person can paste into an issue — when and where, the
 * application and its environment, the launch status, each service, the issues
 * and declines (worst first, up to {@link REPORT_MAX_PROBLEMS}), and the latest
 * {@link REPORT_MAX_LOG_LINES} log lines (all services, whatever the log
 * filter shows). What is left out is counted. Pure: built from the page's own state, never the runtime's.
 * Its field names are fixed English on purpose: it is read by whoever debugs
 * the launch, whatever language the page speaks. Every line goes through the
 * shield's `scrubCredentials`, and the report opens by saying to review it.
 */
import type { PreviewRuntime } from '../../runtimeOptions.js';
import type { ServiceSnapshot } from '../../app/types.js';
import { scrubCredentials } from '../../security/securityEvent.js';
import type { LaunchTimings } from './launchLog.js';
import type { LaunchHeader, PlanMessage } from './launchPlan.js';
import { clockOf, megabytesOf } from './loadingMath.js';
import type { LogLine } from './logBuffer.js';

/** The most issues and log lines a report lists, so it stays small enough to paste. */
export const REPORT_MAX_PROBLEMS = 200;
export const REPORT_MAX_LOG_LINES = 500;

export function launcherRuntimeDiagnostics(runtime: Pick<PreviewRuntime, 'listProcesses' | 'security' | 'diagnostics'>, applicationId: string): string[] {
  // Each launcher page owns one runtime. Never include process arguments, request URLs or raw shield evidence.
  const processes = runtime.listProcesses();
  const { cdn, cache } = runtime.diagnostics();
  return [
    '## Runtime resources',
    `Processes: ${processes.length}`,
    `Listening ports: ${new Set(processes.flatMap(process => process.ports)).size}`,
    `Package CDN requests: ${cdn.requests} (errors: ${cdn.errors})`,
    `Cache: ${cache}`,
    ...section('Security events', runtime.security().events({ applicationId }).map(event =>
      `- ${event.occurredAt} ${event.context.serviceId} ${event.ruleId} ${event.reasonCode} ${event.action}`), '(none)'),
  ];
}

export interface DiagnosticsState {
  /** When the report was taken. */
  now: Date;
  pageUrl: string;
  userAgent: string;
  /** Null until the launch answered. */
  header: LaunchHeader | null;
  /** The header's status line, and whether it is the start error. */
  status: { text: string; tone: 'busy' | 'ok' | 'error' };
  /** The issues panel's summary (a blocked launch's reason), when shown. */
  summary?: string;
  runtime?: string[];
  services: readonly ServiceSnapshot[];
  problems: readonly PlanMessage[];
  logs: { lines: readonly LogLine[]; dropped: number };
  /** The launch's step timings and plan totals, once the launch began. */
  timings?: LaunchTimings;
}

function timingsSection(timings: LaunchTimings): string[] {
  const { plan, steps, services = [], totalMs } = timings;
  const lines = [
    plan ? `Plan: ${plan.files} files, ${megabytesOf(plan.bytes)} MB, ${plan.folders} folders` : 'Plan: (not received)',
    ...steps.map((step) => `- ${step.id}: start ${clockOf(step.startMs)}, ${step.durationMs === undefined ? 'running' : `took ${clockOf(step.durationMs)}`}`),
    ...services.map((service) => `- service ${service.id}: ${service.event} at ${clockOf(service.atMs)}`),
  ];
  if (totalMs !== undefined) lines.push(`Total: ${clockOf(totalMs)}`);
  return section('Launch timings', lines, '(none)');
}

const section = (title: string, lines: readonly string[], empty: string): string[] => [``, `## ${title}`, ...(lines.length > 0 ? lines : [empty])];

function serviceLine(service: ServiceSnapshot): string {
  const parts = [`${service.id}`, `runtime=${service.runtime}`, `state=${service.state}`];
  if (service.port !== undefined) parts.push(`port=${service.port}`);
  parts.push(`restarts=${service.restarts}`);
  if (service.exitCode !== undefined) parts.push(`exit=${service.exitCode}`);
  if (service.url) parts.push(`url=${service.url}`);
  const line = `- ${parts.join(' ')}`;
  if (!service.error) return line;
  const { phase, message, exitCode, willRestart } = service.error;
  return `${line}\n  failure (${phase}${exitCode !== undefined ? `, exit ${exitCode}` : ''}${willRestart ? ', will restart' : ''}): ${message}`;
}

function problemLine(problem: PlanMessage): string {
  const kind = problem.kind === 'declined' ? 'declined' : problem.kind === 'skipped' ? `skipped ${problem.severity}` : problem.severity;
  const line = `- [${kind}]${problem.subject ? ` ${problem.subject}:` : ''} ${problem.text}`;
  return problem.details?.length ? `${line}\n${problem.details.map((detail) => `  - ${detail}`).join('\n')}` : line;
}

/** Lower is listed first: what explains a failure must survive the cut. */
function problemRank(problem: PlanMessage): number {
  if (problem.kind === 'skipped' && problem.subject) return 4; // one file each; the subject-less "project capped" summary ranks as a warning
  if (problem.severity === 'error') return 0;
  if (problem.kind === 'declined') return 1;
  return problem.severity === 'warning' ? 2 : 3;
}

function problemSection(problems: readonly PlanMessage[]): string[] {
  const listed = [...problems].sort((a, b) => problemRank(a) - problemRank(b)).slice(0, REPORT_MAX_PROBLEMS).map(problemLine);
  const cut = problems.length - listed.length;
  if (cut > 0) listed.push(`- … ${cut} more not listed (see the Issues panel)`);
  return section(`Issues and declines (${problems.length})`, listed, '(none)');
}

function logSection({ lines, dropped }: DiagnosticsState['logs']): string[] {
  const listed = lines.slice(-REPORT_MAX_LOG_LINES);
  let heading = `Logs (${lines.length} lines)`;
  if (listed.length < lines.length) heading = `Logs (${listed.length} of ${lines.length + dropped} lines; ${lines.length + dropped - listed.length} earlier lines not included)`;
  else if (dropped > 0) heading = `Logs (${lines.length} lines, ${dropped} earlier lines dropped)`;
  return section(heading, listed.map((line) => `[${line.serviceId}]${line.source === 'runtime' ? ' (runtime)' : ''} ${line.text}`), '(no output)');
}

export function buildDiagnosticsReport(state: DiagnosticsState): string {
  const { header } = state;
  const lines = [
    'Builderforce launcher diagnostics',
    'Review before sharing: logs may contain secrets. Credentials in URLs, Bearer/Basic values and key=value secrets are redacted; anything else is as logged.',
    `Time: ${state.now.toISOString()}`,
    `Page: ${state.pageUrl}`,
    `User agent: ${state.userAgent}`,
    '',
    '## Application',
    `Name: ${header?.name ?? '(unknown)'}`,
    `Environment: ${header?.environment ?? '(none)'}`,
    `Target: ${header?.target ?? '(none)'}`,
    `Production: ${header?.tier === 'production' ? 'yes' : header?.tier === 'non-production' ? 'no' : '(unknown)'}`,
    `Runtime: builderforce-webcontainers ${header?.runtimeVersion ?? 'unknown'}`,
    `Status: ${state.status.text}`,
    `Start error: ${state.status.tone === 'error' ? state.status.text : '(none)'}`,
  ];
  if (state.runtime) lines.push('', ...state.runtime);
  if (state.summary) lines.push(`Summary: ${state.summary}`);
  lines.push(...section(`Services (${state.services.length})`, state.services.map(serviceLine), '(none)'));
  lines.push(...problemSection(state.problems));
  if (state.timings) lines.push(...timingsSection(state.timings));
  lines.push(...logSection(state.logs));
  // Every line, not just the logs: a URL with credentials can be in a service URL, an error or an issue.
  return `${lines.map(scrubCredentials).join('\n')}\n`;
}
