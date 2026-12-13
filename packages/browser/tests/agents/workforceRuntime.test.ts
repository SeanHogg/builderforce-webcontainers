/**
 * The workforce in the runtime: one launch at a time (idempotent), the `runtime.workforce_*` tools answered by ONE
 * handler, a kickoff that waits for the grant review, a stop that wins over a launch still in flight, scheduled agent
 * fires, and the services port every host builds the same way.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  createWorkforceRuntime,
  isRuntimeWorkforceTool,
  RUNTIME_WORKFORCE_ASSIGN,
  RUNTIME_WORKFORCE_LAUNCH,
  RUNTIME_WORKFORCE_STATUS,
  RUNTIME_WORKFORCE_STOP,
  RUNTIME_WORKFORCE_TOOL_KEYS,
  WORKFORCE_TASK_MAX,
  workforceHostServices,
  type WorkforceEngine,
  type WorkforceGrantState,
  type WorkforceHostServices,
  type WorkforceSession,
} from '../../src/agents.js';
import type { ScheduledTrigger } from '../../src/app/jobScheduler.js';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** A grant review a person accepts or declines by hand. */
function grantReview() {
  let state: WorkforceGrantState = 'pending';
  let settle!: (accepted: boolean) => void;
  const decided = new Promise<boolean>((resolve) => (settle = resolve));
  return {
    state: () => state,
    active: () => state === 'accepted',
    activated: () => decided,
    accept() {
      state = 'accepted';
      settle(true);
    },
    decline() {
      state = 'declined';
      settle(false);
    },
  };
}

type FakeSession = WorkforceSession & { assigned: Array<{ agentId: string; task: string; by: string }>; kickoffs: number; stopped: string[]; checkpoints: number };

function fakeSession(grants?: ReturnType<typeof grantReview>): FakeSession {
  const session: FakeSession = {
    assigned: [],
    kickoffs: 0,
    stopped: [],
    checkpoints: 0,
    assign(agentId, task, by) {
      if (grants && !grants.active()) return { ok: false, error: 'The grants are not accepted yet.' };
      if (agentId === 'ghost') return { ok: false, error: 'No agent "ghost".' };
      session.assigned.push({ agentId, task, by });
      return { ok: true, assignmentId: `a${session.assigned.length}` };
    },
    kickoff() {
      if (grants && !grants.active()) return { ok: false, error: 'The grants are not accepted yet.' };
      session.kickoffs++;
      session.assigned.push({ agentId: 'lead', task: 'objectives', by: 'kickoff' });
      return { ok: true, assignmentId: `k${session.kickoffs}` };
    },
    hasAssignments: () => session.assigned.length > 0,
    status: () => ({ agents: ['lead', 'research'], assignments: session.assigned.length }),
    checkpoint: async () => void session.checkpoints++,
    stop: async (reason) => void session.stopped.push(reason ?? ''),
    ...(grants ? { grants } : {}),
  };
  return session;
}

const SERVICES = { manifest: { agents: { lead: {} } } } as unknown as WorkforceHostServices;

function setup(make: () => FakeSession = () => fakeSession(), result: 'ok' | 'no-agents' | 'no-model' = 'ok') {
  const sessions: FakeSession[] = [];
  const engine = vi.fn<WorkforceEngine<FakeSession>>(async () => {
    if (result !== 'ok') return { ok: false, code: result };
    const session = make();
    sessions.push(session);
    return { ok: true, session };
  });
  const runtime = createWorkforceRuntime({ engine, services: () => SERVICES });
  return { engine, runtime, sessions };
}

const trigger = (target: string, source: ScheduledTrigger['source'] = 'agent'): ScheduledTrigger => ({ id: `${source}:${target}:0`, source, target, cron: '0 9 * * 1' }) as ScheduledTrigger;

describe('createWorkforceRuntime', () => {
  it('launches once from the services port; a second launch (or one in flight) answers the same workforce', async () => {
    const { engine, runtime, sessions } = setup();
    const [first, second] = await Promise.all([runtime.launch(), runtime.launch()]);
    expect(engine).toHaveBeenCalledTimes(1);
    expect(engine).toHaveBeenCalledWith(SERVICES);
    expect(first).toMatchObject({ ok: true, already: false });
    expect(second).toMatchObject({ ok: true, already: false });
    expect(await runtime.launch()).toMatchObject({ ok: true, already: true, session: sessions[0] });
    expect(runtime.current()).toBe(sessions[0]);
  });

  it('refuses a manifest without agents or without a model, and launches nothing', async () => {
    expect(await setup(undefined, 'no-agents').runtime.launch()).toEqual({ ok: false, code: 'not-declared' });
    const noModel = setup(undefined, 'no-model');
    expect(await noModel.runtime.call(RUNTIME_WORKFORCE_LAUNCH)).toMatchObject({ ok: false, refusal: { code: 'no-model' } });
    expect(noModel.runtime.current()).toBeUndefined();
  });

  it('answers the runtime.workforce_* tools: launch, status, assign, stop', async () => {
    const { runtime, sessions } = setup();
    expect(await runtime.call(RUNTIME_WORKFORCE_STATUS)).toMatchObject({ ok: false, refusal: { code: 'not-launched' } });
    expect(await runtime.call(RUNTIME_WORKFORCE_LAUNCH, {})).toEqual({ ok: true, result: { agents: ['lead', 'research'], assignments: 0, launched: true } });
    expect(await runtime.call(RUNTIME_WORKFORCE_LAUNCH)).toMatchObject({ ok: true, result: { launched: false } });
    expect(await runtime.call(RUNTIME_WORKFORCE_ASSIGN, { agentId: ' research ', task: 'Find leads.' })).toEqual({ ok: true, result: { agentId: 'research', assignmentId: 'a1' } });
    expect(sessions[0]!.assigned).toEqual([{ agentId: 'research', task: 'Find leads.', by: 'agent' }]);
    expect(await runtime.call(RUNTIME_WORKFORCE_STATUS)).toEqual({ ok: true, result: { agents: ['lead', 'research'], assignments: 1 } });
    expect(await runtime.call(RUNTIME_WORKFORCE_STOP)).toEqual({ ok: true, result: { stopped: true } });
    expect(sessions[0]!.stopped).toEqual(['Stopped by an agent.']);
    expect(runtime.current()).toBeUndefined();
    expect(await runtime.call(RUNTIME_WORKFORCE_STOP)).toMatchObject({ ok: false, refusal: { code: 'not-launched' } });
  });

  it.each([
    ['no agent id', { task: 'x' }],
    ['an empty task', { agentId: 'research', task: '   ' }],
    ['a task too long', { agentId: 'research', task: 'x'.repeat(WORKFORCE_TASK_MAX + 1) }],
  ])('refuses an assign with %s', async (_label, args) => {
    const { runtime } = setup();
    await runtime.launch();
    expect(await runtime.call(RUNTIME_WORKFORCE_ASSIGN, args)).toMatchObject({ ok: false, refusal: { code: 'invalid-argument' } });
  });

  it('passes the engine\'s own refusal of an assign through, and refuses unknown tools and non-object arguments', async () => {
    const { runtime } = setup();
    await runtime.launch();
    expect(runtime.assign('ghost', 'x', 'person')).toEqual({ ok: false, refusal: { code: 'refused', detail: 'No agent "ghost".' } });
    expect(await runtime.call('runtime.workforce_dance')).toMatchObject({ ok: false, refusal: { code: 'unknown-tool' } });
    expect(await runtime.call(RUNTIME_WORKFORCE_STATUS, ['x'])).toMatchObject({ ok: false, refusal: { code: 'invalid-argument' } });
  });

  it('kicks an idle workforce off on launch({ start }), and never twice', async () => {
    const { runtime, sessions } = setup();
    expect(await runtime.launch({ start: true })).toMatchObject({ ok: true, kickoff: { assignmentId: 'k1' } });
    expect(await runtime.launch({ start: true })).not.toHaveProperty('kickoff');
    expect(sessions[0]!.kickoffs).toBe(1);
  });

  it('kickoff waits for the grant review: nothing starts until a person accepts, then it starts once', async () => {
    const review = grantReview();
    const { runtime, sessions } = setup(() => fakeSession(review));
    const launched = await runtime.call(RUNTIME_WORKFORCE_LAUNCH, { start: true });
    expect(launched).toMatchObject({ ok: true, result: { grants: 'pending', kickoff: { waiting: 'The grants are not accepted yet.' } } });
    expect(await runtime.call(RUNTIME_WORKFORCE_ASSIGN, { agentId: 'research', task: 'x' })).toMatchObject({ ok: false, refusal: { code: 'refused', grants: 'pending' } });
    await flush();
    expect(sessions[0]!.kickoffs).toBe(0);
    review.accept();
    await flush();
    expect(sessions[0]!.kickoffs).toBe(1);
  });

  it('a declined review never starts the workforce', async () => {
    const review = grantReview();
    const { runtime, sessions } = setup(() => fakeSession(review));
    await runtime.launch({ start: true });
    review.decline();
    await flush();
    expect(sessions[0]!.kickoffs).toBe(0);
  });

  it('a stop while the launch is in flight stops the workforce it produced, and keeps none', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const session = fakeSession();
    const runtime = createWorkforceRuntime<FakeSession>({
      engine: async () => {
        await gate;
        return { ok: true, session };
      },
      services: () => SERVICES,
    });
    const launching = runtime.launch();
    expect(await runtime.stop('The app stopped.')).toBe(false);
    release();
    expect(await launching).toMatchObject({ ok: false });
    expect(session.stopped).toEqual(['Stopped while it launched.']);
    expect(runtime.current()).toBeUndefined();
  });

  it('tells subscribers about launches and stops, and checkpoints only a launched workforce', async () => {
    const { runtime, sessions } = setup();
    const heard = vi.fn();
    const unsubscribe = runtime.subscribe(heard);
    expect(await runtime.checkpoint()).toBe(false);
    await runtime.launch();
    expect(await runtime.checkpoint()).toBe(true);
    expect(sessions[0]!.checkpoints).toBe(1);
    await runtime.stop('done');
    expect(heard).toHaveBeenCalledTimes(2);
    unsubscribe();
    await runtime.launch();
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('a scheduled agent fire assigns the trigger\'s agent its scheduled task, and fails while nothing runs', async () => {
    const { runtime, sessions } = setup();
    const at = new Date('2026-12-14T09:00:00Z');
    await expect(runtime.fireAgentTrigger(trigger('research'), at)).rejects.toThrow(/No workforce is launched/);
    await expect(runtime.fireAgentTrigger(trigger('digest', 'job'), at)).rejects.toThrow(/not an agent trigger/);
    await runtime.launch();
    await runtime.fireAgentTrigger(trigger('research'), at);
    expect(sessions[0]!.assigned).toEqual([{ agentId: 'research', task: 'Scheduled run (0 9 * * 1) for 2026-12-14T09:00:00.000Z.', by: 'schedule' }]);
    const aborted = new AbortController();
    aborted.abort();
    await runtime.fireAgentTrigger(trigger('research'), at, aborted.signal);
    expect(sessions[0]!.assigned).toHaveLength(1);
  });

  it('knows its tool keys', () => {
    expect(RUNTIME_WORKFORCE_TOOL_KEYS.every(isRuntimeWorkforceTool)).toBe(true);
    expect(isRuntimeWorkforceTool('runtime.agents_start')).toBe(false);
  });
});

describe('workforceHostServices', () => {
  it('assembles the one services port from a host\'s parts, gating on grants by default and reporting blocks to the Shield', () => {
    const shield = { report: vi.fn() };
    const port = {} as never;
    const services = workforceHostServices({
      manifest: { agents: { lead: {} } },
      environment: 'dev',
      durable: true,
      runtime: { fs: { readText: (path) => (path === '/a.md' ? 'hello' : undefined) } },
      application: { applicationId: 'app-1' },
      shield: shield as never,
      environmentPort: () => port,
      report: vi.fn(),
    });
    expect(services).toMatchObject({ environment: 'dev', applicationId: 'app-1', durable: true, awaitGrantAcceptance: true });
    expect(services.readText('/a.md')).toBe('hello');
    expect(services.environmentPort({ id: 'lead' } as never)).toBe(port);
    expect(services).not.toHaveProperty('fetchSource');
    services.blocked?.({ agentId: 'lead', tool: 'env.fs.write' });
    expect(shield.report).toHaveBeenCalledWith('agent.tool_not_allowed', undefined, { applicationId: 'app-1', agentId: 'lead', tool: 'env.fs.write' });
  });

  it('regression: a host\'s canvas port (WC-G022) reaches the services the engine gets; none when the host has none', () => {
    const parts = { manifest: { agents: { lead: {} } }, environment: 'dev', durable: false, runtime: { fs: { readText: () => undefined } }, application: { applicationId: 'app-1' }, shield: { report: vi.fn() } as never, environmentPort: () => ({}) as never, report: vi.fn() };
    const canvas = { schemas: () => [], call: async () => ({ ok: true }) };
    expect(workforceHostServices({ ...parts, canvas }).canvas).toBe(canvas);
    expect(workforceHostServices(parts)).not.toHaveProperty('canvas');
  });
});
