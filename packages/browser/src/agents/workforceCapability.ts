/**
 * The browser runtime's hooks for the built-in `workforce` capability. Core defines it config-only
 * (`WORKFORCE_CAPABILITY`); the host registers `createWorkforceCapability(runtime)` — `{ ...WORKFORCE_CAPABILITY, load }`
 * — over the application's {@link WorkforceRuntime}, so every host drives the workforce through the same hooks:
 *  - activate: launch it from the accepted manifest (the engine recovers its own durable checkpoint); with `kickoff`,
 *    start it on its objectives once a person accepted its grants;
 *  - deactivate: stop it with the run;
 *  - checkpoint: save its state (stamped with the persisted format version);
 *  - recover: launch it again from a checkpoint this runtime wrote.
 */
import { PERSISTED_FORMAT_VERSION, WORKFORCE_CAPABILITY, type CapabilityDefinition, type CapabilityHooks } from '@seanhogg/builderforce-webcontainers-core';
import type { WorkforceRuntime, WorkforceSession } from './workforceRuntime.js';

/** What a checkpoint of the `workforce` capability holds: whether a workforce was launched (its own state is the engine's store). */
export interface WorkforceCapabilityCheckpoint {
  readonly formatVersion: typeof PERSISTED_FORMAT_VERSION;
  readonly launched: boolean;
}

export interface WorkforceCapabilityOptions {
  /** Start the workforce on its objectives after activation (still only once its grants are accepted). Default false. */
  kickoff?: boolean;
  /** Why a deactivation stops it. */
  stopReason?: string;
}

/** A checkpoint this runtime wrote, or a typed error: a foreign or newer format is never guessed at. */
export function parseWorkforceCheckpoint(state: unknown): WorkforceCapabilityCheckpoint {
  if (typeof state !== 'object' || state === null) throw new TypeError('The workforce checkpoint is not an object.');
  const { formatVersion, launched } = state as Record<string, unknown>;
  if (formatVersion !== PERSISTED_FORMAT_VERSION) throw new TypeError(`The workforce checkpoint has format version ${String(formatVersion)}; this runtime reads ${PERSISTED_FORMAT_VERSION}.`);
  if (typeof launched !== 'boolean') throw new TypeError('The workforce checkpoint "launched" must be a boolean.');
  return { formatVersion, launched };
}

export function createWorkforceCapabilityHooks<S extends WorkforceSession>(runtime: WorkforceRuntime<S>, options: WorkforceCapabilityOptions = {}): CapabilityHooks {
  const activate = async () => {
    await runtime.launch({ start: options.kickoff === true });
  };
  return {
    activate,
    async deactivate() {
      await runtime.stop(options.stopReason ?? 'The app stopped.');
    },
    async checkpoint(): Promise<WorkforceCapabilityCheckpoint> {
      return { formatVersion: PERSISTED_FORMAT_VERSION, launched: await runtime.checkpoint() };
    },
    async recover(state) {
      if (parseWorkforceCheckpoint(state).launched) await activate();
    },
  };
}

/**
 * The registered `workforce` capability: its definition with hooks, and `call` — the `runtime.workforce_*` tools
 * answered by the runtime, so a host passes an agent's tool call straight through.
 */
export interface WorkforceCapability<S extends WorkforceSession = WorkforceSession> extends CapabilityDefinition {
  call: WorkforceRuntime<S>['call'];
  readonly runtime: WorkforceRuntime<S>;
}

/** `WORKFORCE_CAPABILITY` with its browser hooks, for the host's capability registry (`browserCapabilityRegistry`). */
export function createWorkforceCapability<S extends WorkforceSession>(runtime: WorkforceRuntime<S>, options?: WorkforceCapabilityOptions): WorkforceCapability<S> {
  return { ...WORKFORCE_CAPABILITY, runtime, load: async () => createWorkforceCapabilityHooks(runtime, options), call: (tool, args) => runtime.call(tool, args) };
}
