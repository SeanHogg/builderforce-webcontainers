/**
 * The built-in `intelligence` capability: the information sources an
 * environment watches and the industry intelligence packs it installs. Config
 * is `capabilities.intelligence`.
 *
 * A source names a `connector` (a lowercase key — `hacker-news`, `rss`,
 * `github`, `arxiv`, `huggingface`, `fixture` …) that the HOST's connector
 * registry resolves, exactly as a role is resolved by the host's model router:
 * the runtime never ships connectors, so a connector's own `params` are open
 * here and checked by the host when it starts. What is fixed here is the shape
 * every source shares: when it is read (`schedule`), whether it is on, and its
 * usage policy — what may be kept, for how long, for commercial use, and for
 * training. The defaults are the conservative ones (kept 30 days, never for
 * training, never commercially) and a host must enforce them at run time, not
 * only read them.
 *
 * Imports nothing from `./agents.js`, which lists this definition in
 * `BUILTIN_CAPABILITIES`.
 */
import { isValidTimeZone, parseCron } from '../manifest/cron.js';
import { isRecord } from '../manifest/overrides.js';
import type { CapabilityConfigIssue, CapabilityDefinition } from './registry.js';

export const INTELLIGENCE_CAPABILITY_ID = 'intelligence';

/** A connector or pack key: lowercase, digits and `-` (`AGENT_ROLE_PATTERN`'s shape). */
export const CONNECTOR_KEY_PATTERN = /^[a-z][a-z0-9-]*$/;
const ID = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** What may be done with a source's items. */
export interface SourceUsage {
  /** Items may be kept (indexed, remembered). Default true; false: used in the run that read them, then dropped. */
  store?: boolean;
  /** Days an item is kept. Default 30. */
  retentionDays?: number;
  /** Items may inform commercial actions (outreach, published content). Default false. */
  commercial?: boolean;
  /** Items may train or adapt a model. Default false; never implied by `store`. */
  train?: boolean;
}

export interface IntelligenceSource {
  connector: string;
  /** The connector's own settings (feeds, queries, repositories …), checked by the host's connector. */
  params?: Record<string, unknown>;
  /** Five-field cron; absent: read only when an agent asks. */
  schedule?: string;
  timezone?: string;
  /** Default true. An environment's source can be declared and kept off until its access is authorised. */
  enabled?: boolean;
  usage?: SourceUsage;
}

export interface IntelligencePolicy {
  sources?: Record<string, IntelligenceSource>;
  /** Industry intelligence pack keys (`ai-technology`, `transportation` …), resolved by the host's pack catalog. */
  packs?: string[];
}

export const SOURCE_USAGE_DEFAULTS: Readonly<Required<SourceUsage>> = Object.freeze({ store: true, retentionDays: 30, commercial: false, train: false });

const SOURCE_KEYS = ['connector', 'params', 'schedule', 'timezone', 'enabled', 'usage'];
const USAGE_KEYS = Object.keys(SOURCE_USAGE_DEFAULTS);

/** JSON Schema of `capabilities.intelligence`. */
export const INTELLIGENCE_CONFIG_SCHEMA = {
  type: 'object',
  properties: {
    sources: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        properties: {
          connector: { type: 'string', pattern: CONNECTOR_KEY_PATTERN.source },
          params: { type: 'object' },
          schedule: { type: 'string', minLength: 1 },
          timezone: { type: 'string' },
          enabled: { type: 'boolean' },
          usage: {
            type: 'object',
            properties: { store: { type: 'boolean' }, retentionDays: { type: 'integer', minimum: 1 }, commercial: { type: 'boolean' }, train: { type: 'boolean' } },
            additionalProperties: false,
          },
        },
        required: ['connector'],
        additionalProperties: false,
      },
    },
    packs: { type: 'array', items: { type: 'string', pattern: CONNECTOR_KEY_PATTERN.source } },
  },
  additionalProperties: false,
} as const;

const unknownKeys = (entry: Record<string, unknown>, allowed: readonly string[], path: string): CapabilityConfigIssue[] =>
  Object.keys(entry)
    .filter((key) => !allowed.includes(key))
    .map((key) => ({ path: path ? `${path}.${key}` : key, detail: `Use one of: ${allowed.join(', ')}.` }));

function usageIssues(usage: unknown, path: string): CapabilityConfigIssue[] {
  if (usage === undefined) return [];
  if (!isRecord(usage)) return [{ path, detail: `Expected an object of ${USAGE_KEYS.join(', ')}.` }];
  const issues = unknownKeys(usage, USAGE_KEYS, path);
  for (const key of ['store', 'commercial', 'train']) {
    if (usage[key] !== undefined && typeof usage[key] !== 'boolean') issues.push({ path: `${path}.${key}`, detail: 'Expected true or false.' });
  }
  const days = usage.retentionDays;
  if (days !== undefined && !(typeof days === 'number' && Number.isInteger(days) && days >= 1)) issues.push({ path: `${path}.retentionDays`, detail: 'Expected a whole number of days, 1 or more.' });
  return issues;
}

function sourceIssues(id: string, source: unknown): CapabilityConfigIssue[] {
  const path = `sources.${id}`;
  if (!ID.test(id)) return [{ path, detail: 'An id starts with a letter and has only letters, digits, "_" and "-".' }];
  if (!isRecord(source)) return [{ path, detail: 'Expected { "connector", "params"?, "schedule"?, "enabled"?, "usage"? }.' }];
  const issues = unknownKeys(source, SOURCE_KEYS, path);
  if (!(typeof source.connector === 'string' && CONNECTOR_KEY_PATTERN.test(source.connector))) {
    issues.push({ path: `${path}.connector`, detail: 'A connector is a lowercase key, e.g. "hacker-news".' });
  }
  if (source.params !== undefined && !isRecord(source.params)) issues.push({ path: `${path}.params`, detail: "Expected an object of the connector's settings." });
  if (source.schedule !== undefined) {
    const parsed = typeof source.schedule === 'string' ? parseCron(source.schedule) : { ok: false as const, reason: 'Expected a five-field cron string.' };
    if (!parsed.ok) issues.push({ path: `${path}.schedule`, detail: parsed.reason });
  }
  if (source.timezone !== undefined && !(typeof source.timezone === 'string' && isValidTimeZone(source.timezone))) issues.push({ path: `${path}.timezone`, detail: 'Expected an IANA time zone, e.g. "Europe/London".' });
  if (source.enabled !== undefined && typeof source.enabled !== 'boolean') issues.push({ path: `${path}.enabled`, detail: 'Expected true or false.' });
  issues.push(...usageIssues(source.usage, `${path}.usage`));
  return issues;
}

function validateIntelligenceConfig(config: unknown): CapabilityConfigIssue[] {
  if (!isRecord(config)) return [{ path: '', detail: 'Expected an object of sources, packs.' }];
  const issues = unknownKeys(config, ['sources', 'packs'], '');
  if (config.sources !== undefined) {
    if (isRecord(config.sources)) issues.push(...Object.entries(config.sources).flatMap(([id, source]) => sourceIssues(id, source)));
    else issues.push({ path: 'sources', detail: 'Expected an object keyed by source id.' });
  }
  if (config.packs !== undefined) {
    if (!Array.isArray(config.packs)) issues.push({ path: 'packs', detail: 'Expected a list of pack keys.' });
    else config.packs.forEach((pack, index) => {
      if (!(typeof pack === 'string' && CONNECTOR_KEY_PATTERN.test(pack))) issues.push({ path: `packs.${index}`, detail: 'A pack is a lowercase key, e.g. "ai-technology".' });
    });
  }
  return issues;
}

export const INTELLIGENCE_CAPABILITY: CapabilityDefinition = {
  id: INTELLIGENCE_CAPABILITY_ID,
  version: 1,
  dependsOn: [],
  requires: [],
  configSchema: INTELLIGENCE_CONFIG_SCHEMA,
  validateConfig: validateIntelligenceConfig,
};

/** A source's usage with every default filled in. Reads a config already validated. */
export function resolveSourceUsage(source: Pick<IntelligenceSource, 'usage'>): Required<SourceUsage> {
  return { ...SOURCE_USAGE_DEFAULTS, ...source.usage };
}

/** Whether a source is read at all: declared on (the default) — a host still refuses one whose access is not authorised. */
export const isSourceEnabled = (source: Pick<IntelligenceSource, 'enabled'>): boolean => source.enabled !== false;
