import { describe, expect, it, vi } from 'vitest';
import { askAttachers, createSwServe, isTopLevelNavigation, type ServeRouter } from '../src/swServe.js';
import { REATTACH } from '../src/protocol.js';
import { previewDocumentPolicy } from '../src/previewCsp.js';

const request = (mode: string, destination: string, method = 'GET') => ({ mode, destination, method, headers: new Headers() }) as unknown as Request;

describe('isTopLevelNavigation', () => {
  it('is true only for a navigation that loads a document in a tab', () => {
    expect(isTopLevelNavigation({ mode: 'navigate', destination: 'document' })).toBe(true);
    expect(isTopLevelNavigation({ mode: 'cors', destination: 'script' })).toBe(false);
    expect(isTopLevelNavigation({ mode: 'no-cors', destination: 'image' })).toBe(false);
  });

  it('regression: the studio\'s preview iframe (a navigation with destination "iframe") is not top-level and keeps the short wait', () => {
    expect(isTopLevelNavigation({ mode: 'navigate', destination: 'iframe' })).toBe(false);
    expect(isTopLevelNavigation({ mode: 'navigate', destination: 'frame' })).toBe(false);
  });
});

describe('askAttachers (what the worker\'s requestReattach returns)', () => {
  it('regression: posts REATTACH to every page that may attach and returns how many were asked', () => {
    const pages = [{ id: 'a', postMessage: vi.fn() }, { id: 'b', postMessage: vi.fn() }, { id: 'doc', postMessage: vi.fn() }];
    const asked = askAttachers(pages, (page) => page.id !== 'doc', 'p1');
    expect(asked).toBe(2);
    expect(pages[0]!.postMessage).toHaveBeenCalledWith({ type: REATTACH, id: 'p1' });
    expect(pages[2]!.postMessage).not.toHaveBeenCalled();
  });

  it('returns 0 when no page may attach (no Builderforce tab open)', () => {
    expect(askAttachers([{ postMessage: vi.fn() }], () => false, 'p1')).toBe(0);
    expect(askAttachers([], () => true, 'p1')).toBe(0);
  });
});

describe('the navigation flag reaches router.respond', () => {
  function serving() {
    const respond = vi.fn(async () => ({ status: 200, headers: {}, body: 'ok' }));
    const router: ServeRouter = {
      admit: async () => null,
      rememberClient: () => undefined,
      readBody: async () => ({ body: new ArrayBuffer(0) }),
      respond,
    };
    return { respond, ...createSwServe(router, { policy: previewDocumentPolicy([]) }) };
  }
  const DEV = { id: 'p1', path: '/', search: '' };
  const PORT = { id: 'p1', path: '/__port/3000/', search: '' };

  it('regression: serve passes true for a top-level navigation and false for an iframe navigation or a subresource', async () => {
    const { serve, respond } = serving();
    await serve({ request: request('navigate', 'document') }, DEV);
    await serve({ request: request('navigate', 'iframe') }, DEV);
    await serve({ request: request('cors', 'script') }, DEV);
    expect(respond.mock.calls.map((call) => (call as unknown[])[2])).toEqual([true, false, false]);
  });

  it('regression: toVirtualServer (a virtual server\'s port path) passes the flag too', async () => {
    const { serve, toVirtualServer, respond } = serving();
    await serve({ request: request('navigate', 'document') }, PORT);
    await serve({ request: request('navigate', 'iframe') }, PORT);
    await toVirtualServer(PORT, request('navigate', 'document'), undefined);
    expect(respond.mock.calls.map((call) => (call as unknown[])[2])).toEqual([true, false, true]);
  });
});
