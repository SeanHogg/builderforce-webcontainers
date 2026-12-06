/**
 * `ServiceSpec.preview`: the website the launcher's preview shows first. At most one service sets it, and it must be
 * able to serve a page (not a database, and it has a port).
 */
import { describe, expect, it } from 'vitest';
import { describeIssue, validateSpec, type ApplicationSpec, type ServiceSpec } from '../../src/app/index.js';

const app = (...services: ServiceSpec[]): ApplicationSpec => ({ projectId: 'p1', services });
const svc = (id: string, extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ id, type: 'application', runtime: 'node', command: 'node', args: [`${id}.js`], ...extra });
const db: ServiceSpec = { id: 'db', type: 'database', runtime: 'pglite', port: 5432, database: { engine: 'postgres', provider: 'pglite', persistent: false } };

describe('validateSpec: preview', () => {
  it('accepts one service with preview on a port, and none at all', () => {
    expect(validateSpec(app(svc('api', { port: 8000 }), svc('web', { port: 3000, preview: true })))).toEqual([]);
    expect(validateSpec(app(svc('api', { port: 8000 }), svc('web', { port: 3000 })))).toEqual([]);
    expect(validateSpec(app(svc('web', { port: 3000, preview: false }), svc('docs', { port: 4000, preview: false })))).toEqual([]);
  });

  it('refuses more than one service with preview, naming each', () => {
    const issues = validateSpec(app(svc('web', { port: 3000, preview: true }), svc('docs', { port: 4000, preview: true }), svc('api', { port: 8000 })));
    expect(issues).toEqual([{ code: 'preview-multiple', serviceIds: ['web', 'docs'] }]);
    expect(describeIssue(issues[0]!)).toBe('Only one service may set "preview": true; web, docs all do.');
  });

  it('refuses preview on a database', () => {
    const issues = validateSpec(app({ ...db, preview: true }, svc('web', { port: 3000 })));
    expect(issues).toEqual([{ code: 'preview-not-servable', serviceId: 'db' }]);
  });

  it('refuses preview on a service with no port, with a message that says why', () => {
    const issues = validateSpec(app(svc('task', { preview: true, readiness: { kind: 'exit-zero' } })));
    expect(issues).toEqual([{ code: 'preview-not-servable', serviceId: 'task' }]);
    expect(describeIssue(issues[0]!)).toContain('cannot serve a page');
  });

  it('regression: a second preview on an unservable service reports both problems', () => {
    const issues = validateSpec(app(svc('web', { port: 3000, preview: true }), svc('task', { preview: true, readiness: { kind: 'exit-zero' } })));
    expect(issues).toEqual(expect.arrayContaining([{ code: 'preview-not-servable', serviceId: 'task' }, { code: 'preview-multiple', serviceIds: ['web', 'task'] }]));
  });
});
