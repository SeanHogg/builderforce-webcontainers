/**
 * The Neon-compatible SQL-over-HTTP gateway, driven by the real
 * `@neondatabase/serverless` client against PGlite: a parameterised select, a
 * `sql.transaction` batch that rolls back, an interactive `Pool` transaction over
 * the `/v2` WebSocket, a refused login, and a `vector` column. The gateway shares
 * the database's port, so every request goes through the port registry as the
 * Worker's service would.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { neon, neonConfig, Pool } from '@neondatabase/serverless';
import { connectWebSocket, createChannelPair, type SecurityContext } from '@seanhogg/builderforce-webcontainers-core';
import { ServiceGraphPolicy, type ApplicationSpec, type DatabaseCredential, type ServiceHandle } from '@seanhogg/builderforce-webcontainers-core/app';
import { createPgliteProvider } from '../src/app/pgliteProvider.js';
import { WireClient } from '../src/database/neonWireClient.js';
import { backendFrames, readyForQuery, typedMessage } from '../src/database/pgMessages.js';
import { appHost } from './databaseHelpers.js';

const PORT = 5471;
const spec: ApplicationSpec = {
  projectId: 'neon-http',
  services: [
    { id: 'db', type: 'database', runtime: 'pglite', port: PORT, readiness: { kind: 'query' }, database: { engine: 'postgres', provider: 'pglite', persistent: false, extensions: ['vector'] } },
    { id: 'api', type: 'application', runtime: 'workers', command: 'wrangler', args: ['dev'], port: 8787, dependsOn: ['db'] },
  ],
};
const db = spec.services[0]!;
const api = spec.services[1]!;
const caller: SecurityContext = { applicationId: 'a', serviceId: 'api' };
const encoder = new TextEncoder();

it('sends a whole parameterized batch in one exchange with only one Sync', async () => {
  const [channel, server] = createChannelPair();
  const requests: string[] = [];
  let loggedIn = false;
  server.onData((bytes) => {
    if (!loggedIn) {
      loggedIn = true;
      server.send(readyForQuery('I'));
      return;
    }
    if (bytes[0] === 88) return; // Terminate
    const messages = [...backendFrames(bytes)].map(({ type }) => String.fromCharCode(type));
    requests.push(messages.join(''));
    for (const type of messages) {
      if (type === 'E') server.send(typedMessage('C', 'SELECT 1'));
      if (type === 'S') server.send(readyForQuery('T'));
    }
  });
  const client = await WireClient.open(channel, { user: 'app', password: '', database: 'db' });
  try {
    const batch = Array.from({ length: 32 }, (_, i) => ({ query: 'SELECT $1', params: [i] }));
    expect(await client.executeBatch(batch)).toHaveLength(batch.length);
    expect(requests).toEqual(['PBDE'.repeat(batch.length) + 'S']);
  } finally {
    client.close();
  }
});

describe('Neon SQL-over-HTTP gateway', () => {
  const runtime = appHost();
  const provider = createPgliteProvider(runtime.databases);
  let handle: ServiceHandle;
  let login: DatabaseCredential;
  const url = (credential: DatabaseCredential = login) => `postgres://${credential.user}:${credential.password}@localhost:${PORT}/postgres`;

  /** The driver's `fetch`, routed through the port registry as the Worker's service. */
  const gatewayFetch = async (target: string, init: RequestInit): Promise<Response> => {
    const response = await runtime.processes.ports.request(PORT, { method: init.method ?? 'GET', url: new URL(target).pathname, headers: Object.fromEntries(new Headers(init.headers).entries()), body: encoder.encode(String(init.body ?? '')) }, caller);
    if (!response) throw new Error('The port policy refused the request.');
    return new Response(response.body, { status: response.status, headers: response.headers as Record<string, string> });
  };

  /** The driver's `WebSocket`, upgraded through the port registry. */
  class GatewaySocket {
    binaryType = 'arraybuffer';
    readyState = 0;
    private readonly handlers = new Map<string, Array<(event: unknown) => void>>();
    private readonly connection;
    constructor(target: string) {
      const parsed = new URL(target);
      this.connection = connectWebSocket((request) => runtime.processes.ports.upgrade(PORT, request, caller), { path: parsed.pathname + parsed.search });
      this.connection.onOpen(() => this.emit('open', {}));
      this.connection.onMessage((data) => this.emit('message', { data: typeof data === 'string' ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) }));
      this.connection.onClose((info) => this.emit('close', info));
    }
    addEventListener(type: string, handler: (event: unknown) => void) {
      this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
    }
    removeEventListener() {}
    send(data: Uint8Array | string) {
      this.connection.send(data);
    }
    close() {
      this.connection.close();
    }
    private emit(type: string, event: unknown) {
      this.readyState = this.connection.readyState;
      for (const handler of this.handlers.get(type) ?? []) handler(event);
    }
  }

  beforeAll(async () => {
    (runtime.processes.ports.policy as ServiceGraphPolicy).register('a', spec);
    login = provider.databaseCredentials!(db, api)!;
    neonConfig.fetchEndpoint = `http://localhost:${PORT}/sql`;
    neonConfig.fetchFunction = gatewayFetch;
    neonConfig.webSocketConstructor = GatewaySocket as never;
    neonConfig.wsProxy = () => `localhost:${PORT}/v2`;
    neonConfig.useSecureWebSocket = false;
    neonConfig.pipelineTLS = false;
    neonConfig.pipelineConnect = false;
    handle = await provider.start(db, { env: { BUILDERFORCE_PROJECT_ID: spec.projectId }, signal: new AbortController().signal, security: { applicationId: 'a', serviceId: 'db' } });
    void handle.output.cancel();
    await handle.ready();
  }, 60_000);
  afterAll(async () => {
    handle.kill();
    await handle.wait();
  });

  it('serves the URL the service environment hands out', () => {
    expect(provider.databaseHttpEndpoint!(db, api)).toEqual({ url: `http://localhost:${PORT}/sql` });
  });

  it('runs a parameterised select', async () => {
    const sql = neon(url());
    expect(await sql('SELECT $1::int + 1 AS answer, $2::text AS word, NULL AS nothing', [41, 'hi'])).toEqual([{ answer: 42, word: 'hi', nothing: null }]);
  });

  it('preserves result order and parameter bindings across a pipelined batch', async () => {
    const sql = neon(url());
    const values = Array.from({ length: 32 }, (_, i) => i);
    expect(await sql.transaction(values.map((i) => sql('SELECT $1::int AS n', [i]))))
      .toEqual(values.map((n) => [{ n }]));
  });

  it('rolls a whole sql.transaction batch back when one statement fails', async () => {
    const sql = neon(url());
    await sql('CREATE TABLE batch_check (id int PRIMARY KEY)');
    await expect(sql.transaction([sql('INSERT INTO batch_check VALUES (1)'), sql('INSERT INTO batch_check VALUES (1)')])).rejects.toThrow(/duplicate key/);
    expect(await sql('SELECT count(*)::int AS n FROM batch_check')).toEqual([{ n: 0 }]);
    await sql.transaction([sql('INSERT INTO batch_check VALUES (1)'), sql('INSERT INTO batch_check VALUES (2)')]);
    expect(await sql('SELECT count(*)::int AS n FROM batch_check')).toEqual([{ n: 2 }]);
  });

  it('runs an interactive Pool transaction over the /v2 WebSocket', async () => {
    const pool = new Pool({ connectionString: url() });
    await pool.query('CREATE TABLE pool_check (id int)');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO pool_check VALUES (1)');
      await client.query('ROLLBACK');
      expect((await client.query('SELECT count(*)::int AS n FROM pool_check')).rows).toEqual([{ n: 0 }]);
      await client.query('BEGIN');
      await client.query('INSERT INTO pool_check VALUES (7)');
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    expect((await pool.query('SELECT id FROM pool_check')).rows).toEqual([{ id: 7 }]);
    await pool.end();
  });

  it('refuses a bad password with 401, and never discloses which part was wrong', async () => {
    const sql = neon(url({ ...login, password: 'wrong' }));
    await expect(sql('SELECT 1')).rejects.toThrow('Invalid connection string or credentials.');
    const response = await gatewayFetch(`http://localhost:${PORT}/sql`, { method: 'POST', headers: { 'Neon-Connection-String': 'not a url' }, body: JSON.stringify({ query: 'SELECT 1' }) });
    expect(response.status).toBe(401);
  });

  it('refuses a body over the limit with 413 and an unknown isolation level with 400', async () => {
    const oversized = await gatewayFetch(`http://localhost:${PORT}/sql`, { method: 'POST', headers: { 'Neon-Connection-String': url() }, body: JSON.stringify({ query: 'x'.repeat(17 * 1024 * 1024) }) });
    expect(oversized.status).toBe(413);
    const level = await gatewayFetch(`http://localhost:${PORT}/sql`, { method: 'POST', headers: { 'Neon-Connection-String': url(), 'Neon-Batch-Isolation-Level': 'Serializable; DROP TABLE x' }, body: JSON.stringify({ queries: [{ query: 'SELECT 1' }] }) });
    expect(level.status).toBe(400);
  });

  it('answers a database error as Neon\'s JSON error, without a stack', async () => {
    const response = await gatewayFetch(`http://localhost:${PORT}/sql`, { method: 'POST', headers: { 'Neon-Connection-String': url() }, body: JSON.stringify({ query: 'SELECT * FROM missing_table' }) });
    expect(response.status).toBe(400);
    const body = (await response.json()) as Record<string, string>;
    expect(body).toMatchObject({ code: '42P01', severity: 'ERROR', message: expect.stringContaining('missing_table') });
    expect(JSON.stringify(body)).not.toMatch(/\bat \w+.*:\d+/);
  });

  it('round-trips a vector column (the extension the manifest asks for)', async () => {
    const sql = neon(url());
    await sql('CREATE EXTENSION IF NOT EXISTS vector');
    await sql('CREATE TABLE vector_check (embedding vector(3))');
    await sql('INSERT INTO vector_check VALUES ($1)', ['[1,2,3]']);
    expect(await sql('SELECT embedding FROM vector_check')).toEqual([{ embedding: '[1,2,3]' }]);
  });
});
