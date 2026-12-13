import { createServer } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { parseLaunchPlatformRequest, servePlatformRelay } from './platformRelay.js';

const checkpoint = '/api/workforce/checkpoint';
const inbox = '/api/workforce/inbox';
const cursor = inbox + '/cursor';
const applicationId = '42';
const body = JSON.stringify({ applicationId });

describe('launcher workforce state relay', () => {
  it('regression: only the opted-in application and exact state operations are relayed', () => {
    for (const request of [
      { path: checkpoint + '?applicationId=42', method: 'GET' },
      { path: checkpoint + '?applicationId=42', method: 'PUT', body: '{}' },
      { path: inbox + '?applicationId=42', method: 'GET' },
      { path: inbox, method: 'POST', body },
      { path: cursor, method: 'PUT', body },
    ]) {
      expect(parseLaunchPlatformRequest(request, applicationId)).toEqual(request);
      expect(typeof parseLaunchPlatformRequest(request, 'another')).toBe('string');
      expect(typeof parseLaunchPlatformRequest(request)).toBe('string');
    }
    for (const request of [
      { path: checkpoint + '?applicationId=42&applicationId=43' },
      { path: inbox + '?applicationId=42', method: 'POST', body: '{"applicationId":"other"}' },
      { path: inbox, method: 'POST', body: 'invalid' },
      { path: cursor + '?applicationId=42', method: 'GET' },
      { path: '/api/workforce/memory', method: 'PUT', body },
    ]) expect(typeof parseLaunchPlatformRequest(request, applicationId)).toBe('string');
  });

  it('regression: a large scoped checkpoint crosses the HTTP relay while the memory envelope stays bounded', async () => {
    const platformFetch = vi.fn(async () => ({ status: 200, body: { generation: 1 } }));
    const server = createServer((req, res) => void servePlatformRelay(req, res, platformFetch, applicationId));
    server.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing test port');
      const send = (path: string, method: string) => fetch(`http://127.0.0.1:${address.port}`, {
        method: 'POST', body: JSON.stringify({ path, method, body: JSON.stringify({ data: 'a'.repeat(100_000) }) }),
      });
      expect((await send(checkpoint + '?applicationId=42', 'PUT')).status).toBe(200);
      expect((await send('/api/workforce/memory', 'POST')).status).toBe(413);
      expect(platformFetch).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
