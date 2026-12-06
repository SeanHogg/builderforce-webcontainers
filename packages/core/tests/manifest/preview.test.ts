/** A service's `"preview": true`: the website the launcher's preview shows first. */
import { describe, expect, it } from 'vitest';
import { APP_MANIFEST_SCHEMA_V1, toApplicationSpec, validateManifest, type AppManifest } from '../../src/manifest/index.js';

const manifest = (web: Record<string, unknown>, docs: Record<string, unknown> = {}): AppManifest =>
  ({
    version: 1,
    services: {
      web: { runtime: 'node', root: '/web', command: 'npm run dev', port: 3000, role: 'frontend', ...web },
      docs: { runtime: 'node', root: '/docs', command: 'npm run dev', port: 4000, role: 'frontend', ...docs },
      task: { runtime: 'node', command: 'node job.js', restart: 'always' },
    },
  }) as unknown as AppManifest;

describe('manifest service preview', () => {
  it('is carried to the service spec only when true', () => {
    const { spec, issues } = toApplicationSpec(manifest({ preview: true }, { preview: false }), 'local', { projectId: 'p' });
    expect(issues).toEqual([]);
    expect(spec!.services.find((service) => service.id === 'web')!.preview).toBe(true);
    expect(spec!.services.find((service) => service.id === 'docs')!.preview).toBeUndefined();
  });

  it('is in the published schema as a boolean', () => {
    const service = (APP_MANIFEST_SCHEMA_V1 as { $defs: { service: { properties: Record<string, unknown> } } }).$defs.service;
    expect(service.properties.preview).toEqual({ type: 'boolean' });
  });

  it('rejects a value that is not a boolean', () => {
    expect(validateManifest(manifest({ preview: 'yes' })).map((issue) => issue.path)).toContain('services.web.preview');
  });

  it('regression: two previews, or one on a service with no port, is a spec issue at the manifest', () => {
    const two = toApplicationSpec(manifest({ preview: true }, { preview: true }), 'local', { projectId: 'p' });
    expect(two.issues.map((issue) => issue.spec?.code)).toContain('preview-multiple');
    const noPort = toApplicationSpec(manifest({}, {}), 'local', { projectId: 'p' });
    expect(noPort.issues).toEqual([]);
    const task = JSON.parse(JSON.stringify(manifest({}))) as { services: Record<string, Record<string, unknown>> };
    task.services.task!.preview = true;
    expect(toApplicationSpec(task as unknown as AppManifest, 'local', { projectId: 'p' }).issues.map((issue) => issue.spec?.code)).toContain('preview-not-servable');
  });
});
