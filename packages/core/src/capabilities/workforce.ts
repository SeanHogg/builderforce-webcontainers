/**
 * The built-in `workforce` capability: the declared agents as an organisation.
 * Its config (`capabilities.workforce`) holds what the agent declarations do
 * not — the business objectives, the departments and who leads them, the
 * autonomy mode every run is gated by, the tools that always need a person's
 * approval, a spend ceiling across all runs, and how the launcher presents the
 * organisation (`world`).
 *
 * The agent entries stay closed: membership, leads and the executive name
 * agents by id, and `validateWorkforce` (manifest level) checks those ids
 * against `agents`. What starts an agent stays on the agent (`triggers`,
 * including `{ event }`), never here. The host carries the behaviour; this
 * definition has no `load`.
 *
 * Imports nothing from `./agents.js`, which lists this definition in
 * `BUILTIN_CAPABILITIES`.
 */
import { isRecord } from '../manifest/overrides.js';
import type { CapabilityConfigIssue, CapabilityDefinition } from './registry.js';

export const WORKFORCE_CAPABILITY_ID = 'workforce';

/**
 * How far agents act on their own. `advisory`: research, recommendations and
 * drafts only — every tool that changes something or reaches outside is
 * refused. `supervised` (default): those tools wait for a person's approval.
 * `autonomous`: the allowlist alone decides, within budgets.
 */
export const AUTONOMY_MODES = ['supervised', 'advisory', 'autonomous'] as const;
export type AutonomyMode = (typeof AUTONOMY_MODES)[number];
export const DEFAULT_AUTONOMY: AutonomyMode = 'supervised';

/** What the launcher shows first. `auto` (default): the app when it serves a page, the agents otherwise. */
export const WORLD_PREVIEWS = ['auto', 'agents', 'app'] as const;
export type WorldPreview = (typeof WORLD_PREVIEWS)[number];

export const OBJECTIVE_PERIODS = ['day', 'week', 'month', 'quarter'] as const;
export type ObjectivePeriod = (typeof OBJECTIVE_PERIODS)[number];

/** A tool key (same shape as `TOOL_KEY_PATTERN`, kept here to avoid importing `./agents.js`). */
const TOOL_KEY = /^[a-z][a-z0-9_]*\.[a-z0-9_](?:\.?[a-z0-9_])*$/;
/** An id: a letter, then letters, digits, `_` and `-` (the manifest's `SERVICE_ID`). */
const ID = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** A business outcome the workforce works toward, measured by `metric` (an event or counter name the host reports). */
export interface WorkforceObjective {
  description: string;
  metric?: string;
  target?: number;
  period?: ObjectivePeriod;
}

export interface WorkforceDepartment {
  /** Shown in the world; default: the department's id. */
  label?: string;
  /** The agent that leads it; must be one of `agents`. */
  lead?: string;
  /** Agent ids. An agent belongs to at most one department. */
  agents: string[];
}

/** Spend ceilings across every run of the workforce, in USD. A run's own `budget` still applies. */
export interface WorkforceBudget {
  usdPerDay?: number;
  usdPerMonth?: number;
}

export interface WorkforcePolicy {
  autonomy?: AutonomyMode;
  objectives?: Record<string, WorkforceObjective>;
  departments?: Record<string, WorkforceDepartment>;
  /** The agent at the top of the organisation (the supervisor every lead reports to). */
  executive?: string;
  /** Tool keys that always wait for a person's approval, whatever the autonomy mode. */
  approvals?: string[];
  budget?: WorkforceBudget;
  world?: { preview?: WorldPreview };
}

const positive = { type: 'number', exclusiveMinimum: 0 };
const idList = { type: 'array', items: { type: 'string', pattern: ID.source } };

/** JSON Schema of `capabilities.workforce`. */
export const WORKFORCE_CONFIG_SCHEMA = {
  type: 'object',
  properties: {
    autonomy: { enum: [...AUTONOMY_MODES] },
    objectives: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        properties: { description: { type: 'string', minLength: 1 }, metric: { type: 'string', pattern: TOOL_KEY.source }, target: positive, period: { enum: [...OBJECTIVE_PERIODS] } },
        required: ['description'],
        additionalProperties: false,
      },
    },
    departments: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        properties: { label: { type: 'string', minLength: 1 }, lead: { type: 'string', pattern: ID.source }, agents: idList },
        required: ['agents'],
        additionalProperties: false,
      },
    },
    executive: { type: 'string', pattern: ID.source },
    approvals: { type: 'array', items: { type: 'string', pattern: TOOL_KEY.source } },
    budget: { type: 'object', properties: { usdPerDay: positive, usdPerMonth: positive }, additionalProperties: false },
    world: { type: 'object', properties: { preview: { enum: [...WORLD_PREVIEWS] } }, additionalProperties: false },
  },
  additionalProperties: false,
} as const;

const KEYS = Object.keys(WORKFORCE_CONFIG_SCHEMA.properties);
const isPositive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0;

function oneOf(value: unknown, allowed: readonly string[], path: string): CapabilityConfigIssue[] {
  return value === undefined || (typeof value === 'string' && allowed.includes(value)) ? [] : [{ path, detail: `Use one of: ${allowed.join(', ')}.` }];
}

function pattern(value: unknown, shape: RegExp, path: string, detail: string): CapabilityConfigIssue[] {
  return value === undefined || (typeof value === 'string' && shape.test(value)) ? [] : [{ path, detail }];
}

function unknownKeys(entry: Record<string, unknown>, allowed: readonly string[], path: string): CapabilityConfigIssue[] {
  return Object.keys(entry)
    .filter((key) => !allowed.includes(key))
    .map((key) => ({ path: path ? `${path}.${key}` : key, detail: `Use one of: ${allowed.join(', ')}.` }));
}

/** Each entry of a keyed section, or one issue when the section is not an object. */
function entries(value: unknown, path: string): { issues: CapabilityConfigIssue[]; list: Array<[string, unknown]> } {
  if (value === undefined) return { issues: [], list: [] };
  if (!isRecord(value)) return { issues: [{ path, detail: 'Expected an object keyed by id.' }], list: [] };
  const list = Object.entries(value);
  return { issues: list.filter(([id]) => !ID.test(id)).map(([id]) => ({ path: `${path}.${id}`, detail: 'An id starts with a letter and has only letters, digits, "_" and "-".' })), list };
}

const OBJECTIVE_KEYS = ['description', 'metric', 'target', 'period'];

function objectiveIssues(id: string, value: unknown): CapabilityConfigIssue[] {
  const path = `objectives.${id}`;
  if (!isRecord(value)) return [{ path, detail: 'Expected { "description", "metric"?, "target"?, "period"? }.' }];
  return [
    ...unknownKeys(value, OBJECTIVE_KEYS, path),
    ...(typeof value.description === 'string' && value.description.trim() ? [] : [{ path: `${path}.description`, detail: 'Describe the objective.' }]),
    ...pattern(value.metric, TOOL_KEY, `${path}.metric`, 'A metric is dotted lowercase segments, e.g. "leads.qualified".'),
    ...(value.target === undefined || isPositive(value.target) ? [] : [{ path: `${path}.target`, detail: 'Expected a positive number.' }]),
    ...oneOf(value.period, OBJECTIVE_PERIODS, `${path}.period`),
  ];
}

const DEPARTMENT_KEYS = ['label', 'lead', 'agents'];

function departmentIssues(id: string, value: unknown): CapabilityConfigIssue[] {
  const path = `departments.${id}`;
  if (!isRecord(value)) return [{ path, detail: 'Expected { "agents", "lead"?, "label"? }.' }];
  const agents = value.agents;
  const agentsOk = Array.isArray(agents) && agents.every((agent) => typeof agent === 'string' && ID.test(agent));
  return [
    ...unknownKeys(value, DEPARTMENT_KEYS, path),
    ...(value.label === undefined || (typeof value.label === 'string' && value.label.trim()) ? [] : [{ path: `${path}.label`, detail: 'Expected a non-empty string.' }]),
    ...pattern(value.lead, ID, `${path}.lead`, 'Expected an agent id.'),
    ...(agentsOk ? [] : [{ path: `${path}.agents`, detail: 'Expected a list of agent ids.' }]),
  ];
}

function budgetIssues(value: unknown): CapabilityConfigIssue[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return [{ path: 'budget', detail: 'Expected { "usdPerDay"?, "usdPerMonth"? }.' }];
  return [
    ...unknownKeys(value, ['usdPerDay', 'usdPerMonth'], 'budget'),
    ...['usdPerDay', 'usdPerMonth'].flatMap((key) => (value[key] === undefined || isPositive(value[key]) ? [] : [{ path: `budget.${key}`, detail: 'Expected a positive number.' }])),
  ];
}

function worldIssues(value: unknown): CapabilityConfigIssue[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return [{ path: 'world', detail: 'Expected { "preview"? }.' }];
  return [...unknownKeys(value, ['preview'], 'world'), ...oneOf(value.preview, WORLD_PREVIEWS, 'world.preview')];
}

function approvalsIssues(value: unknown): CapabilityConfigIssue[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return [{ path: 'approvals', detail: 'Expected a list of tool keys.' }];
  return value.flatMap((tool, index) => (typeof tool === 'string' && TOOL_KEY.test(tool) ? [] : [{ path: `approvals.${index}`, detail: 'A tool key is dotted lowercase segments, e.g. "crm.leads.create"; no wildcards.' }]));
}

function validateWorkforceConfig(config: unknown): CapabilityConfigIssue[] {
  if (!isRecord(config)) return [{ path: '', detail: `Expected an object of ${KEYS.join(', ')}.` }];
  const objectives = entries(config.objectives, 'objectives');
  const departments = entries(config.departments, 'departments');
  return [
    ...unknownKeys(config, KEYS, ''),
    ...oneOf(config.autonomy, AUTONOMY_MODES, 'autonomy'),
    ...objectives.issues,
    ...objectives.list.flatMap(([id, value]) => objectiveIssues(id, value)),
    ...departments.issues,
    ...departments.list.flatMap(([id, value]) => departmentIssues(id, value)),
    ...pattern(config.executive, ID, 'executive', 'Expected an agent id.'),
    ...approvalsIssues(config.approvals),
    ...budgetIssues(config.budget),
    ...worldIssues(config.world),
  ];
}

export const WORKFORCE_CAPABILITY: CapabilityDefinition = {
  id: WORKFORCE_CAPABILITY_ID,
  version: 1,
  // `AGENTS_CAPABILITY_ID`, spelled out to keep `./agents.js` out of this module's imports.
  dependsOn: ['agents'],
  requires: [],
  configSchema: WORKFORCE_CONFIG_SCHEMA,
  validateConfig: validateWorkforceConfig,
};

/** The autonomy a workforce runs with: its declared mode, else `supervised`. Reads a config already validated. */
export function resolveAutonomy(policy: WorkforcePolicy | undefined): AutonomyMode {
  return policy?.autonomy ?? DEFAULT_AUTONOMY;
}
