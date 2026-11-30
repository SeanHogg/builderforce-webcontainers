/**
 * Application log lines on their way to the launcher (`POST /__bf/report`, kind `log`): batched,
 * so a chatty service is a few requests a second, never one per line. A line is `[service] text`.
 * A failed report is dropped, not retried and never thrown: reporting must not change how the
 * application runs (the page's own log panel still has every line).
 */
import type { ServiceLogEntry } from '../../app/types.js';
import type { LauncherReport } from '../protocol.js';

export interface LogReporterOptions {
  /** Flush this long after the first buffered line (default 500ms). */
  intervalMs?: number;
  /** Flush at once at this many lines (default 200). */
  maxLines?: number;
  setTimer?: (flush: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export function createLogReporter(send: (report: LauncherReport) => Promise<void> | void, options: LogReporterOptions = {}) {
  const intervalMs = options.intervalMs ?? 500;
  const maxLines = options.maxLines ?? 200;
  const setTimer = options.setTimer ?? ((flush, ms) => setTimeout(flush, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let lines: string[] = [];
  let timer: unknown;

  function flush(): void {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
    if (lines.length === 0) return;
    const batch = lines;
    lines = [];
    try {
      void Promise.resolve(send({ kind: 'log', lines: batch })).catch(() => undefined);
    } catch {
      // A sender that throws synchronously is dropped like one that rejects.
    }
  }

  return {
    push(entry: Pick<ServiceLogEntry, 'serviceId' | 'source' | 'text'>): void {
      lines.push(`[${entry.serviceId}]${entry.source === 'runtime' ? ' (runtime)' : ''} ${entry.text}`);
      if (lines.length >= maxLines) flush();
      else if (timer === undefined) timer = setTimer(flush, intervalMs);
    },
    flush,
  };
}

export type LogReporter = ReturnType<typeof createLogReporter>;
