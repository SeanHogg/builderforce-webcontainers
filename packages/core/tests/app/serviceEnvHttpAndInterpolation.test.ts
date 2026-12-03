/** The SQL-over-HTTP URL (`DATABASE_HTTP_URL`) and `${NAME}` interpolation in a service's own env. */
import { describe, expect, it } from 'vitest';
import { hasMalformedReference, interpolateEnv, serviceEnv, type ServiceEnvOptions } from '../../src/app/serviceEnv.js';
import type { ApplicationSpec } from '../../src/app/spec.js';

const spec: ApplicationSpec = {
  projectId: 'p',
  services: [
    { id: 'db', type: 'database', runtime: 'pglite', port: 5432, database: { engine: 'postgres', provider: 'pglite', persistent: false } },
    { id: 'api', type: 'application', runtime: 'workers', dependsOn: ['db'], env: { NEON_DATABASE_URL: '${DATABASE_URL}', NEON_FETCH_ENDPOINT: '${DATABASE_HTTP_URL}', MIXED: 'a-${DATABASE_URL}-b' } },
    { id: 'web', type: 'application', runtime: 'node', role: 'frontend', dependsOn: ['db'], env: { LEAK: '${DATABASE_URL}' } },
  ],
};

const options: ServiceEnvOptions = {
  databaseCredentials: (_database, client) => ({ user: `${client.id}_u`, password: 'pw' }),
  databaseHttpEndpoint: () => ({ url: 'http://localhost:5432/sql' }),
};

describe('DATABASE_HTTP_URL', () => {
  it('is set for a backend, under the database-specific name and the conventional one', () => {
    const env = serviceEnv(spec, 'api', options);
    expect(env.DB_DATABASE_HTTP_URL).toBe('http://localhost:5432/sql');
    expect(env.DATABASE_HTTP_URL).toBe('http://localhost:5432/sql');
  });

  it('is absent when the provider serves none', () => {
    expect(serviceEnv({ ...spec, services: spec.services.map((service) => (service.id === 'api' ? { ...service, env: {} } : service)) }, 'api', { databaseCredentials: options.databaseCredentials }).DATABASE_HTTP_URL).toBeUndefined();
  });

  it('is stripped from the app-wide env of a frontend, like the database URL', () => {
    const withAppEnv: ApplicationSpec = { ...spec, env: { DATABASE_HTTP_URL: 'http://localhost:5432/sql', DB_DATABASE_HTTP_URL: 'x', OTHER: 'kept' } };
    const env = serviceEnv({ ...withAppEnv, services: withAppEnv.services.map((service) => (service.id === 'web' ? { ...service, env: {} } : service)) }, 'web', options);
    expect(env.DATABASE_HTTP_URL).toBeUndefined();
    expect(env.DB_DATABASE_HTTP_URL).toBeUndefined();
    expect(env.OTHER).toBe('kept');
  });
});

describe('env interpolation', () => {
  it('replaces ${NAME} from the credentials the service itself receives', () => {
    const env = serviceEnv(spec, 'api', options);
    expect(env.NEON_DATABASE_URL).toBe('postgres://api_u:pw@localhost:5432/postgres');
    expect(env.NEON_FETCH_ENDPOINT).toBe('http://localhost:5432/sql');
    expect(env.MIXED).toBe('a-postgres://api_u:pw@localhost:5432/postgres-b');
  });

  it('fails loudly for a frontend that references a credential it does not hold', () => {
    expect(() => serviceEnv(spec, 'web', options)).toThrow('Service "web": env LEAK references unset ${DATABASE_URL}');
  });

  it('resolves only against the computed layers, never against the service\'s own env', () => {
    expect(() => interpolateEnv({ A: 'x', B: '${A}' }, {}, 'svc')).toThrow('env B references unset ${A}');
  });

  it('flags a "${" that is not a ${UPPER_SNAKE} reference', () => {
    expect(hasMalformedReference('${lower}')).toBe(true);
    expect(hasMalformedReference('${A-B}')).toBe(true);
    expect(hasMalformedReference('${ok_1}')).toBe(true);
    expect(hasMalformedReference('${OK_1} and ${ALSO}')).toBe(false);
    expect(hasMalformedReference('no references')).toBe(false);
  });
});
