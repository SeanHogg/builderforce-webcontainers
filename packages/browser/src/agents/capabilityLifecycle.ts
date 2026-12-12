/**
 * Where a host REGISTERS the browser hooks of the built-in capabilities and drives them. Core's
 * `BUILTIN_CAPABILITIES` is data only (no `load`); `browserCapabilityRegistry` puts the host's hooked definitions
 * (`createAgentsCapability`, `createWorkforceCapability`) in place of core's, and `loadCapabilities` runs their hooks
 * for the capabilities a launch enables, in dependency order (dependencies first; deactivated in reverse), so every
 * host — a tab, the VS Code launcher page, a cloud container — drives them the same way.
 */
import { BUILTIN_CAPABILITIES, createCapabilityRegistry, orderCapabilities, type CapabilityDefinition, type CapabilityHooks, type CapabilityRegistry } from '@seanhogg/builderforce-webcontainers-core';

/** `base` (default core's built-ins) with each of `hooked` in place of the definition of the same id (or added). */
export function browserCapabilityRegistry(hooked: readonly CapabilityDefinition[], base: CapabilityRegistry = BUILTIN_CAPABILITIES): CapabilityRegistry {
  const byId = new Map<string, CapabilityDefinition>();
  for (const def of hooked) {
    if (byId.has(def.id)) throw new Error(`Capability "${def.id}" is registered twice.`);
    byId.set(def.id, def);
  }
  return createCapabilityRegistry([...base.ids().map((id) => byId.get(id) ?? base.get(id)!), ...hooked.filter((def) => !base.has(def.id))]);
}

export interface CapabilityLifecycle {
  /** The enabled capabilities (and their dependencies) in dependency order. */
  readonly order: readonly string[];
  /** Install then activate each, dependencies first. */
  activate(): Promise<void>;
  /** Deactivate each, dependents first; every one is tried, the failures raised together. */
  deactivate(): Promise<void>;
  /** Each capability's checkpoint, by id (those with a `checkpoint` hook). */
  checkpoint(): Promise<Record<string, unknown>>;
  /** Recover each capability with a state in `states`; activate the rest. Dependencies first. */
  recover(states: Readonly<Record<string, unknown>>): Promise<void>;
}

/** Load the hooks of `enabled` (and what they depend on) from `registry`. Throws on a dependency cycle. */
export async function loadCapabilities(registry: CapabilityRegistry, enabled: readonly string[]): Promise<CapabilityLifecycle> {
  const ordered = orderCapabilities(enabled, registry);
  if (!ordered.ok) throw new Error(`Capabilities depend on each other in a cycle: ${ordered.cycle.join(' -> ')}.`);
  const loaded: Array<{ id: string; hooks: CapabilityHooks }> = [];
  for (const id of ordered.order) {
    const hooks = await registry.get(id)?.load?.();
    if (hooks) loaded.push({ id, hooks });
  }
  const start = async (hooks: CapabilityHooks) => {
    await hooks.install?.();
    await hooks.activate?.();
  };
  return {
    order: ordered.order,
    async activate() {
      for (const { hooks } of loaded) await start(hooks);
    },
    async deactivate() {
      const failures: unknown[] = [];
      for (const { hooks } of [...loaded].reverse()) await hooks.deactivate?.().catch((error: unknown) => failures.push(error));
      if (failures.length) throw new AggregateError(failures, `Deactivating ${failures.length} capability(ies) failed.`);
    },
    async checkpoint() {
      const states: Record<string, unknown> = {};
      for (const { id, hooks } of loaded) if (hooks.checkpoint) states[id] = await hooks.checkpoint();
      return states;
    },
    async recover(states) {
      for (const { id, hooks } of loaded) {
        if (hooks.recover && Object.hasOwn(states, id)) await hooks.recover(states[id]);
        else await start(hooks);
      }
    },
  };
}
