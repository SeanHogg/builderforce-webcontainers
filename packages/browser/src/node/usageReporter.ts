/** The one timer that reports a Worker's measured usage to the page, whatever the Worker runs. */
import { createBusySampler, createUsageSampler, type ResourceReport } from '@seanhogg/builderforce-webcontainers-core';

/** How often a Worker reports its measured usage to the page. */
export const USAGE_REPORT_INTERVAL_MS = 1000;

export interface UsageReporterOptions {
  post(report: ResourceReport): void;
  report(): ResourceReport;
  intervalMs?: number;
}

/** Report every interval until the returned function is called. */
export function startUsageReporter({ post, report, intervalMs = USAGE_REPORT_INTERVAL_MS }: UsageReporterOptions): () => void {
  const timer = setInterval(() => post(report()), intervalMs);
  return () => clearInterval(timer);
}

/** Report an engine whose work the runtime cannot meter (an interpreter, a database): CPU is estimated, `wasmBytes` is its own memory where it shows it. */
export function startEngineUsageReporter(post: (report: ResourceReport) => void, wasmBytes: () => number | undefined): () => void {
  const busy = createBusySampler();
  const sampler = createUsageSampler({ cpuMs: () => busy.busyMs });
  const stop = startUsageReporter({
    post,
    report() {
      const sample = sampler.report();
      const { memory } = sample;
      const wasm = wasmBytes();
      return { ...sample, cpuEstimated: true, memory: memory.available && wasm !== undefined ? { ...memory, wasmBytes: wasm } : memory };
    },
  });
  return () => {
    stop();
    busy.stop();
  };
}
