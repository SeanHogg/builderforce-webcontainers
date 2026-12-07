/**
 * The built-in `state` capability: how each kind of environment state persists
 * (01-WEBCONTAINERS.md › State management). Config is `capabilities.state`; an
 * absent key takes its default, and an absent `capabilities.state` is the
 * defaults — state management is opt-OUT. `durability` is the one switch the
 * whole stack reads: `durable` (default) keeps state in this browser across
 * reloads and closed tabs; `ephemeral` keeps nothing past the tab. Every other
 * setting refines it, and a resource's `persistent` overrides it for that
 * resource alone (`resourcePersistent`).
 *
 * Secrets are never configurable: they are always secure references, never
 * snapshotted. Processes and connections are not here: they are recreated from
 * the manifest or re-established. The runtime carries the behaviour; this
 * definition has no `load`.
 *
 * Imports nothing from `./agents.js`, which lists this definition in
 * `BUILTIN_CAPABILITIES`.
 */
import { isRecord } from '../manifest/overrides.js';
import type { AppManifest, StateDurability, StatePolicy } from '../manifest/types.js';
import type { CapabilityConfigIssue, CapabilityDefinition } from './registry.js';

export const STATE_CAPABILITY_ID = 'state';

/** Each configurable state kind, its allowed strategies, default first. */
export const STATE_STRATEGIES = {
  durability: ['durable', 'ephemeral'],
  source: ['journal', 'snapshot'],
  transcripts: ['durable', 'none'],
  checkpoints: ['durable', 'none'],
  tempFiles: ['ephemeral', 'durable'],
} as const satisfies Record<keyof StatePolicy, readonly string[]>;

type StateKind = keyof typeof STATE_STRATEGIES;
const STATE_KINDS = Object.keys(STATE_STRATEGIES) as StateKind[];

/** The policy an environment has for every kind it does not set. */
export const STATE_POLICY_DEFAULTS: Readonly<Required<StatePolicy>> = Object.freeze(
  Object.fromEntries(STATE_KINDS.map((kind) => [kind, STATE_STRATEGIES[kind][0]])) as Required<StatePolicy>,
);

/** JSON Schema of `capabilities.state`. */
export const STATE_CONFIG_SCHEMA = {
  type: 'object',
  properties: Object.fromEntries(STATE_KINDS.map((kind) => [kind, { enum: [...STATE_STRATEGIES[kind]], default: STATE_STRATEGIES[kind][0] }])),
  additionalProperties: false,
} as const;

/** What each kind resolves to in an `ephemeral` environment: nothing outlives the tab. */
const EPHEMERAL_POLICY: Readonly<Required<StatePolicy>> = Object.freeze({ durability: 'ephemeral', source: 'journal', transcripts: 'none', checkpoints: 'none', tempFiles: 'ephemeral' });

/** Kinds that cannot be `durable` in an `ephemeral` environment, by the value that would contradict it. */
const DURABLE_VALUES: Partial<Record<StateKind, string>> = { transcripts: 'durable', checkpoints: 'durable', tempFiles: 'durable' };

/**
 * The full policy an environment runs with: `capabilities.state` over the
 * defaults. Absent config is the defaults (`durable`). In an `ephemeral`
 * environment every kind resolves to its non-durable value.
 */
export function resolveStatePolicy(manifest?: Pick<AppManifest, 'capabilities'> | null): Required<StatePolicy> {
  const config = manifest?.capabilities?.state;
  const declared = isRecord(config) ? (config as StatePolicy) : {};
  if (declared.durability === 'ephemeral') return { ...EPHEMERAL_POLICY };
  return { ...STATE_POLICY_DEFAULTS, ...declared };
}

/** Whether a resource keeps its data: its own `persistent` when set, else the environment's durability. */
export const resourcePersistent = (persistent: boolean | undefined, durability: StateDurability): boolean => persistent ?? durability === 'durable';

const SECRETS_DETAIL = 'Secrets are always secure references and are never snapshotted; remove this key.';

function validateStateConfig(config: unknown): CapabilityConfigIssue[] {
  if (!isRecord(config)) return [{ path: '', detail: `Expected an object of ${STATE_KINDS.join(', ')}.` }];
  const ephemeral = config.durability === 'ephemeral';
  return Object.entries(config).flatMap(([key, value]): CapabilityConfigIssue[] => {
    if (key === 'secrets') return [{ path: key, detail: SECRETS_DETAIL }];
    if (!Object.hasOwn(STATE_STRATEGIES, key)) return [{ path: key, detail: `Use one of: ${STATE_KINDS.join(', ')}.` }];
    const allowed: readonly string[] = STATE_STRATEGIES[key as StateKind];
    if (typeof value !== 'string' || !allowed.includes(value)) return [{ path: key, detail: `Use one of: ${allowed.join(', ')}.` }];
    // An ephemeral environment keeps nothing, so a durable kind inside it contradicts it: refused, never silently dropped.
    if (ephemeral && DURABLE_VALUES[key as StateKind] === value) return [{ path: key, detail: `durability "ephemeral" keeps nothing past the tab; remove ${key}: "${value}" or use durability "durable".` }];
    return [];
  });
}

export const STATE_CAPABILITY: CapabilityDefinition = {
  id: STATE_CAPABILITY_ID,
  version: 1,
  dependsOn: [],
  requires: [],
  configSchema: STATE_CONFIG_SCHEMA,
  validateConfig: validateStateConfig,
};
