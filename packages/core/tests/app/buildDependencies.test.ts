/** What a service's build waits for: the one-offs among its dependencies that write files, not data. */
import { describe, expect, it } from 'vitest';
import { serviceGraph, type ApplicationSpec, type ServiceSpec } from '../../src/app/index.js';

const svc = (id: string, extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ id, type: 'application', runtime: 'node', command: 'node', ...extra });
const db: ServiceSpec = { id: 'db', type: 'database', runtime: 'pglite', port: 5432, database: { engine: 'postgres', provider: 'pglite', persistent: false } };

/** The shape of a full-stack manifest: installs, a migration, a sibling Worker, the api, the web front end. */
const spec: ApplicationSpec = {
  projectId: 'p1',
  services: [
    db,
    svc('install-web', { readiness: { kind: 'exit-zero' } }),
    svc('install-api', { readiness: { kind: 'exit-zero' } }),
    svc('install-documents', { readiness: { kind: 'exit-zero' } }),
    svc('documents', { port: 8788, dependsOn: ['install-documents'] }),
    svc('migrate', { readiness: { kind: 'exit-zero' }, dependsOn: ['install-api', 'db'] }),
    svc('api', { port: 8787, dependsOn: ['migrate', 'documents', 'db'] }),
    svc('web', { port: 3000, dependsOn: ['install-web', 'api'] }),
  ],
};

describe('serviceGraph buildDependenciesOf', () => {
  it('regression: the api builds after the installs, not after the migration or the sibling Worker', () => {
    expect(serviceGraph(spec).buildDependenciesOf('api')).toEqual(['install-api', 'install-documents']);
  });

  it('reaches through every dependency, in spec order', () => {
    expect(serviceGraph(spec).buildDependenciesOf('web')).toEqual(['install-web', 'install-api', 'install-documents']);
  });

  it('a one-off that depends on a database writes data, not files: it is not waited for', () => {
    expect(serviceGraph(spec).buildDependenciesOf('api')).not.toContain('migrate');
  });

  it('a service with no dependencies, or only long-running ones, waits for none', () => {
    expect(serviceGraph(spec).buildDependenciesOf('install-api')).toEqual([]);
    expect(serviceGraph({ projectId: 'p1', services: [svc('a', { port: 1 }), svc('b', { port: 2, dependsOn: ['a'] })] }).buildDependenciesOf('b')).toEqual([]);
  });
});
