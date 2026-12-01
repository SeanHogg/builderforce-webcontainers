import 'fake-indexeddb/auto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { Duplex } from 'node:stream';
import { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import { startValkey, valkeyModule, type ByteSocket } from '../src/database/valkey/engine.js';
import { openPersistentState } from '../src/database/valkey/storage.js';

describe('Redis-compatible browser resource', () => {
  it('serves an unmodified Redis client and recovers a committed list entry in a fresh Valkey instance', async () => {
    const sqlite = await createRequire(import.meta.url)('sql.js/dist/sql-asm.js')();
    const wasm = await readFile(new URL('../src/database/valkey/vendor/valkey.wasm', import.meta.url));
    const module = await valkeyModule(Uint8Array.from(wasm).buffer);
    const settings = { persistent: true, name: 'redis-sdk', maxMemoryMb: 64, password: crypto.randomUUID() };
    const open = async () => {
      const errors: unknown[] = [];
      const engine = await startValkey(settings, module, sqlite, error => errors.push(error));
      const server = createServer(socket => { void engine.serve(Duplex.toWeb(socket) as unknown as ByteSocket).catch(error => errors.push(error)); });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP port.');
      const client = new Redis({ host: '127.0.0.1', port: address.port, password: settings.password, username: 'default',
        retryStrategy: () => null, maxRetriesPerRequest: 0 });
      return { client, port: address.port, async stop() {
        client.disconnect();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await engine.close();
        expect(errors).toEqual([]);
      } };
    };
    const bytes = Buffer.from([0, 255, 128, 42]);
    const first = await open();
    try {
      expect(await first.client.ping()).toBe('PONG');
      expect(await first.client.multi().set('key', 'value').rpush('tasks', bytes).exec()).toEqual([[null, 'OK'], [null, 1]]);
      const durable = await openPersistentState(settings.name);
      try { expect(Buffer.from(await durable.read() ?? []).includes(bytes)).toBe(true); }
      finally { durable.close(); }
      if (process.env.BFWC_REDIS_PYTHON) {
        await promisify(execFile)(process.env.BFWC_REDIS_PYTHON, [
          fileURLToPath(new URL('../../../validation/fixtures/redis/rq_worker.py', import.meta.url)), String(first.port),
        ], { env: { ...process.env, BFWC_REDIS_PASSWORD: settings.password }, timeout: 30_000 });
      }
    } finally { await first.stop(); }
    const next = await open();
    try {
      expect(await next.client.get('key')).toBe('value');
      expect(await next.client.blpopBuffer('tasks', 1)).toEqual([Buffer.from('tasks'), bytes]);
      await expect(next.client.config('GET', '*')).rejects.toThrow();
    } finally { await next.stop(); }
  }, 60_000);
});
