/**
 * `POST /__bf/report` (host page's origin, behind the launch-token check in `pageRoutes.ts`):
 * the page reports a setup step's outcome, its application's log lines or a failure. Each
 * report is credential-scrubbed, written by the diagnostics writer (the one writer of the
 * diagnostics folder) and handed to the host's `onReport` / `onLog` / `onError`. This route is
 * separate from the preview origins' `/__bfwc/report` (a preview page's load report).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { scrubCredentials } from '../../security/securityEvent.js';
import { MAX_REPORT_BYTES, type LauncherReport } from '../protocol.js';
import type { DiagnosticsWriter } from './diagnosticsWriter.js';
import { readBoundedBody, send, sendText } from './httpResponses.js';
import { apiHeaders } from './previewHeaders.js';

const KINDS: ReadonlySet<string> = new Set(['setup', 'log', 'error', 'diagnostics']);
const MAX_LINES = 2_000;
const MAX_TEXT = 256 * 1024;

export interface ReportCallbacks {
  onReport?(report: LauncherReport): void;
  onLog?(line: string): void;
  onError?(error: unknown): void;
}

/** The report in `value`, with every text scrubbed and bounded; null when it is not a report. */
export function parseLauncherReport(value: unknown, now: () => Date = () => new Date()): LauncherReport | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (typeof input.kind !== 'string' || !KINDS.has(input.kind)) return null;
  const text = (item: unknown) => scrubCredentials(String(item)).slice(0, MAX_TEXT);
  const report: LauncherReport = { kind: input.kind as LauncherReport['kind'], at: now().toISOString() };
  if (typeof input.subject === 'string') report.subject = text(input.subject).slice(0, 512);
  if (typeof input.text === 'string') report.text = text(input.text);
  if (Array.isArray(input.lines)) report.lines = input.lines.slice(0, MAX_LINES).map(text);
  if (typeof input.exitCode === 'number' && Number.isInteger(input.exitCode)) report.exitCode = input.exitCode;
  return report;
}

export interface ReportSink {
  accept(report: LauncherReport): Promise<void>;
  /** A failure of the launcher itself: written like a report of kind `error` and handed to `onError`. */
  fail(error: unknown): Promise<void>;
}

/** Callbacks never throw into the launcher: a host's failing callback is reported to its own `onError`, once. */
function guarded(callbacks: ReportCallbacks, call: () => void): void {
  try {
    call();
  } catch (error) {
    try {
      callbacks.onError?.(error);
    } catch {
      // A failing onError has nowhere left to report to.
    }
  }
}

export function createReportSink(writer: DiagnosticsWriter, callbacks: ReportCallbacks): ReportSink {
  let fullReported = false;
  async function write(report: LauncherReport): Promise<void> {
    const written = await writer.write(report.kind, report);
    if (!written && !fullReported) {
      fullReported = true;
      guarded(callbacks, () => callbacks.onError?.(new Error('The diagnostics file is full; further reports are not written to disk.')));
    }
  }
  return {
    async accept(report) {
      await write(report);
      guarded(callbacks, () => callbacks.onReport?.(report));
      for (const line of report.lines ?? (report.kind === 'log' && report.text ? [report.text] : [])) guarded(callbacks, () => callbacks.onLog?.(line));
      if (report.kind === 'error') guarded(callbacks, () => callbacks.onError?.(new Error(report.text ?? report.subject ?? 'The page reported an error.')));
    },
    async fail(error) {
      guarded(callbacks, () => callbacks.onError?.(error));
      const text = scrubCredentials(error instanceof Error ? error.message : String(error));
      await write({ kind: 'error', at: new Date().toISOString(), subject: 'launcher', text }).catch(() => undefined);
    },
  };
}

export async function serveReport(req: IncomingMessage, res: ServerResponse, sink: ReportSink): Promise<void> {
  const text = apiHeaders('text/plain; charset=utf-8');
  if (req.method !== 'POST') return sendText(req, res, 405, { ...text, Allow: 'POST' }, 'Method not allowed.');
  const body = await readBoundedBody(req, MAX_REPORT_BYTES);
  if (body === null) return sendText(req, res, 413, text, 'The report is too large.');
  let report: LauncherReport | null = null;
  try {
    report = parseLauncherReport(JSON.parse(body.toString('utf8')));
  } catch {
    // Not JSON: the 400 below.
  }
  if (!report) return sendText(req, res, 400, text, 'Not a launcher report.');
  try {
    await sink.accept(report);
  } catch (error) {
    await sink.fail(error);
    return sendText(req, res, 500, text, 'The report could not be written.');
  }
  send(req, res, 204, apiHeaders('text/plain; charset=utf-8'));
}
