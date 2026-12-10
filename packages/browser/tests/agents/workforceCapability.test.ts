/**
 * The `workforce` capability's browser hooks over the runtime — activate launches (and with `kickoff`, starts it
 * once the grants are accepted), deactivate stops it, a checkpoint records whether it ran and a recover launches it
 * again only from a checkpoint this runtime wrote — its `call` passthrough, and the registry and lifecycle a host
 * registers it in (core's data-only definitions replaced, hooks run in dependency order).
 */
import { describe, expect, it, vi } from 'vitest';
import { BUILTIN_CAPABILITIES, PERSISTED_FORMAT_VERSION, WORKFORCE_CAPABILITY, type CapabilityDefinition } from '@seanhogg/builderforce-webcontainers-core';
import {
  browserCapabilityRegistry,
  createAgentsCapability,
  createWorkforceCapability,
  createWorkforceCapabilityHooks,
  loadCapabilities,
  parseWorkforceCheckpoint,
  RUNTIME_WORKFORCE_STATUS,
  type WorkforceLaunch,
  type WorkforceRuntime,
  type WorkforceSession,
} from '../../src/agents.js';

function fakeRuntime(): WorkforceRuntime<WorkforceSession> & { launch: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; checkpoint: ReturnType<typeof vi.fn>; call: ReturnType<typeof vi.fn> } {
  let launched = false;
  return {
    mutates: {} as never,
    launch: vi.fn(async (): Promise<WorkforceLaunch<WorkforceSession>> => {
      launched = true;
      return { ok: true, session: {} as WorkforceSession, already: false };
    }),
    stop: vi.fn(async () => {
      const was = launched;
      launched = false;
      return was;
    }),
    checkpoint: vi.fn(async () => launched),
    call: vi.fn(async () => ({ ok: true as const, result: { agents: [] } })),
    current: () => undefined,
    assign: () => ({ ok: true, result: {} }),
    fireAgentTrigger: async () => {},
    subscribe: () => () => undefined,
  } as never;
}

describe('workforce capability hooks', () => {
  it('is the core definition with a browser load and the runtime\'s call', async () => {
    const runtime = fakeRuntime();
    const capability = createWorkforceCapability(runtime);
    expect(capability).toMatchObject({ id: WORKFORCE_CAPABILITY.id, version: WORKFORCE_CAPABILITY.version, dependsOn: ['agents'] });
    expect(await capability.load?.()).toMatchObject({ activate: expect.any(Function), deactivate: expect.any(Function), checkpoint: expect.any(Function), recover: expect.any(Function) });
    expect(await capability.call(RUNTIME_WORKFORCE_STATUS, { x: 1 })).toEqual({ ok: true, result: { agents: [] } });
    expect(runtime.call).toHaveBeenCalledWith(RUNTIME_WORKFORCE_STATUS, { x: 1 });
  });

  it('activates by launching, kicking off only with `kickoff`', async () => {
    const plain = fakeRuntime();
    await createWorkforceCapabilityHooks(plain).activate!();
    expect(plain.launch).toHaveBeenCalledWith({ start: false });
    const kicking = fakeRuntime();
    await createWorkforceCapabilityHooks(kicking, { kickoff: true }).activate!();
    expect(kicking.launch).toHaveBeenCalledWith({ start: true });
  });

  it('deactivates by stopping it with the run', async () => {
    const runtime = fakeRuntime();
    await createWorkforceCapabilityHooks(runtime).deactivate!();
    expect(runtime.stop).toHaveBeenCalledWith('The app stopped.');
    await createWorkforceCapabilityHooks(runtime, { stopReason: 'Closed.' }).deactivate!();
    expect(runtime.stop).toHaveBeenLastCalledWith('Closed.');
  });

  it('checkpoints whether it ran, stamped with the persisted format version, and recovers a launched one', async () => {
    const runtime = fakeRuntime();
    const hooks = createWorkforceCapabilityHooks(runtime, { kickoff: true });
    expect(await hooks.checkpoint!()).toEqual({ formatVersion: PERSISTED_FORMAT_VERSION, launched: false });
    await hooks.activate!();
    const state = await hooks.checkpoint!();
    expect(state).toEqual({ formatVersion: PERSISTED_FORMAT_VERSION, launched: true });
    const fresh = fakeRuntime();
    await createWorkforceCapabilityHooks(fresh, { kickoff: true }).recover!(state);
    expect(fresh.launch).toHaveBeenCalledWith({ start: true });
    const idle = fakeRuntime();
    await createWorkforceCapabilityHooks(idle).recover!({ formatVersion: PERSISTED_FORMAT_VERSION, launched: false });
    expect(idle.launch).not.toHaveBeenCalled();
  });

  it.each([
    ['not an object', null],
    ['a foreign format version', { formatVersion: PERSISTED_FORMAT_VERSION + 1, launched: true }],
    ['"launched" that is not a boolean', { formatVersion: PERSISTED_FORMAT_VERSION, launched: 'yes' }],
  ])('refuses to recover %s, and launches nothing', async (_label, state) => {
    const runtime = fakeRuntime();
    expect(() => parseWorkforceCheckpoint(state)).toThrow(TypeError);
    await expect(createWorkforceCapabilityHooks(runtime).recover!(state)).rejects.toThrow(TypeError);
    expect(runtime.launch).not.toHaveBeenCalled();
  });
});

describe('browserCapabilityRegistry + loadCapabilities', () => {
  it('registers the hooked definitions in place of core\'s, keeping every other built-in', () => {
    const workforce = createWorkforceCapability(fakeRuntime());
    const registry = browserCapabilityRegistry([workforce]);
    expect(registry.ids()).toEqual(BUILTIN_CAPABILITIES.ids());
    expect(registry.get('workforce')).toBe(workforce);
    expect(registry.get('agents')).toBe(BUILTIN_CAPABILITIES.get('agents'));
    expect(() => browserCapabilityRegistry([workforce, workforce])).toThrow(/registered twice/);
  });

  it('activates dependencies first, deactivates dependents first, and checkpoints and recovers by id', async () => {
    const order: string[] = [];
    const runtime = fakeRuntime();
    runtime.launch.mockImplementation(async () => (order.push('workforce:activate'), { ok: true, session: {}, already: false }));
    runtime.stop.mockImplementation(async () => (order.push('workforce:deactivate'), true));
    const agents = createAgentsCapability({ host: { cancel: async () => void order.push('agents:cancel') }, activeRuns: () => ['run-1'], resumeRuns: async () => void order.push('agents:resume') });
    const lifecycle = await loadCapabilities(browserCapabilityRegistry([createWorkforceCapability(runtime), agents]), ['workforce']);
    expect(lifecycle.order).toEqual(['agents', 'workforce']);
    await lifecycle.activate();
    await lifecycle.deactivate();
    expect(order).toEqual(['workforce:activate', 'workforce:deactivate', 'agents:cancel']);
    const states = await lifecycle.checkpoint();
    expect(Object.keys(states)).toEqual(['agents', 'workforce']);
    order.length = 0;
    await lifecycle.recover({ agents: states.agents });
    expect(order).toEqual(['agents:resume', 'workforce:activate']);
  });

  it('tries every deactivation and raises the failures together', async () => {
    const failing = (id: string): CapabilityDefinition => ({ id, version: 1, dependsOn: [], requires: [], configSchema: {}, load: async () => ({ deactivate: async () => { throw new Error(`${id} failed`); } }) });
    const lifecycle = await loadCapabilities(browserCapabilityRegistry([failing('x-one'), failing('x-two')]), ['x-one', 'x-two']);
    const failure = await lifecycle.deactivate().catch((error: unknown) => error);
    expect((failure as AggregateError).errors.map((error: Error) => error.message)).toEqual(['x-two failed', 'x-one failed']);
  });

  it('refuses a dependency cycle', async () => {
    const def = (id: string, dependsOn: string[]): CapabilityDefinition => ({ id, version: 1, dependsOn, requires: [], configSchema: {} });
    await expect(loadCapabilities(browserCapabilityRegistry([def('x-a', ['x-b']), def('x-b', ['x-a'])]), ['x-a'])).rejects.toThrow(/cycle/);
  });
});
