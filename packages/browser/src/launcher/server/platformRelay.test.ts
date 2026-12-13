import { describe, expect, it } from 'vitest';
import { launcherHostRelay } from '../page/aiRelay.js';
import { LAUNCH_PATHS } from '../protocol.js';
import { parsePlatformRequest, PLATFORM_RELAY_ROUTES } from './platformRelay.js';

describe('PLATFORM_RELAY_ROUTES', () => {
  it('every entry obeys the path rules the parser enforces, so a new route added as data cannot widen the relay', () => {
    expect(PLATFORM_RELAY_ROUTES.length).toBeGreaterThan(0);
    for (const route of PLATFORM_RELAY_ROUTES) {
      expect(route.prefix.startsWith('/api/')).toBe(true);
      expect(route.prefix.startsWith('//')).toBe(false);
      expect(route.prefix).not.toMatch(/\.\.|\?|#|\s/);
      expect(route.methods.length).toBeGreaterThan(0);
      for (const method of route.methods) {
        expect(['GET', 'POST', 'DELETE']).toContain(method);
        // The parser admits the entry itself with each of its methods, and refuses a method it does not list.
        expect(parsePlatformRequest({ path: route.prefix, method })).toMatchObject({ path: route.prefix, method });
      }
      const unlisted = (['GET', 'POST', 'DELETE'] as const).find((method) => !route.methods.includes(method));
      if (unlisted) expect(parsePlatformRequest({ path: route.prefix, method: unlisted })).toBe('That method is not relayed.');
    }
  });
});

describe('parsePlatformRequest', () => {
  it('admits the workforce memory path with its query, and defaults the method to GET', () => {
    expect(parsePlatformRequest({ path: '/api/workforce/memory?scope=a&agent=b' })).toEqual({ path: '/api/workforce/memory?scope=a&agent=b', method: 'GET' });
    expect(parsePlatformRequest({ path: '/api/workforce/memory', method: 'post', body: '{}' })).toEqual({ path: '/api/workforce/memory', method: 'POST', body: '{}' });
  });

  it('regression: the launcher is never an open proxy — other paths, methods, traversal and non-text bodies are refused', () => {
    expect(PLATFORM_RELAY_ROUTES.map((route) => route.prefix)).toEqual(['/api/workforce/memory', '/api/workforce/canvas-tool']);
    expect(parsePlatformRequest({ path: '/api/billing/keys' })).toBe('That path is not relayed.');
    expect(parsePlatformRequest({ path: '/api/workforce/memory/../../billing' })).toBe('That path is not relayed.');
    expect(parsePlatformRequest({ path: '//evil.test/api/workforce/memory' })).toBe('That path is not relayed.');
    expect(parsePlatformRequest({ path: '/api/workforce/memory', method: 'PUT' })).toBe('That method is not relayed.');
    expect(parsePlatformRequest({ path: '/api/workforce/memory', method: 'POST', body: { a: 1 } })).toBe('body must be a JSON text.');
    expect(parsePlatformRequest(null)).toBe('The request is not a JSON object.');
  });
});

describe('the canvas-tool route (WC-G022)', () => {
  it('regression: a cloud workforce\'s canvas tool call is relayed by POST on the exact path; GET and the old per-board path are refused', () => {
    const body = JSON.stringify({ sessionId: 's', tool: 'canvas.objects.add' });
    expect(parsePlatformRequest({ path: '/api/workforce/canvas-tool', method: 'POST', body })).toEqual({ path: '/api/workforce/canvas-tool', method: 'POST', body });
    expect(parsePlatformRequest({ path: '/api/workforce/canvas-tool', method: 'GET' })).toBe('That method is not relayed.');
    expect(parsePlatformRequest({ path: '/api/creation-sessions/x/agent-canvas-tool', method: 'POST', body })).toBe('That path is not relayed.');
  });
});

describe('launcherHostRelay platformFetch', () => {
  it('is on the relay only when the launch says the host supplied it, and posts to /__bf/platform with the launch token', async () => {
    expect(launcherHostRelay('t', undefined, {}).platformFetch).toBeUndefined();
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ status: 200, body: { entries: [] } }), { status: 200 });
    }) as unknown as typeof fetch;
    const relay = launcherHostRelay('t', fetchImpl, { platformRelay: true });
    expect(await relay.platformFetch!({ path: '/api/workforce/memory?scope=a&agent=b' })).toEqual({ status: 200, body: { entries: [] } });
    expect(calls[0]!.url).toBe(LAUNCH_PATHS.platform);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ path: '/api/workforce/memory?scope=a&agent=b' });
  });
});
