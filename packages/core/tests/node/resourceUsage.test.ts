/**
 * Measured resource usage (WC-G024): the CPU meter, the memory probes with and without the engine's APIs, how a service's
 * processes add up, and `process.resourceUsage()` / `memoryUsage()` as guest code sees them.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_MEMORY_INTERVAL_MS,
  aggregateResources,
  CpuMeter,
  createUsageSampler,
  parseServiceResources,
  probeAgentMemory,
  probeHeap,
  realmCpuMs,
  realmUsage,
  trackMeter,
  type ResourceReport,
} from '../../src/node/resourceUsage.js';
import { runNode } from './helpers.js';

const clock = () => {
  let t = 0;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
};

describe('CpuMeter', () => {
  it('counts the time spent inside measured callbacks only', () => {
    const time = clock();
    const meter = new CpuMeter(time.now);
    meter.measure(() => time.advance(30));
    time.advance(1000); // idle: not counted
    meter.measure(() => time.advance(12));
    expect(meter.busyMs).toBe(42);
  });

  it('counts a nested callback once, and a throwing one up to the throw', () => {
    const time = clock();
    const meter = new CpuMeter(time.now);
    meter.measure(() => {
      time.advance(5);
      meter.measure(() => time.advance(7));
    });
    expect(meter.busyMs).toBe(12);
    expect(() => meter.measure(() => (time.advance(3), (() => { throw new Error('boom'); })()))).toThrow('boom');
    expect(meter.busyMs).toBe(15);
  });

  it('includes a callback that is still running', () => {
    const time = clock();
    const meter = new CpuMeter(time.now);
    meter.measure(() => {
      time.advance(9);
      expect(meter.busyMs).toBe(9);
    });
  });

  it('a realm total keeps the time of a meter that stopped being live', () => {
    const time = clock();
    const meter = new CpuMeter(time.now);
    const before = realmCpuMs();
    const untrack = trackMeter(meter);
    meter.measure(() => time.advance(20));
    expect(realmCpuMs() - before).toBe(20);
    untrack();
    expect(realmCpuMs() - before).toBe(20);
  });
});

describe('memory probes', () => {
  it('reads the heap where the engine has performance.memory', () => {
    expect(probeHeap({ memory: { usedJSHeapSize: 10, totalJSHeapSize: 40 } })).toEqual({ available: true, heapUsedBytes: 10, heapTotalBytes: 40 });
  });

  it('says why when the engine has no performance.memory (never a made-up number)', () => {
    const reading = probeHeap({});
    expect(reading.available).toBe(false);
    expect(reading).toMatchObject({ reason: expect.stringContaining('performance.memory') });
  });

  it('measures the agent memory where the API exists and reports the engine\'s refusal otherwise', async () => {
    expect(await probeAgentMemory({ measureUserAgentSpecificMemory: async () => ({ bytes: 123 }) })).toEqual({ available: true, bytes: 123 });
    const refused = await probeAgentMemory({ measureUserAgentSpecificMemory: async () => { throw new Error('SecurityError: not isolated'); } });
    expect(refused).toMatchObject({ available: false, reason: expect.stringContaining('not isolated') });
    expect(await probeAgentMemory({})).toMatchObject({ available: false, reason: expect.stringContaining('measureUserAgentSpecificMemory') });
  });
});

describe('createUsageSampler', () => {
  it('regression: isolated workers retain the highest whole-agent sample even without a heap API', async () => {
    const time = clock();
    let bytes = -1;
    const sampler = createUsageSampler({
      perf: { measureUserAgentSpecificMemory: async () => ({ bytes }) },
      now: time.now,
    });
    for (const next of [-1, 0, 128, 32, NaN]) {
      bytes = next;
      time.advance(AGENT_MEMORY_INTERVAL_MS);
      sampler.report();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      const sample = sampler.report();
      expect(sample.memory.available).toBe(false);
      expect(sample.sampledPeakAgentBytes).toBe(next === -1 ? undefined : next === 0 ? 0 : 128);
    }
    const reports = [sampler.report(), { ...sampler.report(), sampledPeakAgentBytes: 96 }];
    const usage = aggregateResources(reports, 0);
    expect(usage.sampledPeakAgentBytes).toBe(128);
    expect(parseServiceResources(usage)).toEqual(usage);
    expect(parseServiceResources({ ...usage, sampledPeakAgentBytes: Infinity })?.sampledPeakAgentBytes).toBeUndefined();
  });

  it('reports the CPU total and the heap, and adds the agent memory once its background measurement lands', async () => {
    const time = clock();
    time.advance(AGENT_MEMORY_INTERVAL_MS);
    const sampler = createUsageSampler({
      perf: { memory: { usedJSHeapSize: 1, totalJSHeapSize: 2 }, measureUserAgentSpecificMemory: async () => ({ bytes: 99 }) },
      cpuMs: () => 7,
      now: time.now,
    });
    expect(sampler.report()).toEqual({ cpuMs: 7, memory: { available: true, heapUsedBytes: 1, heapTotalBytes: 2 } });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(sampler.report().memory).toEqual({ available: true, heapUsedBytes: 1, heapTotalBytes: 2, residentBytes: 99 });
  });

  it('carries the reason when the engine cannot measure memory', () => {
    const report = createUsageSampler({ perf: undefined, cpuMs: () => 3 }).report();
    expect(report.cpuMs).toBe(3);
    expect(report.memory.available).toBe(false);
  });
});

describe('aggregateResources', () => {
  const report = (cpuMs: number, heap?: number): ResourceReport => ({
    cpuMs,
    memory: heap === undefined ? { available: false, reason: 'no heap api' } : { available: true, heapUsedBytes: heap, heapTotalBytes: heap * 2 },
  });

  it('adds the live processes and the CPU of the ones that ended', () => {
    expect(aggregateResources([report(10, 100), report(5, 50)], 40)).toEqual({
      processes: 2,
      cpu: { available: true, ms: 55 },
      memory: { available: true, processesMeasured: 2, heapUsedBytes: 150, heapTotalBytes: 300 },
    });
  });

  it('names the reason when no live process could be measured', () => {
    expect(aggregateResources([report(1)], 0).memory).toEqual({ available: false, reason: 'no heap api' });
    expect(aggregateResources([], 12)).toMatchObject({ processes: 0, cpu: { available: true, ms: 12 }, memory: { available: false, reason: 'No live process to measure.' } });
  });

  it('does not report a zero CPU for a process that has not reported', () => {
    expect(aggregateResources([undefined], 0).cpu).toMatchObject({ available: false });
  });
});

describe('process.resourceUsage() in a node process', () => {
  it('regression: a guest can distinguish the agent sample from unavailable process RSS', async () => {
    const mock = vi.spyOn(realmUsage, 'report').mockReturnValue({
      cpuMs: 0,
      memory: { available: false, reason: 'no heap API' },
      sampledPeakAgentBytes: 8192,
    });
    try {
      const { output, code } = await runNode({
        'index.js': `const r = process.resourceUsage(); console.log(JSON.stringify([r.sampledPeakAgentBytes, r.unavailable.fields]));`,
      });
      expect(code).toBe(0);
      expect(JSON.parse(output.trim())).toEqual([8192, expect.arrayContaining(['maxRSS'])]);
    } finally {
      mock.mockRestore();
    }
  });

  it('regression: process.resourceUsage reports measured cpu time, not constants', async () => {
    const { output, code } = await runNode({
      'index.js': `
        const spin = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };
        const idle = process.resourceUsage().userCPUTime;
        spin(40);
        const busy = process.resourceUsage().userCPUTime;
        const cpu = process.cpuUsage();
        console.log(JSON.stringify({ idle, busy, cpuUser: cpu.user, fields: process.resourceUsage().unavailable.fields }));`,
    });
    const { idle, busy, cpuUser, fields } = JSON.parse(output.trim().split('\n')[0]!) as { idle: number; busy: number; cpuUser: number; fields: string[] };
    expect(busy - idle).toBeGreaterThanOrEqual(30_000); // microseconds: the 40 ms spin was measured
    expect(cpuUser).toBeGreaterThanOrEqual(busy);
    expect(fields).toContain('systemCPUTime'); // what a browser cannot split is named, not faked
    expect(code).toBe(0);
  });

  it('process.memoryUsage() names what it could not measure instead of reporting constants', async () => {
    const { output } = await runNode({
      'index.js': `
        const usage = process.memoryUsage();
        console.log(JSON.stringify({ rss: usage.rss, keys: Object.keys(usage), unavailable: usage.unavailable, rssFn: typeof process.memoryUsage.rss() }));`,
    });
    const result = JSON.parse(output.trim().split('\n')[0]!) as { rss: number; keys: string[]; unavailable: { fields: string[]; reason: string }; rssFn: string };
    expect(result.keys).toEqual(['rss', 'heapTotal', 'heapUsed', 'external', 'arrayBuffers']);
    expect(result.rss).not.toBe(50e6);
    expect(result.unavailable.fields).toContain('external');
    expect(result.unavailable.reason).toBeTruthy();
    expect(result.rssFn).toBe('number');
  });
});
