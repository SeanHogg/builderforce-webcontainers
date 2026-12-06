/** A service's `reads`: project paths outside its root it reads (a monorepo's shared scripts or config). */
import { describe, expect, it } from 'vitest';
import { APP_MANIFEST_SCHEMA_V1, toApplicationSpec, validateManifest, type AppManifest } from '../../src/manifest/index.js';

const manifest = (reads: unknown, webRoot = '/frontend'): AppManifest => ({
  version: 1,
  services: {
    web: { runtime: 'node', root: webRoot, command: 'npm run dev', port: 3000, reads },
    api: { runtime: 'node', root: '/api', command: 'npm start', port: 8000 },
    job: { runtime: 'node', command: 'node job.js', restart: 'always' },
  },
} as unknown as AppManifest);

const issues = (reads: unknown) => validateManifest(manifest(reads)).map((issue) => ({ code: issue.code, path: issue.path, value: issue.value, detail: issue.detail }));

describe('manifest service reads', () => {
  it('accepts project paths beside the service root, and carries them to the service spec', () => {
    expect(issues(['/scripts/lib', 'shared/config.json'])).toEqual([]);
    const { spec, issues: mapped } = toApplicationSpec(manifest(['/scripts/lib']), 'local', { projectId: 'p' });
    expect(mapped).toEqual([]);
    expect(spec!.services.find((service) => service.id === 'web')!.reads).toEqual(['/scripts/lib']);
    expect(spec!.services.find((service) => service.id === 'api')!.reads).toBeUndefined();
  });

  it('is in the published schema as a list of strings', () => {
    const service = (APP_MANIFEST_SCHEMA_V1 as { $defs: { service: { properties: Record<string, unknown> } } }).$defs.service;
    expect(service.properties.reads).toEqual({ type: 'array', items: { type: 'string' } });
  });

  it('rejects a `..` segment', () => {
    expect(issues(['../outside', '/scripts/../api'])).toEqual([
      { code: 'invalid-value', path: 'services.web.reads.0', value: '../outside', detail: 'It has a ".." segment.' },
      { code: 'invalid-value', path: 'services.web.reads.1', value: '/scripts/../api', detail: 'It has a ".." segment.' },
    ]);
  });

  it('rejects a path inside .bfwc', () => {
    expect(issues(['/.bfwc/workers/api', '.bfwc'])).toEqual([
      expect.objectContaining({ code: 'invalid-value', path: 'services.web.reads.0', detail: 'It is inside .bfwc, which belongs to the runtime.' }),
      expect.objectContaining({ code: 'invalid-value', path: 'services.web.reads.1' }),
    ]);
  });

  it('rejects a path inside another service\'s root, and that root itself', () => {
    expect(issues(['/api/src', '/api', 'api\\secrets'])).toEqual([0, 1, 2].map((index) =>
      expect.objectContaining({ code: 'invalid-value', path: `services.web.reads.${index}`, detail: 'It is inside the root of service "api"; one service never reads another\'s directory.' })));
  });

  it('a service without a root keeps nobody out, and a name that only starts like a root is another directory', () => {
    expect(issues(['/api-docs', '/scripts'])).toEqual([]);
  });

  it('rejects the project root, an empty path and a list that is not strings', () => {
    expect(issues(['/', ''])).toEqual([
      expect.objectContaining({ code: 'invalid-value', path: 'services.web.reads.0' }),
      expect.objectContaining({ code: 'invalid-value', path: 'services.web.reads.1' }),
    ]);
    expect(issues('/scripts').length).toBeGreaterThan(0);
    expect(issues([1]).length).toBeGreaterThan(0);
  });
});
