/**
 * What the page knows of its processes' measured usage: the latest report of each live process Worker (an untrusted message, so
 * checked), and the CPU of processes that already ended, kept per service so a restart does not zero its total.
 */
import { aggregateResources, type ResourceReport, type SecurityContext, type ServiceResources } from '@seanhogg/builderforce-webcontainers-core';

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** A Worker's `usage` report, or undefined when it is not one (a Worker's message is never trusted). */
export function parseResourceReport(value: unknown): ResourceReport | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { cpuMs, memory } = value as { cpuMs?: unknown; memory?: unknown };
  if (!finite(cpuMs) || typeof memory !== 'object' || memory === null) return undefined;
  const reading = memory as Record<string, unknown>;
  if (reading.available === true) {
    if (!finite(reading.heapUsedBytes) || !finite(reading.heapTotalBytes)) return undefined;
    return {
      cpuMs,
      memory: {
        available: true,
        heapUsedBytes: reading.heapUsedBytes,
        heapTotalBytes: reading.heapTotalBytes,
        ...(finite(reading.residentBytes) ? { residentBytes: reading.residentBytes } : {}),
      },
    };
  }
  return typeof reading.reason === 'string' ? { cpuMs, memory: { available: false, reason: reading.reason.slice(0, 200) } } : undefined;
}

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
