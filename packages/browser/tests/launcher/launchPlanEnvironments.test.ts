/**
 * A launch shows the findings of the environment it runs (`environmentIssues.ts`, `launchPlan.ts`): another
 * environment's non-blocking findings are one info line, never a warning about the launched one.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS, formatLabel } from '../../src/launcher/labels.js';
import type { LaunchInfo } from '../../src/launcher/protocol.js';
import { environmentOfIssue, promotionNotice, splitOtherEnvironmentIssues } from '../../src/launcher/page/environmentIssues.js';
import { buildDiagnosticsReport } from '../../src/launcher/page/diagnosticsReport.js';
import { plannedServiceCount, planLaunch } from '../../src/launcher/page/launchPlan.js';
import { sideSectionsOf } from '../../src/launcher/page/view/sideColumnPolicy.js';

const labels = DEFAULT_LAUNCHER_LABELS;

function info(manifest: unknown, overrides: Partial<LaunchInfo> = {}): LaunchInfo {
  return {
    projectId: 'p0123456789abcdef01234567',
    runtimeVersion: '2026.11.47',
    environment: null,
    manifestText: JSON.stringify(manifest),
    projectDir: '/work/shop',
    manifestPath: '/work/shop/.builderforce/builderforce.json',
    manifestRel: '.builderforce/builderforce.json',
    manifestSource: 'file',
    relayUrl: 'https://127.0.0.1:4000/__bfwc/relay.html',
    previewOriginTemplate: 'https://{key}.localhost:4000',
    hostWorkerUrl: 'https://localhost:4000/__bfwc/process-worker.js',
    dotnet: { bundleUrl: null, reason: 'not installed' },
    aiRelay: false,
    ...overrides,
  };
}

const agentsOnCloudflareProd = {
  version: 1,
  services: { web: { runtime: 'node', command: 'npm run dev', port: 5173, role: 'frontend' } },
  environments: { local: { target: 'browser', tier: 'non-production' }, prod: { target: 'cloudflare', tier: 'production' } },
  capabilities: { agents: { maxAgents: 1, tools: ['env.fs.read'], budget: { tokens: 1000 } } },
  agents: { coordinator: { role: 'coordinator', triggers: [{ manual: true }] } },
};

describe('environmentIssues', () => {
  const issue = (path: string, severity: 'error' | 'warning' | 'info' = 'warning') => ({ code: 'capability-unsupported-target' as const, path, severity });

  const names = ['local', 'prod', 'prod.eu', 'stage'];

  it('names the environment an issue path is under', () => {
    expect(environmentOfIssue({ path: 'environments.prod' }, names)).toBe('prod');
    expect(environmentOfIssue({ path: 'environments.prod.services.web' }, names)).toBe('prod');
    expect(environmentOfIssue({ path: 'services.web' }, names)).toBeUndefined();
    expect(environmentOfIssue({ path: '' }, names)).toBeUndefined();
  });

  it('regression: a dotted environment name is read whole, never as its first segment', () => {
    expect(environmentOfIssue({ path: 'environments.prod.eu' }, names)).toBe('prod.eu');
    expect(environmentOfIssue({ path: 'environments.prod.eu.services.web' }, names)).toBe('prod.eu');
    expect(environmentOfIssue({ path: 'environments.prod.services.web' }, names)).toBe('prod');
    expect(environmentOfIssue({ path: 'environments.production' }, names)).toBeUndefined();
  });

  it('moves only non-blocking issues of other environments out; errors and the launched environment stay', () => {
    const own = issue('environments.local');
    const other = issue('environments.prod');
    const otherError = issue('environments.prod', 'error');
    const global = issue('services.web');
    const split = splitOtherEnvironmentIssues([own, other, otherError, global], 'local', names);
    expect(split.own).toEqual([own, otherError, global]);
    expect(split.others).toEqual([other]);
    expect(splitOtherEnvironmentIssues([issue('environments.prod.eu')], 'prod', names).others).toHaveLength(1);
  });

  it('one info line names each environment once and carries each collapsed issue in full, or none when nothing moved out', () => {
    expect(promotionNotice([], labels, names)).toBeUndefined();
    const notice = promotionNotice([issue('environments.prod'), issue('environments.prod'), issue('environments.stage')], labels, names);
    expect(notice).toMatchObject({ severity: 'info', kind: 'issue', text: formatLabel(labels.promotionNeeds, { environments: 'prod, stage', count: '3' }) });
    expect(notice?.details).toHaveLength(3);
  });
});

describe('side column from a real plan', () => {
  // Whether such a manifest plans to `ready` (an empty spec) or `blocked` is not asserted: either way the plan runs no services.
  const servicesShownFor = (manifest: unknown) => {
    const count = plannedServiceCount(planLaunch(info(manifest), labels));
    return { count, services: sideSectionsOf({ serviceCount: count, activeTabId: 'app', issueCount: 0 }).services };
  };

  it('regression: a manifest whose only resource is object-storage plans no services, so shows no Services section', () => {
    expect(servicesShownFor({ version: 1, resources: { files: { type: 'object-storage' } } })).toEqual({ count: 0, services: false });
  });

  it('regression: a manifest whose only service is disabled in the launched environment plans no services, so shows no Services section', () => {
    const manifest = {
      version: 1,
      services: { web: { runtime: 'node', command: 'npm run dev', port: 5173 } },
      environments: { local: { target: 'browser', tier: 'non-production', overrides: { services: { web: { enabled: false } } } } },
    };
    expect(servicesShownFor(manifest)).toEqual({ count: 0, services: false });
  });

  it('a plan with a running service shows the Services section', () => {
    expect(servicesShownFor({ version: 1, services: { web: { runtime: 'node', command: 'npm run dev', port: 5173 } } })).toEqual({ count: 1, services: true });
  });
});

describe('diagnostics report', () => {
  it('regression: lists the promotion line with the full text of every issue it collapsed', () => {
    const plan = planLaunch(info(agentsOnCloudflareProd), labels);
    const report = buildDiagnosticsReport({
      now: new Date(0),
      pageUrl: 'https://x/',
      userAgent: 'test',
      header: plan.header,
      status: { text: 'Running', tone: 'ok' },
      services: [],
      problems: plan.messages,
      logs: { lines: [], dropped: 0 },
    });
    expect(report).toContain('Promoting to prod');
    expect(report).toContain('cannot host capability "agents"');
    expect(report).toContain('Target "cloudflare" cannot host "ai"');
  });
});

describe('planLaunch environments', () => {
  it('regression: a local launch of a manifest with prod=cloudflare and agents shows no prod "ai" error', () => {
    const plan = planLaunch(info(agentsOnCloudflareProd), labels);
    expect(plan.kind).toBe('ready');
    expect(plan.messages.some((message) => message.subject?.startsWith('environments.prod'))).toBe(false);
    expect(plan.messages.some((message) => message.severity === 'error')).toBe(false);
    expect(plan.messages.some((message) => /cannot host capability/.test(message.text))).toBe(false);
    expect(plan.messages).toContainEqual(expect.objectContaining({ severity: 'info', kind: 'issue', text: expect.stringContaining('prod') }));
  });

  it('guard: launching prod itself still reports its own unsupported capability', () => {
    const plan = planLaunch(info(agentsOnCloudflareProd, { environment: 'prod' }), labels);
    expect(plan.messages).toContainEqual(expect.objectContaining({ subject: 'environments.prod', text: expect.stringContaining('cannot host capability "agents"') }));
  });
});
