import { describe, expect, it, vi } from 'vitest';
import { askAttachers, createSwServe, isTopLevelNavigation, requestKindOf, type ServeRouter } from '../src/swServe.js';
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

describe('embedding headers on served responses', () => {
  it('regression: a virtual server (port) response and a refusal both carry COEP and CORP, so the isolated builder page can frame them', async () => {
    const router: ServeRouter = {
      admit: async () => null,
      rememberClient: () => undefined,
      readBody: async () => ({ body: new ArrayBuffer(0) }),
      respond: async () => ({ status: 404, headers: { 'content-type': 'text/html' }, body: 'Cannot GET /' }),
    };
    const { serve } = createSwServe(router, { policy: previewDocumentPolicy([]) });
    const response = await serve({ request: request('navigate', 'iframe') }, { id: 'p1', path: '/__port/8000/', search: '' });
    expect(response.status).toBe(404);
    expect(response.headers.get('cross-origin-embedder-policy')).toBe('credentialless');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    const refusing: ServeRouter = { ...router, admit: async () => ({ status: 503, headers: {}, body: 'not running' }) };
    const refused = await createSwServe(refusing, { policy: previewDocumentPolicy([]) }).serve({ request: request('navigate', 'iframe') }, { id: 'p1', path: '/', search: '' });
    expect(refused.headers.get('cross-origin-embedder-policy')).toBe('credentialless');
    expect(refused.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
  });
});

describe('what the stamp is told of the request', () => {
  it('regression: a top-level navigation, a frame navigation and a subresource are told apart', () => {
    expect(requestKindOf({ mode: 'navigate', destination: 'document' })).toBe('top-level');
    expect(requestKindOf({ mode: 'navigate', destination: 'iframe' })).toBe('frame');
    expect(requestKindOf({ mode: 'cors', destination: 'script' })).toBe('subresource');
  });

  it('regression: the preview opened in its own tab is served without our COEP but with CORP; a subresource keeps the app\'s CORP', async () => {
    const router: ServeRouter = {
      admit: async () => null,
      rememberClient: () => undefined,
      readBody: async () => ({ body: new ArrayBuffer(0) }),
      respond: async () => ({ status: 200, headers: { 'cross-origin-resource-policy': 'same-origin' }, body: 'ok' }),
    };
    const { serve } = createSwServe(router, { policy: previewDocumentPolicy([]) });
    const PORT = { id: 'p1', path: '/__port/8000/', search: '' };
    const tab = await serve({ request: request('navigate', 'document') }, PORT);
    expect(tab.headers.get('cross-origin-embedder-policy')).toBeNull();
    expect(tab.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    const sub = await serve({ request: request('cors', 'script') }, PORT);
    expect(sub.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });
});
