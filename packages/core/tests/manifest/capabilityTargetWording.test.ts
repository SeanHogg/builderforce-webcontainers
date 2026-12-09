import { describe, expect, it } from 'vitest';
import { describeManifestIssue, validateManifest, type AppManifest } from '../../src/manifest/index.js';
import { resourceCapability } from '../../src/manifest/capabilities.js';
import { agentsManifest } from './agentFixtures.js';

describe('capability-unsupported-target wording', () => {
  it('regression: says the target cannot host "ai" and why, never "It needs "ai": app-token"', () => {
    const manifest: AppManifest = { ...agentsManifest(), environments: { local: { target: 'browser', tier: 'non-production' }, prod: { target: 'cloudflare', tier: 'production' } } };
    const issue = validateManifest(manifest).find((found) => found.code === 'capability-unsupported-target');
    expect(issue).toMatchObject({ path: 'environments.prod', value: 'agents', severity: 'warning' });
    const text = describeManifestIssue(issue!);
    expect(text).toContain('Target "cloudflare" cannot host "ai"');
    expect(text).not.toContain('app-token');
    expect(text).not.toContain('It needs');
  });

  it('the browser hosts ai; every durable target gives a readable reason', () => {
    expect(resourceCapability('ai', 'browser').supported).toBe(true);
    for (const target of ['cloudflare', 'aws', 'azure', 'gcp']) {
      const capability = resourceCapability('ai', target);
      expect(capability.supported).toBe(false);
      expect(capability.reason).toMatch(/app-scoped token/);
    }
  });
});
