/** The manifest's scheduler: jobs AND agent cron triggers under one lock, driven by timers or by a host's `runDue`. */
import { describe, expect, it } from 'vitest';
import type { AppManifest } from '@seanhogg/builderforce-webcontainers-core/manifest';
import { createManifestScheduler, type ScheduleCursors, type ScheduleHost, type ScheduleSkipReason } from '../../src/app/manifestScheduler.js';
import { storageCursors } from '../../src/app/browserScheduleHost.js';
import type { AgentHostEvent, AgentHostPort } from '@seanhogg/builderforce-webcontainers-core';
import { agentTriggerFire, type ScheduledTrigger } from '../../src/app/jobScheduler.js';
import type { LeaseState, RuntimeLease } from '../../src/shared/runtimeLease.js';

function fakeLease(initial: LeaseState): RuntimeLease & { grant(token: number): void; listeners: number } {
  let state = initial;
  const listeners: Array<() => void> = [];
  return {
    get state() {
      return state;
    },
    get listeners() {
      return listeners.length;
    },
    onOwner(listener) {
      listeners.push(listener);
    },
    release() {
      state = { kind: 'owned-elsewhere' };
    },
    assertFence(token) {
      return state.kind === 'owner' && state.fencingToken === token;
    },
    grant(token) {
      state = { kind: 'owner', fencingToken: token };
      for (const listener of listeners) listener();
    },
  };
}

function memoryCursors(): ScheduleCursors & { values: Map<string, number> } {
  const values = new Map<string, number>();
  return { values, read: (key) => values.get(key), write: (key, ms) => (values.set(key, ms), true) };
}

/** A host whose clock and timers the test moves by hand. */
function fakeHost(startIso: string, lease: RuntimeLease = fakeLease({ kind: 'owner', fencingToken: 1 }), cursors = memoryCursors()) {
  let clock = Date.parse(startIso);
  const timers = new Map<number, { fn: () => void; at: number }>();
  let id = 0;
  const errors: unknown[] = [];
  const skipped: Array<{ id: string; reason: ScheduleSkipReason }> = [];
  const host: ScheduleHost = {
    lease,
    cursors,
    now: () => new Date(clock),
    setTimer: (fn, ms) => (timers.set(++id, { fn, at: clock + ms }), id),
    clearTimer: (handle) => void timers.delete(handle as number),
    onError: (error) => errors.push(error),
    onSkip: (trigger, _at, reason) => skipped.push({ id: trigger.id, reason }),
  };
  return {
    host,
    cursors,
    errors,
    skipped,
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
    jumpTo(iso: string) {
      clock = Date.parse(iso);
    },
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const MANIFEST: Pick<AppManifest, 'jobs' | 'agents'> = {
  jobs: { digest: { schedule: '0 * * * *', run: { service: 'api', command: 'node digest.js' } } },
  agents: {
    research: { role: 'research', triggers: [{ manual: true }, { cron: '30 * * * *' }] },
    writer: { role: 'writer', triggers: [{ event: 'draft.requested' }] },
  },
};

describe('createManifestScheduler', () => {
  it('collects the jobs and the agents\' cron triggers (not their manual or event triggers)', () => {
    const { host } = fakeHost('2026-12-10T10:05:00Z');
    const scheduler = createManifestScheduler({ manifest: MANIFEST, host, scope: 'p' });
    expect(scheduler.triggers.map((trigger) => trigger.id)).toEqual(['job:digest', 'agent:research:1']);
    expect(scheduler.invalid).toEqual([]);
  });

  it('fires a job through the job target and an agent trigger through the agent target, under the lock', async () => {
    const clock = fakeHost('2026-12-10T10:05:00Z');
    const jobs: string[] = [];
    const agents: Array<{ id: string; at: string }> = [];
    const scheduler = createManifestScheduler({
      manifest: MANIFEST,
      host: clock.host,
      scope: 'p',
      targets: { job: async (name, _job, at) => void jobs.push(`${name}@${at.toISOString()}`) },
    });
    scheduler.bind({ agent: async (trigger: ScheduledTrigger, at: Date) => void agents.push({ id: trigger.id, at: at.toISOString() }) });
    scheduler.start();
    clock.advanceTo('2026-12-10T11:00:30Z');
    await flush();
    expect(agents).toEqual([{ id: 'agent:research:1', at: '2026-12-10T10:30:00.000Z' }]);
    expect(jobs).toEqual(['digest@2026-12-10T11:00:00.000Z']);
    expect(clock.errors).toEqual([]);
  });

  it('an agent cron trigger bound to agentTriggerFire starts the agent\'s run through the host port', async () => {
    const clock = fakeHost('2026-12-10T10:05:00Z');
    const runs: Array<{ agentId: string; correlationId: string | undefined }> = [];
    const agentHost: AgentHostPort = {
      async start(agentId, input) {
        runs.push({ agentId, correlationId: input.correlation.correlationId });
        return { runId: `run-${runs.length}` };
      },
      async steer() {},
      async cancel() {},
      async *events(): AsyncIterable<AgentHostEvent> {},
    };
    const scheduler = createManifestScheduler({ manifest: MANIFEST, host: clock.host, scope: 'p' });
    scheduler.bind({ agent: agentTriggerFire(agentHost, { environmentId: 'env-1', runtimeId: 'rt-1' }) });
    scheduler.start();
    clock.advanceTo('2026-12-10T10:30:10Z');
    await flush();
    expect(runs).toEqual([{ agentId: 'research', correlationId: 'agent:research:1@2026-12-10T10:30:00.000Z' }]);
    expect(clock.errors).toEqual([]);
  });

  it('skips an agent fire while nothing is bound to run it, and an unbound target stops receiving fires', async () => {
    const clock = fakeHost('2026-12-10T10:05:00Z');
    const scheduler = createManifestScheduler({ manifest: { agents: MANIFEST.agents }, host: clock.host, scope: 'p' });
    const fired: string[] = [];
    const unbind = scheduler.bind({ agent: async (trigger) => void fired.push(trigger.id) });
    scheduler.start();
    clock.advanceTo('2026-12-10T10:30:10Z');
    await flush();
    expect(fired).toEqual(['agent:research:1']);
    unbind();
    clock.advanceTo('2026-12-10T11:30:10Z');
    await flush();
    expect(fired).toHaveLength(1);
    expect(clock.skipped).toEqual([{ id: 'agent:research:1', reason: 'no-target' }]);
  });

  it('fires nothing while another tab owns the lock, and arms when ownership moves here', async () => {
    const lease = fakeLease({ kind: 'owned-elsewhere' });
    const clock = fakeHost('2026-12-10T10:05:00Z', lease);
    const fired: string[] = [];
    const scheduler = createManifestScheduler({ manifest: { agents: MANIFEST.agents }, host: clock.host, scope: 'p', targets: { agent: async (t) => void fired.push(t.id) } });
    scheduler.start();
    clock.advanceTo('2026-12-10T10:31:00Z');
    await flush();
    expect(fired).toEqual([]);
    expect(await scheduler.runDue()).toBe(0);
    lease.grant(2);
    clock.advanceTo('2026-12-10T11:30:05Z');
    await flush();
    expect(fired).toEqual(['agent:research:1']);
  });

  it('keeps each fire in the cursors, so a second scheduler over the same cursors does not repeat it', async () => {
    const cursors = memoryCursors();
    const fired: string[] = [];
    const first = fakeHost('2026-12-10T10:05:00Z', undefined, cursors);
    const a = createManifestScheduler({ manifest: { agents: MANIFEST.agents }, host: first.host, scope: 'p', targets: { agent: async (t, at) => void fired.push(`${t.id}@${at.toISOString()}`) } });
    first.jumpTo('2026-12-10T10:30:00Z');
    expect(await a.runDue()).toBe(1);
    const second = fakeHost('2026-12-10T10:30:00Z', undefined, cursors);
    const b = createManifestScheduler({ manifest: { agents: MANIFEST.agents }, host: second.host, scope: 'p', targets: { agent: async (t, at) => void fired.push(`${t.id}@${at.toISOString()}`) } });
    expect(await b.runDue()).toBe(0);
    expect(fired).toEqual(['agent:research:1@2026-12-10T10:30:00.000Z']);
  });

  it('runDue (a cloud alarm) fires the latest due instant of each trigger once and settles when they ran', async () => {
    const clock = fakeHost('2026-12-10T08:00:00Z');
    const fired: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    const scheduler = createManifestScheduler({
      manifest: MANIFEST,
      host: clock.host,
      scope: 'p',
      targets: {
        job: async (name, _job, at) => {
          fired.push(`job:${name}@${at.toISOString()}`);
          await slow;
        },
        agent: async (t, at) => void fired.push(`${t.id}@${at.toISOString()}`),
      },
    });
    clock.jumpTo('2026-12-10T11:45:00Z');
    expect(scheduler.nextFireAt()?.toISOString()).toBe('2026-12-10T12:00:00.000Z');
    const ran = scheduler.runDue();
    await flush();
    let settled = false;
    void scheduler.idle().then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    release();
    expect(await ran).toBe(2);
    await flush();
    expect(settled).toBe(true);
    expect(fired.sort()).toEqual(['agent:research:1@2026-12-10T11:30:00.000Z', 'job:digest@2026-12-10T11:00:00.000Z']);
    expect(await scheduler.runDue()).toBe(0);
  });

  it('reports a failed fire to the host and keeps the cursor (no retry storm)', async () => {
    const clock = fakeHost('2026-12-10T10:00:00Z');
    const scheduler = createManifestScheduler({
      manifest: { agents: MANIFEST.agents },
      host: clock.host,
      scope: 'p',
      targets: { agent: async () => { throw new Error('No workforce is launched for this app.'); } },
    });
    clock.jumpTo('2026-12-10T10:30:00Z');
    expect(await scheduler.runDue()).toBe(1);
    expect(clock.errors).toHaveLength(1);
    expect(await scheduler.runDue()).toBe(0);
  });

  it('gives an edited job a cursor of its own', () => {
    const a = fakeHost('2026-12-10T10:00:00Z');
    createManifestScheduler({ manifest: { jobs: MANIFEST.jobs }, host: a.host, scope: 'p' });
    const edited = { digest: { ...MANIFEST.jobs!.digest!, schedule: '15 * * * *' } };
    createManifestScheduler({ manifest: { jobs: edited }, host: { ...a.host }, scope: 'p' });
    expect(a.cursors.values.size).toBe(2);
  });

  it('shares the one claimed lease listener between every trigger', () => {
    const lease = fakeLease({ kind: 'owned-elsewhere' });
    const clock = fakeHost('2026-12-10T10:00:00Z', lease);
    createManifestScheduler({ manifest: MANIFEST, host: clock.host, scope: 'p' }).start();
    expect(lease.listeners).toBe(1);
  });
});

describe('storageCursors', () => {
  it('reads what it wrote, treats junk as absent and a refused write as false', () => {
    const values = new Map<string, string>();
    const cursors = storageCursors({ getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) });
    expect(cursors.write('k', 42)).toBe(true);
    expect(cursors.read('k')).toBe(42);
    values.set('junk', 'not json');
    expect(cursors.read('junk')).toBeUndefined();
    const full = storageCursors({ getItem: () => null, setItem: () => { throw new Error('QuotaExceeded'); } });
    expect(full.write('k', 1)).toBe(false);
    expect(storageCursors(undefined).write('k', 1)).toBe(false);
  });
});
