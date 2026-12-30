/**
 * Measured resource usage of a process: what `process.resourceUsage()` / `memoryUsage()` / `cpuUsage()` report and what a process
 * Worker reports to the page for `app.diagnostics()`. Nothing here is a constant: CPU is the time the process's own callbacks held
 * the thread ({@link CpuMeter}); memory is read from the engine where it exposes it (`performance.memory`, and
 * `performance.measureUserAgentSpecificMemory()` where the page is cross-origin isolated). A reading the engine cannot give is
 * `{ available: false, reason }` — never a made-up number — so "unsupported fails explicitly".
 */
import { hostNow, hostPerformance } from './hostClock.js';

/** A measurement, or the explicit reason it could not be taken. */
export type Measured<T> = ({ available: true } & T) | { available: false; reason: string };

export interface MemorySample {
  heapUsedBytes: number;
  heapTotalBytes: number;
  /** The whole agent's memory (`measureUserAgentSpecificMemory`), when the page may measure it; absent otherwise. */
  residentBytes?: number;
  /** WebAssembly memory of a language or database engine, where that engine shows it. */
  wasmBytes?: number;
}

/** One process Worker's report to the page. */
export interface ResourceReport {
  /** Milliseconds the process's callbacks held the thread, since it started. */
  cpuMs: number;
  /** Share of one core since the previous report. Worked out by the page, never taken from a Worker. */
  cpuPercent?: number;
  /** `cpuMs` comes from a {@link createBusySampler}, not from metered callbacks. */
  cpuEstimated?: true;
  memory: Measured<MemorySample>;
  /** Largest observed whole-agent reading since sampling began. This includes the page and other workers. */
  sampledPeakAgentBytes?: number;
}

/** The slice of `performance` read here (Chromium's non-standard `memory`, and the isolated-page API). */
export interface PerformanceMemoryLike {
  memory?: { usedJSHeapSize: number; totalJSHeapSize: number };
  measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
}

/** Accumulates the time spent inside `measure`d callbacks (nesting counted once). */
export class CpuMeter {
  private busy = 0;
  private depth = 0;
  private since = 0;

  constructor(private readonly now: () => number = hostNow) {}

  /** Run `fn`, counting the time it holds the thread. Time inside an outer `measure` is not counted twice. */
  measure<R>(fn: () => R): R {
    if (this.depth++ === 0) this.since = this.now();
    try {
      return fn();
    } finally {
      if (--this.depth === 0) this.busy += Math.max(0, this.now() - this.since);
    }
  }

  /** Milliseconds measured so far, including a callback still running. */
  get busyMs(): number {
    return this.busy + (this.depth > 0 ? Math.max(0, this.now() - this.since) : 0);
  }
}

/** How often a {@link createBusySampler} ticks. */
const BUSY_TICK_MS = 25;
/** Timer jitter: a tick this late still counts as idle. */
const BUSY_TOLERANCE_MS = 5;
/** The longest single wait counted as work: beyond it the computer was more likely asleep. */
const BUSY_MAX_SPAN_MS = 60_000;

export interface BusySamplerOptions {
  now?: () => number;
  setInterval?: (run: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

/**
 * Estimates the time a thread was busy from how late a timer fires, for engines whose work no {@link CpuMeter} sees (an
 * interpreter, a database). Bursts shorter than a tick are missed, so the result is a lower bound: report it as estimated.
 */
export function createBusySampler(options: BusySamplerOptions = {}): { readonly busyMs: number; stop(): void } {
  const now = options.now ?? hostNow;
  const start = options.setInterval ?? ((run, ms) => setInterval(run, ms));
  const clear = options.clearInterval ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>));
  let busy = 0;
  let last = now();
  const timer = start(() => {
    const at = now();
    const late = at - last - BUSY_TICK_MS;
    last = at;
    if (late > BUSY_TOLERANCE_MS) busy += Math.min(late, BUSY_MAX_SPAN_MS);
  }, BUSY_TICK_MS);
  return {
    get busyMs() {
      return busy;
    },
    stop: () => clear(timer),
  };
}

/** Every live process's meter in this realm, plus the time of those that finished: a Worker reports the sum. */
const liveMeters = new Set<CpuMeter>();
let retiredMs = 0;

/** Count `meter` in this realm's total; returns the call that stops counting it live (its time is kept). */
export function trackMeter(meter: CpuMeter): () => void {
  liveMeters.add(meter);
  return () => {
    if (liveMeters.delete(meter)) retiredMs += meter.busyMs;
  };
}

/** Total CPU milliseconds of every process that ran in this realm. */
export function realmCpuMs(): number {
  let total = retiredMs;
  for (const meter of liveMeters) total += meter.busyMs;
  return total;
}

/** Heap numbers from `performance.memory`; unavailable (with the reason) where the engine has none. */
export function probeHeap(perf: PerformanceMemoryLike | undefined = hostPerformance as PerformanceMemoryLike | undefined): Measured<MemorySample> {
  const memory = perf?.memory;
  if (!memory || !Number.isFinite(memory.usedJSHeapSize) || !Number.isFinite(memory.totalJSHeapSize)) {
    return { available: false, reason: 'This engine does not expose performance.memory.' };
  }
  return { available: true, heapUsedBytes: memory.usedJSHeapSize, heapTotalBytes: memory.totalJSHeapSize };
}

/** The whole agent's memory, where the page is cross-origin isolated; the engine's refusal is the reason otherwise. */
export async function probeAgentMemory(
  perf: PerformanceMemoryLike | undefined = hostPerformance as PerformanceMemoryLike | undefined,
): Promise<Measured<{ bytes: number }>> {
  if (typeof perf?.measureUserAgentSpecificMemory !== 'function') {
    return { available: false, reason: 'This engine does not expose performance.measureUserAgentSpecificMemory.' };
  }
  try {
    const { bytes } = await perf.measureUserAgentSpecificMemory();
    return isMeasure(bytes) ? { available: true, bytes } : { available: false, reason: 'measureUserAgentSpecificMemory returned no byte count.' };
  } catch (error) {
    return { available: false, reason: `measureUserAgentSpecificMemory failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** How often (ms) the agent-wide memory is re-measured: the API forces a garbage collection, so it is never per report. */
export const AGENT_MEMORY_INTERVAL_MS = 30_000;

export interface UsageSamplerOptions {
  perf?: PerformanceMemoryLike | undefined;
  /** The CPU total to report. Default {@link realmCpuMs}. */
  cpuMs?: () => number;
  now?: () => number;
}

/** Builds {@link ResourceReport}s: heap and CPU each time, the agent-wide memory in the background at most every {@link AGENT_MEMORY_INTERVAL_MS}. */
export function createUsageSampler(options: UsageSamplerOptions = {}): { report(): ResourceReport } {
  const perf = 'perf' in options ? options.perf : (hostPerformance as PerformanceMemoryLike | undefined);
  const cpuMs = options.cpuMs ?? realmCpuMs;
  const now = options.now ?? hostNow;
  let resident: number | undefined;
  let sampledPeakAgentBytes: number | undefined;
  let probing = false;
  let probedAt = -Infinity;

  const refreshResident = () => {
    if (probing || now() - probedAt < AGENT_MEMORY_INTERVAL_MS || typeof perf?.measureUserAgentSpecificMemory !== 'function') return;
    probing = true;
    probedAt = now();
    void probeAgentMemory(perf).then((reading) => {
      probing = false;
      if (reading.available) sampledPeakAgentBytes = Math.max(sampledPeakAgentBytes ?? 0, reading.bytes);
      resident = reading.available ? reading.bytes : undefined; // an unavailable reading simply leaves residentBytes out of the report
    });
  };

  return {
    report() {
      refreshResident();
      const heap = probeHeap(perf);
      return {
        cpuMs: cpuMs(),
        memory: heap.available && resident !== undefined ? { ...heap, residentBytes: resident } : heap,
        ...(sampledPeakAgentBytes !== undefined ? { sampledPeakAgentBytes } : {}),
      };
    },
  };
}

/** The sampler a process Worker (and `process.memoryUsage()`) reads: one per realm. */
export const realmUsage = createUsageSampler();

export interface CpuReading {
  ms: number;
  /** Percent of one core, summed over live processes (so it can exceed 100); absent until a process has reported twice. */
  percent?: number;
  /** At least one process's figure is estimated from timer lateness. */
  estimated?: true;
}

/** What a service's processes add up to, as `app.diagnostics()` reports it. */
export interface ServiceResources {
  /** Live processes counted below. */
  processes: number;
  /** Largest agent-wide memory sample seen by any live worker, including when the heap API is absent. */
  sampledPeakAgentBytes?: number;
  /** CPU milliseconds of its live processes and those that already ended (its restarts included); unavailable while a live process has not reported. */
  cpu: Measured<CpuReading>;
  /** Heap of its live processes: summed over those that reported one (`processesMeasured`), or why none did. */
  memory: Measured<MemorySample & { processesMeasured: number }>;
}

/** Add a service's live reports (and the CPU its ended processes used) into its {@link ServiceResources}. */
export function aggregateResources(live: readonly (ResourceReport | undefined)[], endedCpuMs: number): ServiceResources {
  const reports = live.filter((report): report is ResourceReport => report !== undefined);
  const measured = reports.flatMap((report) => (report.memory.available ? [report.memory] : []));
  // Workers can see the same agent. Never add their agent-wide observations.
  let highest: number | undefined;
  for (const { sampledPeakAgentBytes } of reports) {
    if (isMeasure(sampledPeakAgentBytes)) highest = Math.max(highest ?? 0, sampledPeakAgentBytes);
  }
  const peak = highest === undefined ? {} : { sampledPeakAgentBytes: highest };
  const ms = endedCpuMs + reports.reduce((sum, report) => sum + report.cpuMs, 0);
  const percents = reports.flatMap((report) => (report.cpuPercent === undefined ? [] : [report.cpuPercent]));
  const cpu: ServiceResources['cpu'] =
    live.length > 0 && reports.length === 0 && endedCpuMs === 0
      ? { available: false, reason: 'No process has reported yet (it just started, or its runtime does not report usage).' }
      : {
          available: true,
          ms,
          ...(percents.length > 0 ? { percent: percents.reduce((sum, percent) => sum + percent, 0) } : {}),
          ...(reports.some((report) => report.cpuEstimated) ? { estimated: true as const } : {}),
        };
  if (measured.length === 0) {
    const reason = reports.find((report) => !report.memory.available)?.memory;
    return {
      ...peak,
      processes: live.length,
      cpu,
      memory: { available: false, reason: reason && !reason.available ? reason.reason : live.length === 0 ? 'No live process to measure.' : 'No process has reported yet.' },
    };
  }
  const residents = measured.filter((sample) => sample.residentBytes !== undefined);
  const wasm = measured.flatMap((sample) => (sample.wasmBytes === undefined ? [] : [sample.wasmBytes]));
  return {
    ...peak,
    processes: live.length,
    cpu,
    memory: {
      available: true,
      processesMeasured: measured.length,
      heapUsedBytes: measured.reduce((sum, sample) => sum + sample.heapUsedBytes, 0),
      heapTotalBytes: measured.reduce((sum, sample) => sum + sample.heapTotalBytes, 0),
      ...(residents.length > 0 ? { residentBytes: residents.reduce((sum, sample) => sum + sample.residentBytes!, 0) } : {}),
      ...(wasm.length > 0 ? { wasmBytes: wasm.reduce((sum, bytes) => sum + bytes, 0) } : {}),
    },
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** A figure a measurement can have. */
export const isMeasure = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const MAX_REASON = 200;

/** `value` as an unavailable measurement, or undefined when it is not one. */
export function parseUnavailable(value: unknown): { available: false; reason: string } | undefined {
  return isRecord(value) && value.available === false && typeof value.reason === 'string' ? { available: false, reason: value.reason.slice(0, MAX_REASON) } : undefined;
}

/** `value` as an available memory sample, or undefined when it is not one. */
export function parseMemorySample(value: unknown): ({ available: true } & MemorySample) | undefined {
  if (!isRecord(value) || value.available !== true || !isMeasure(value.heapUsedBytes) || !isMeasure(value.heapTotalBytes)) return undefined;
  return {
    available: true,
    heapUsedBytes: value.heapUsedBytes,
    heapTotalBytes: value.heapTotalBytes,
    ...(isMeasure(value.residentBytes) ? { residentBytes: value.residentBytes } : {}),
    ...(isMeasure(value.wasmBytes) ? { wasmBytes: value.wasmBytes } : {}),
  };
}

/** Resources read from an untrusted message (a launcher page's frame); undefined unless every figure is well formed. */
export function parseServiceResources(value: unknown): ServiceResources | undefined {
  if (!isRecord(value) || !isMeasure(value.processes) || !isRecord(value.cpu) || !isRecord(value.memory)) return undefined;
  const reading = value.cpu;
  const cpu: ServiceResources['cpu'] | undefined =
    reading.available === true && isMeasure(reading.ms) && (reading.percent === undefined || isMeasure(reading.percent))
      ? { available: true, ms: reading.ms, ...(isMeasure(reading.percent) ? { percent: reading.percent } : {}), ...(reading.estimated === true ? { estimated: true } : {}) }
      : parseUnavailable(reading);
  const sample = parseMemorySample(value.memory);
  const memory: ServiceResources['memory'] | undefined = sample
    ? isMeasure(value.memory.processesMeasured) ? { ...sample, processesMeasured: value.memory.processesMeasured } : undefined
    : parseUnavailable(value.memory);
  const peak = isMeasure(value.sampledPeakAgentBytes) ? { sampledPeakAgentBytes: value.sampledPeakAgentBytes } : {};
  return cpu && memory ? { processes: value.processes, cpu, memory, ...peak } : undefined;
}
