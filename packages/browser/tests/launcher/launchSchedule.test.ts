/**
 * The launcher page's schedule: none without a cron trigger; the agents' cron triggers fired through what a plugin
 * binds (a bind before the lock is claimed applies once it is); jobs this page cannot run reported as a problem while
 * the agent triggers still fire; and a launch disposed while it claims the lock gives the lock back.
 */
import { describe, expect, it, vi } from 'vitest';
import type { AppManifest } from '@seanhogg/builderforce-webcontainers-core/manifest';
import type { RuntimeProvider } from '@seanhogg/builderforce-webcontainers-core/app';
import { launchSchedule } from '../../src/launcher/page/launchSchedule.js';
import type { BrowserScheduleHost, BrowserScheduleHostOptions } from '../../src/app/browserScheduleHost.js';
import type { ScheduledTrigger } from '../../src/app/jobScheduler.js';
import type { PreviewRuntime } from '../../src/runtimeOptions.js';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** A schedule host that owns the lock, with a clock and timers the test moves by hand. */
function fakeScheduleHost(startIso: string) {
  let clock = Date.parse(startIso);
  const timers = new Map<number, { fn: () => void; at: number }>();
  let id = 0;
  const released = vi.fn(async () => {});
  const seen: BrowserScheduleHostOptions[] = [];
  const factory = async (options: BrowserScheduleHostOptions): Promise<BrowserScheduleHost> => {
    seen.push(options);
    const values = new Map<string, number>();
    return {
      lease: { state: { kind: 'owner', fencingToken: 1 }, onOwner: () => undefined, release: released, assertFence: () => true },
      cursors: { read: (key) => values.get(key), write: (key, ms) => (values.set(key, ms), true) },
      now: () => new Date(clock),
      setTimer: (fn, ms) => (timers.set(++id, { fn, at: clock + ms }), id),
      clearTimer: (handle) => void timers.delete(handle as number),
      onError: options.onError,
      release: released,
    };
  };
  return {
    factory: factory as unknown as typeof import('../../src/app/browserScheduleHost.js').browserScheduleHost,
    released,
    seen,
    advanceTo(iso: string) {
      const target = Date.parse(iso);
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        clock = Math.max(clock, next[1].at);
        timers.delete(next[0]);
        next[1].fn();
      }
      clock = target;
    },
  };
}

const AGENTS = { research: { role: 'research', triggers: [{ cron: '30 * * * *' }] } } as unknown as AppManifest['agents'];
const manifest = (extra: Partial<AppManifest> = {}) => ({ version: 1, services: {}, agents: AGENTS, ...extra }) as unknown as AppManifest;

describe('launchSchedule', () => {
  it('is absent when the manifest has no cron trigger', () => {
    expect(launchSchedule({ version: 1, agents: { a: { role: 'a', triggers: [{ manual: true }] } } } as unknown as AppManifest, 'dev', 'p', { problem: () => undefined })).toBeUndefined();
  });

  it('fires an agent cron trigger through what a plugin bound, even when it bound before the lock was claimed', async () => {
    const host = fakeScheduleHost('2026-12-10T10:05:00Z');
    const problems: string[] = [];
    const schedule = launchSchedule(manifest(), 'dev', 'p', { scheduleHost: host.factory, problem: (text) => problems.push(text) })!;
    const providers = [{ id: 'node' }] as unknown as RuntimeProvider[];
    expect(schedule.providers({} as PreviewRuntime, providers)).toBe(providers);
    const fired: string[] = [];
    const unbind = schedule.bind({ agent: async (trigger: ScheduledTrigger, at: Date) => void fired.push(`${trigger.id}@${at.toISOString()}`) });
    await schedule.open({ services: [] });
    expect(host.seen[0]!.scope).toBe(JSON.stringify(['p', 'dev']));
    schedule.start();
    host.advanceTo('2026-12-10T10:30:05Z');
    await flush();
    expect(fired).toEqual(['agent:research:0@2026-12-10T10:30:00.000Z']);
    unbind();
    host.advanceTo('2026-12-10T11:30:05Z');
    await flush();
    expect(fired).toHaveLength(1);
    expect(problems).toEqual([]);
    schedule.dispose();
    expect(host.released).toHaveBeenCalled();
  });

  it('reports jobs this page cannot run as a problem and still schedules the agent triggers', async () => {
    const host = fakeScheduleHost('2026-12-10T10:05:00Z');
    const problems: string[] = [];
    const schedule = launchSchedule(
      manifest({ jobs: { digest: { schedule: '0 * * * *', run: { service: 'api', command: 'node digest.js' } } } } as Partial<AppManifest>),
      'dev',
      'p',
      { scheduleHost: host.factory, problem: (text) => problems.push(text) },
    )!;
    const fired: string[] = [];
    schedule.bind({ agent: async (trigger) => void fired.push(trigger.id) });
    await schedule.open({ services: [] });
    schedule.start();
    host.advanceTo('2026-12-10T11:00:05Z');
    await flush();
    expect(problems).toEqual(['jobs.digest: a Node service is required']);
    expect(fired).toEqual(['agent:research:0']);
    schedule.dispose();
  });

  it('a fire that fails is a problem on the page', async () => {
    const host = fakeScheduleHost('2026-12-10T10:05:00Z');
    const problems: string[] = [];
    const schedule = launchSchedule(manifest(), 'dev', 'p', { scheduleHost: host.factory, problem: (text) => problems.push(text) })!;
    schedule.bind({ agent: async () => { throw new Error('No workforce is launched for this app.'); } });
    await schedule.open({ services: [] });
    schedule.start();
    host.advanceTo('2026-12-10T10:30:05Z');
    await flush();
    expect(problems).toEqual(['agent:research:0: No workforce is launched for this app.']);
    schedule.dispose();
  });

  it('gives the lock back when the launch is disposed while it claims it', async () => {
    const host = fakeScheduleHost('2026-12-10T10:05:00Z');
    const schedule = launchSchedule(manifest(), 'dev', 'p', { scheduleHost: host.factory, problem: () => undefined })!;
    const opening = schedule.open({ services: [] });
    schedule.dispose();
    await opening;
    expect(host.released).toHaveBeenCalled();
  });
});
