/**
 * The launcher page's "Copy diagnostics" text: what the page shows, as one
 * plain-text report a person can paste into an issue — when and where, the
 * application and its environment, the launch status, each service, the issues
 * and declines (worst first, capped by core's `REPORT_MAX_ISSUES`), and the latest
 * `REPORT_MAX_LOG_LINES` log lines (all services, whatever the log
 * filter shows). What is left out is counted. Pure: built from the page's own state, never the runtime's.
 *
 * The environment's sections (application, services, issues, logs) are core's `environmentReport` over the page's
 * environment projection; this file adds what only the launcher knows (page, runtime resources, launch timings) and
 * joins them with `renderDiagnosticsText`.
 * Its field names are fixed English on purpose: it is read by whoever debugs
 * the launch, whatever language the page speaks. Every line goes through the
 * shield's `scrubCredentials`, and the report opens by saying to review it.
 */
import {
  diagnosticsSection as sectionOf,
  environmentReport,
  renderDiagnosticsText,
  sectionLines,
  type DiagnosticsSection,
  type EnvironmentReportLabels,
} from '@seanhogg/builderforce-webcontainers-core/app/view';
import { formatBytes } from '@seanhogg/builderforce-webcontainers-core';
import type { PreviewRuntime } from '../../runtimeOptions.js';
import type { ServiceSnapshot } from '../../app/types.js';
import { scrubCredentials } from '../../security/securityEvent.js';
import { projectLauncherEnvironment } from './environmentProjection.js';
import type { LaunchTimings } from './launchLog.js';
import type { LaunchHeader, PlanMessage } from './launchPlan.js';
import { clockOf } from './loadingMath.js';
import type { LogLine } from './logBuffer.js';

/** The report's words: English, whatever language the page speaks. */
const LAUNCHER_REPORT_LABELS: EnvironmentReportLabels = {
  environmentTitle: 'Application',
  name: 'Name',
  environment: 'Environment',
  production: 'Production',
  yes: 'yes',
  no: 'no',
  unknown: '(unknown)',
  none: '(none)',
  servicesTitle: 'Services ({count})',
  fields: { runtime: 'runtime', state: 'state', port: 'port', restarts: 'restarts', exit: 'exit', url: 'url' },
  failure: 'failure ({phase}{exit}{restart}): {message}',
  failureExit: ', exit {code}',
  failureWillRestart: ', will restart',
  issuesTitle: 'Issues and declines ({count})',
  issueDeclined: 'declined',
  issueSkipped: 'skipped {severity}',
  issuesMore: '… {count} more not listed (see the Issues panel)',
  errorsTitle: 'Errors ({count})',
  errorLine: '[{phase}] {serviceId}: {message}',
  logsTitle: 'Logs ({count} lines)',
  logsTitleCut: 'Logs ({shown} of {total} lines; {omitted} earlier lines not included)',
  logsTitleDropped: 'Logs ({count} lines, {dropped} earlier lines dropped)',
  logRuntimeMark: '(runtime)',
  noOutput: '(no output)',
};

export function launcherRuntimeDiagnostics(runtime: Pick<PreviewRuntime, 'listProcesses' | 'security' | 'diagnostics'>, applicationId: string): string[] {
  // Each launcher page owns one runtime. Never include process arguments, request URLs or raw shield evidence.
  const processes = runtime.listProcesses();
  const { cdn, cache } = runtime.diagnostics();
  const sections = [
    sectionOf(
      'runtime-resources',
      'Runtime resources',
      [
        `Processes: ${processes.length}`,
        `Listening ports: ${new Set(processes.flatMap(process => process.ports)).size}`,
        `Package CDN requests: ${cdn.requests} (errors: ${cdn.errors})`,
        `Cache: ${cache}`,
      ],
      '(none)',
    ),
    sectionOf('security-events', 'Security events', runtime.security().events({ applicationId }).map(event =>
      `- ${event.occurredAt} ${event.context.serviceId} ${event.ruleId} ${event.reasonCode} ${event.action}`), '(none)'),
  ];
  // The report puts the blank line before the first heading itself.
  return sections.flatMap(sectionLines).slice(1);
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

function timingsSection(timings: LaunchTimings): DiagnosticsSection {
  const { plan, steps, services = [], totalMs } = timings;
  const lines = [
    plan ? `Plan: ${plan.files} files, ${formatBytes(plan.bytes)}, ${plan.folders} folders` : 'Plan: (not received)',
    ...steps.map((step) => `- ${step.id}: start ${clockOf(step.startMs)}, ${step.durationMs === undefined ? 'running' : `took ${clockOf(step.durationMs)}`}`),
    ...services.map((service) => `- service ${service.id}: ${service.event} at ${clockOf(service.atMs)}`),
  ];
  if (totalMs !== undefined) lines.push(`Total: ${clockOf(totalMs)}`);
  return sectionOf('timings', 'Launch timings', lines, '(none)');
}

/** `sections` with `added` placed just before (`before`) or after (`after`) the section with `id`; at the end when there is none. */
function placed(sections: DiagnosticsSection[], where: 'before' | 'after', id: string, added: readonly DiagnosticsSection[]): DiagnosticsSection[] {
  const index = sections.findIndex((section) => section.id === id);
  if (index < 0) return [...sections, ...added];
  const at = where === 'before' ? index : index + 1;
  return [...sections.slice(0, at), ...added, ...sections.slice(at)];
}

export function buildDiagnosticsReport(state: DiagnosticsState): string {
  const { header } = state;
  const view = projectLauncherEnvironment(
    { services: state.services, name: header?.name ?? null, environment: header?.environment ?? null, tier: header?.tier ?? null, issues: state.problems, updatedAt: state.now.getTime() },
    { ordering: 'given' }, // the runtime's start order, as the report always listed them
  );
  const preamble: DiagnosticsSection = {
    id: 'preamble',
    title: '',
    lines: [
      'Builderforce launcher diagnostics',
      'Review before sharing: logs may contain secrets. Credentials in URLs, Bearer/Basic values and key=value secrets are redacted; anything else is as logged.',
      `Time: ${state.now.toISOString()}`,
      `Page: ${state.pageUrl}`,
      `User agent: ${state.userAgent}`,
    ],
  };
  let sections = environmentReport(
    view,
    {
      logs: state.logs.lines,
      droppedLogs: state.logs.dropped,
      afterEnvironment: [`Target: ${header?.target ?? '(none)'}`],
      trailing: [
        `Runtime: builderforce-webcontainers ${header?.runtimeVersion ?? 'unknown'}`,
        `Status: ${state.status.text}`,
        `Start error: ${state.status.tone === 'error' ? state.status.text : '(none)'}`,
      ],
    },
    LAUNCHER_REPORT_LABELS,
  );
  const afterApplication: DiagnosticsSection[] = [];
  if (state.runtime) afterApplication.push({ id: 'runtime', title: '', lines: ['', ...state.runtime] });
  if (state.summary) afterApplication.push({ id: 'summary', title: '', lines: [`Summary: ${state.summary}`] });
  sections = placed(sections, 'after', 'environment', afterApplication);
  if (state.timings) sections = placed(sections, 'before', 'logs', [timingsSection(state.timings)]);
  // Every line, not just the logs: a URL with credentials can be in a service URL, an error or an issue.
  return renderDiagnosticsText([preamble, ...sections], { redact: scrubCredentials });
}
