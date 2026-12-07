import { describe, expect, it } from 'vitest';
import {
  APP_MANIFEST_SCHEMA_V1,
  BUILTIN_CAPABILITIES,
  INTELLIGENCE_CAPABILITY,
  isSourceEnabled,
  resolveAutonomy,
  resolveSourceUsage,
  validateManifest,
  WORKFORCE_CAPABILITY,
  workforcePolicy,
  type AppManifest,
} from '../../src/manifest/index.js';
import { agentsManifest } from '../manifest/agentFixtures.js';

const workforce = (config: unknown) => WORKFORCE_CAPABILITY.validateConfig?.(config) ?? [];
const intelligence = (config: unknown) => INTELLIGENCE_CAPABILITY.validateConfig?.(config) ?? [];

/** The agents fixture (coordinator, developer, tester) organised as a workforce. */
function workforceManifest(change?: (config: Record<string, any>) => void): AppManifest {
  const manifest = agentsManifest();
  const config: Record<string, any> = {
    autonomy: 'supervised',
    executive: 'coordinator',
    objectives: { quality: { description: 'Ship with green tests', metric: 'tests.passed', target: 1, period: 'day' } },
    departments: { engineering: { label: 'Engineering', lead: 'developer', agents: ['developer', 'tester'] } },
    approvals: ['env.fs.write'],
    budget: { usdPerDay: 10, usdPerMonth: 200 },
    world: { preview: 'agents' },
  };
  change?.(config);
  return { ...manifest, capabilities: { ...manifest.capabilities, workforce: config } };
}

describe('the workforce capability', () => {
  it('is built in, depends on agents, and is described in the published schema', () => {
    expect(BUILTIN_CAPABILITIES.get('workforce')).toBe(WORKFORCE_CAPABILITY);
    expect(WORKFORCE_CAPABILITY.dependsOn).toEqual(['agents']);
    expect(APP_MANIFEST_SCHEMA_V1.properties.capabilities.properties).toHaveProperty('workforce');
  });

  it('accepts an empty config and a full one', () => {
    expect(workforce({})).toEqual([]);
    expect(validateManifest(workforceManifest())).toEqual([]);
  });

  it('defaults autonomy to supervised', () => {
    expect(resolveAutonomy(undefined)).toBe('supervised');
    expect(resolveAutonomy({})).toBe('supervised');
    expect(resolveAutonomy({ autonomy: 'advisory' })).toBe('advisory');
  });

  it('refuses unknown keys, modes and malformed entries, with their paths', () => {
    expect(workforce({ mode: 'fast' })).toMatchObject([{ path: 'mode' }]);
    expect(workforce({ autonomy: 'yolo' })).toMatchObject([{ path: 'autonomy' }]);
    expect(workforce({ objectives: { leads: { target: 100 } } })).toMatchObject([{ path: 'objectives.leads.description' }]);
    expect(workforce({ objectives: { leads: { description: 'Leads', target: -1 } } })).toMatchObject([{ path: 'objectives.leads.target' }]);
    expect(workforce({ objectives: { leads: { description: 'Leads', metric: 'Leads Qualified' } } })).toMatchObject([{ path: 'objectives.leads.metric' }]);
    expect(workforce({ departments: { sales: { lead: 'x' } } })).toMatchObject([{ path: 'departments.sales.agents' }]);
    expect(workforce({ departments: { '1bad': { agents: [] } } })).toMatchObject([{ path: 'departments.1bad' }]);
    expect(workforce({ approvals: ['crm.*'] })).toMatchObject([{ path: 'approvals.0' }]);
    expect(workforce({ budget: { usdPerDay: 0 } })).toMatchObject([{ path: 'budget.usdPerDay' }]);
    expect(workforce({ world: { preview: '3d' } })).toMatchObject([{ path: 'world.preview' }]);
    expect(workforce([])).toMatchObject([{ path: '' }]);
  });

  it('reports config issues through the manifest, under capabilities.workforce', () => {
    const issues = validateManifest(workforceManifest((config) => (config.autonomy = 'yolo')));
    expect(issues).toMatchObject([{ code: 'invalid-value', path: 'capabilities.workforce.autonomy' }]);
  });

  it('needs the agents capability', () => {
    const manifest = workforceManifest();
    const { agents: _agents, ...rest } = manifest.capabilities as Record<string, unknown>;
    const issues = validateManifest({ ...manifest, agents: undefined, capabilities: rest });
    expect(issues).toContainEqual(expect.objectContaining({ code: 'capability-missing-dependency', path: 'capabilities.workforce', value: 'agents' }));
  });

  it('checks every agent it names against agents', () => {
    const issues = validateManifest(
      workforceManifest((config) => {
        config.executive = 'ceo';
        config.departments.engineering.agents = ['developer', 'ghost'];
      }),
    );
    expect(issues.filter((issue) => issue.code === 'unknown-agent')).toEqual([
      expect.objectContaining({ path: 'capabilities.workforce.executive', value: 'ceo' }),
      expect.objectContaining({ path: 'capabilities.workforce.departments.engineering.agents.1', value: 'ghost' }),
    ]);
  });

  it('keeps an agent in one department and a lead inside its own department', () => {
    const issues = validateManifest(
      workforceManifest((config) => {
        config.departments.qa = { lead: 'coordinator', agents: ['tester'] };
      }),
    );
    expect(issues).toEqual([
      expect.objectContaining({ code: 'invalid-value', path: 'capabilities.workforce.departments.qa.agents.0', value: 'tester' }),
      expect.objectContaining({ code: 'invalid-value', path: 'capabilities.workforce.departments.qa.lead', value: 'coordinator' }),
    ]);
  });

  it('is read only when its shape is valid', () => {
    expect(workforcePolicy(workforceManifest())).toMatchObject({ executive: 'coordinator' });
    expect(workforcePolicy(workforceManifest((config) => (config.autonomy = 'yolo')))).toBeUndefined();
    expect(workforcePolicy(agentsManifest())).toBeUndefined();
  });
});

describe('workforce event triggers', () => {
  const withTriggers = (triggers: unknown) => {
    const manifest = agentsManifest() as any;
    manifest.agents.tester.triggers = triggers;
    return validateManifest(manifest);
  };

  it('accepts a bare { event } beside a service event', () => {
    expect(withTriggers([{ event: 'opportunity.detected' }, { service: 'api', event: 'deployed' }])).toEqual([]);
  });

  it('refuses a malformed event name and extra keys', () => {
    expect(withTriggers([{ event: 'Opportunity Detected' }])).toMatchObject([{ code: 'invalid-value', path: 'agents.tester.triggers.0.event' }]);
    expect(withTriggers([{ event: 'opportunity.detected', cron: '0 3 * * *' }])).toMatchObject([{ code: 'invalid-value', path: 'agents.tester.triggers.0' }]);
  });

  it('is described in the published schema', () => {
    expect(JSON.stringify(APP_MANIFEST_SCHEMA_V1.$defs.trigger)).toContain('"required":["event"]');
  });
});

describe('the intelligence capability', () => {
  const source = { connector: 'hacker-news', params: { query: 'ai coding costs' }, schedule: '*/30 * * * *', usage: { retentionDays: 7 } };

  it('is built in, needs nothing else, and is described in the published schema', () => {
    expect(BUILTIN_CAPABILITIES.get('intelligence')).toBe(INTELLIGENCE_CAPABILITY);
    expect(INTELLIGENCE_CAPABILITY.dependsOn).toEqual([]);
    expect(APP_MANIFEST_SCHEMA_V1.properties.capabilities.properties).toHaveProperty('intelligence');
  });

  it('accepts sources and packs, and validates in a manifest without agents', () => {
    expect(intelligence({ sources: { hn: source }, packs: ['ai-technology'] })).toEqual([]);
    expect(validateManifest({ version: 1, capabilities: { intelligence: { sources: { hn: source } } } })).toEqual([]);
  });

  it('refuses a bad connector, schedule, time zone, usage and pack', () => {
    expect(intelligence({ sources: { hn: { connector: 'Hacker News' } } })).toMatchObject([{ path: 'sources.hn.connector' }]);
    expect(intelligence({ sources: { hn: { connector: 'rss', schedule: 'hourly' } } })).toMatchObject([{ path: 'sources.hn.schedule' }]);
    expect(intelligence({ sources: { hn: { connector: 'rss', timezone: 'Mars/Base' } } })).toMatchObject([{ path: 'sources.hn.timezone' }]);
    expect(intelligence({ sources: { hn: { connector: 'rss', usage: { train: 'yes', retentionDays: 0, resell: true } } } })).toEqual([
      expect.objectContaining({ path: 'sources.hn.usage.resell' }),
      expect.objectContaining({ path: 'sources.hn.usage.train' }),
      expect.objectContaining({ path: 'sources.hn.usage.retentionDays' }),
    ]);
    expect(intelligence({ sources: { hn: { connector: 'rss', params: 'x' } } })).toMatchObject([{ path: 'sources.hn.params' }]);
    expect(intelligence({ packs: ['AI'] })).toMatchObject([{ path: 'packs.0' }]);
    expect(intelligence({ feeds: [] })).toMatchObject([{ path: 'feeds' }]);
  });

  it('defaults usage to the conservative policy: kept 30 days, never commercial, never for training', () => {
    expect(resolveSourceUsage({})).toEqual({ store: true, retentionDays: 30, commercial: false, train: false });
    expect(resolveSourceUsage({ usage: { retentionDays: 7 } })).toMatchObject({ retentionDays: 7, train: false });
  });

  it('keeps a source on unless it is declared off', () => {
    expect(isSourceEnabled({})).toBe(true);
    expect(isSourceEnabled({ enabled: false })).toBe(false);
  });
});
