/**
 * What the page knows of its processes' measured usage: the latest report of each live process Worker (an untrusted message, so
 * checked), and the CPU of processes that already ended, kept per service so a restart does not zero its total.
 */
import { now } from '../shared/clock.js';
import { aggregateResources, isMeasure, parseMemorySample, parseUnavailable, type ResourceReport, type SecurityContext, type ServiceResources } from '@seanhogg/builderforce-webcontainers-core';

/** A Worker's `usage` report, or undefined when it is not one (a Worker's message is never trusted). A `cpuPercent` in it is dropped: only the page works that out. */
export function parseResourceReport(value: unknown): ResourceReport | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { cpuMs, cpuEstimated, memory, sampledPeakAgentBytes } = value as Record<string, unknown>;
  const reading = parseMemorySample(memory) ?? parseUnavailable(memory);
  if (!isMeasure(cpuMs) || !reading) return undefined;
  return {
    cpuMs,
    ...(cpuEstimated === true ? { cpuEstimated } : {}),
    memory: reading,
    ...(isMeasure(sampledPeakAgentBytes) ? { sampledPeakAgentBytes } : {}),
  };
}

/** `next` with its CPU as a share of one core since `previous`; without one on the first report, or when CPU went backwards. */
export function withCpuPercent(previous: ResourceReport | undefined, next: ResourceReport, elapsedMs: number): ResourceReport {
  if (!previous || elapsedMs <= 0 || next.cpuMs < previous.cpuMs) return next;
  return { ...next, cpuPercent: ((next.cpuMs - previous.cpuMs) / elapsedMs) * 100 };
}

/** A Worker's latest report and when the page received it. */
export interface StampedReport {
  report: ResourceReport;
  at: number;
}

/** The latest usage after `message` arrived at `at`; a malformed message keeps the last good report. */
export function receiveUsage(previous: StampedReport | undefined, message: unknown, at: number = now()): StampedReport | undefined {
  const report = parseResourceReport(message);
  if (!report) return previous;
  return { report: withCpuPercent(previous?.report, report, previous ? at - previous.at : 0), at };
}

/** The resources of a service that is one engine Worker (a database), from its latest report. */
export const engineResources = (usage: StampedReport | undefined): ServiceResources => aggregateResources([usage?.report], 0);

const keyOf = (applicationId: string, serviceId: string) => `${applicationId}\u0000${serviceId}`;

export class ProcessUsageLedger {
  private readonly endedCpu = new Map<string, number>();

  /** A process ended: its last reported CPU joins its service's total. */
  retire(context: SecurityContext | undefined, report: ResourceReport | undefined): void {
    if (!context || !report) return;
    const key = keyOf(context.applicationId, context.serviceId);
    this.endedCpu.set(key, (this.endedCpu.get(key) ?? 0) + report.cpuMs);
  }

  /** A service's resources: its live processes' latest reports plus the CPU of those that ended. */
  forService(applicationId: string, serviceId: string, live: readonly (ResourceReport | undefined)[]): ServiceResources {
    return aggregateResources(live, this.endedCpu.get(keyOf(applicationId, serviceId)) ?? 0);
  }

  /** The application was disposed for good. */
  forget(applicationId: string): void {
    for (const key of [...this.endedCpu.keys()]) if (key.startsWith(`${applicationId}\u0000`)) this.endedCpu.delete(key);
  }
}
