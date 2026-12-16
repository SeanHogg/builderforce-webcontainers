/**
 * What the files read says while it walks and probes the tree, before the plan exists (`scan` lines, filesStream.ts), and
 * the one log line it leaves about how long that took. Throttled: a scan line goes out at most every {@link SCAN_INTERVAL_MS}.
 */
import { formatBytes } from '@seanhogg/builderforce-webcontainers-core';
import type { FilesScanLine } from '../filesStream.js';
import type { FilesPlan, FilesScan } from '../page/launchProgress.js';

/** The least time between two `scan` lines. */
export const SCAN_INTERVAL_MS = 250;

export interface ScanReporter {
  /** A scan line when {@link SCAN_INTERVAL_MS} has passed since the last one, else null. */
  due(scan: FilesScan): FilesScanLine | null;
  /** The closing line before the plan, or null when no scan line was ever sent (a quick walk needs none). */
  last(scan: FilesScan): FilesScanLine | null;
}

export function createScanReporter(now: () => number = Date.now): ScanReporter {
  let lastAt = now();
  let sent = 0;
  return {
    due(scan) {
      const at = now();
      if (at - lastAt < SCAN_INTERVAL_MS) return null;
      lastAt = at;
      sent++;
      return { kind: 'scan', ...scan };
    },
    last: (scan) => (sent === 0 ? null : { kind: 'scan', ...scan }),
  };
}

/** The launcher's log line for a plan: its size, and how long the walk and the selection took. */
export function planLogLine(plan: FilesPlan, elapsedMs: number, cached = false): string {
  return `[bfwc-launch] files plan: ${plan.totalFiles} files, ${formatBytes(plan.totalBytes)} in ${plan.folders.length} folders; walk+select took ${(elapsedMs / 1000).toFixed(1)} s${cached ? ' (kept from an earlier request)' : ''}`;
}
