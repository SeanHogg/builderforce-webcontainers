import { describe, expect, it } from 'vitest';
import { toApplicationSpec, validateManifest, type AppManifest } from '../../src/manifest/index.js';

const manifest = (container: unknown, service: Record<string, unknown> = {}) =>
  ({ version: 1, name: 'demo', services: { cache: { runtime: 'container', port: 6379, container, ...service } } }) as unknown as AppManifest;
const issues = (container: unknown, service?: Record<string, unknown>) => validateManifest(manifest(container, service)).map(({ code, path }) => `${code} ${path}`);

describe('a container service in the manifest', () => {
  it('needs no command', () => {
    expect(issues({ image: 'redis:alpine', volumes: { data: '/data' }, limits: { memoryMb: 128, cpus: 0.5 } })).toEqual([]);
    expect(issues({ build: { context: 'api', target: 'app', args: { A: '1' } } })).toEqual([]);
  });

  it.each([
    ['neither image nor build', {}, 'invalid-value services.cache.container'],
    ['both image and build', { image: 'a', build: {} }, 'invalid-value services.cache.container'],
    ['an image name that is not one', { image: 'Not An Image' }, 'invalid-value services.cache.container.image'],
    ['a build context outside the project', { build: { context: '../other' } }, 'invalid-value services.cache.container.build.context'],
    ['a volume path that climbs', { image: 'a', volumes: { data: '/data/../etc' } }, 'invalid-value services.cache.container.volumes.data'],
    ['a volume name that could be a command', { image: 'a', volumes: { 'a b;': '/data' } }, 'invalid-value services.cache.container.volumes.a b;'],
    ['too much memory', { image: 'a', limits: { memoryMb: 9000 } }, 'invalid-value services.cache.container.limits.memoryMb'],
    ['more than one CPU', { image: 'a', limits: { cpus: 2 } }, 'invalid-value services.cache.container.limits.cpus'],
  ])('refuses %s', (_what, container, issue) => {
    expect(issues(container)).toContain(issue);
  });

  it('refuses the block on another runtime, and the runtime without the block', () => {
    expect(issues({ image: 'a' }, { runtime: 'node', command: 'node a.js' })).toContain('invalid-value services.cache.container');
    expect(issues(undefined)).toContain('missing-field services.cache');
  });

  it('reaches the application spec', () => {
    const container = { image: 'redis:alpine', containerPort: 6379, volumes: { data: '/data' } };
    const result = toApplicationSpec(manifest(container), 'local', { projectId: 'p' });
    expect(result.spec!.services).toEqual([expect.objectContaining({ id: 'cache', runtime: 'container', port: 6379, container })]);
  });
});
