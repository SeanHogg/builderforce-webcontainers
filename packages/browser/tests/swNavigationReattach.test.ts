import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSwRouter, type AttachClient, type PortLike, type RoutedResponse } from '../src/swRouter.js';
import { isWireAttached, isWireRequest, randomNonce } from '../src/protocol.js';

const HOST_PAGE: AttachClient = { id: 'host', type: 'window', url: 'https://h.test/editor' };
const TARGET = { id: 'p1', path: '/', search: '?x=1' };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A page-side fake that answers every request with `served <path>`. */
function answeringPort(): PortLike {
  const port: PortLike = {
    onmessage: null,
    postMessage(message) {
      if (isWireAttached(message) || !isWireRequest(message)) return;
      queueMicrotask(() => port.onmessage?.({ data: { type: 'response', reqId: message.reqId, status: 200, headers: {}, body: `served ${message.path}` } }));
    },
  };
  return port;
}

/** The router at its PRODUCTION timing defaults (3 s subresource wait, 15 s navigation wait), counting asks. */
function productionRouter(pages: number | undefined = 1) {
  const state = { asked: 0 };
  const router = createSwRouter({
    scopePath: '/',
    requestReattach: () => {
      state.asked++;
      return pages;
    },
  });
  return { router, state, attach: () => router.acceptAttach('p1', answeringPort(), HOST_PAGE, { nonce: randomNonce() }) };
}

/** Starts a request and records its answer, so a test can see whether it has settled at a given moment. */
function track(promise: Promise<RoutedResponse>) {
  const box: { res?: RoutedResponse } = {};
  void promise.then((res) => (box.res = res));
  return box;
}

describe('a top-level navigation waits longer than a subresource for the preview tab to reconnect', () => {
  it('regression: a subresource gets the plain-text 503 at 3 s', async () => {
    const { router } = productionRouter();
    const sub = track(router.respond(TARGET));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(sub.res).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(sub.res).toMatchObject({ status: 503, body: 'This preview is not running in any open tab.' });
    expect(sub.res!.headers['content-type']).toBe('text/plain; charset=utf-8');
  });

  it('regression: a navigation is still waiting at 14.9 s and gets the HTML page at 15 s', async () => {
    const { router } = productionRouter();
    const nav = track(router.respond(TARGET, undefined, true));
    await vi.advanceTimersByTimeAsync(14_900);
    expect(nav.res).toBeUndefined();
    await vi.advanceTimersByTimeAsync(100);
    expect(nav.res!.status).toBe(503);
    expect(nav.res!.headers).toEqual({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    expect(String(nav.res!.body)).toContain('<a href="/__bfwc/p1/?x=1">');
  });

  it('regression: a navigation asks the pages to re-attach every 3 s while it waits, and stops once it is answered', async () => {
    const { router, state } = productionRouter();
    const nav = track(router.respond(TARGET, undefined, true));
    expect(state.asked).toBe(1);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(state.asked).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.asked).toBe(2);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(state.asked).toBe(5); // 0, 3, 6, 9 and 12 s
    await vi.advanceTimersByTimeAsync(3_000);
    expect(nav.res).toBeDefined();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.asked).toBe(5);
  });

  it('regression: a navigation succeeds when the attach lands at 5 s, well past the subresource window', async () => {
    const { router, attach } = productionRouter();
    const nav = track(router.respond(TARGET, undefined, true));
    await vi.advanceTimersByTimeAsync(5_000);
    await attach();
    await vi.advanceTimersByTimeAsync(0);
    expect(nav.res).toMatchObject({ status: 200, body: 'served /' });
  });

  it('regression: a navigation with no Builderforce tab open (0 pages asked) gets the page with the "no tab" reason', async () => {
    const { router } = productionRouter(0);
    const nav = track(router.respond(TARGET, undefined, true));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(String(nav.res!.body)).toContain('No Builderforce tab answered');
  });

  it('regression: a navigation whose asked tab never reconnects gets the page with the "did not reconnect" reason', async () => {
    const { router } = productionRouter(2);
    const nav = track(router.respond(TARGET, undefined, true));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(String(nav.res!.body)).toContain('did not reconnect in time');
    expect(String(nav.res!.body)).not.toContain('No Builderforce tab answered');
  });

  it('a requestReattach that does not count pages still yields the page (reason: did not reconnect)', async () => {
    const { router } = productionRouter(undefined);
    const nav = track(router.respond(TARGET, undefined, true));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(nav.res!.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(String(nav.res!.body)).toContain('did not reconnect in time');
  });

  it('regression: a requestReattach that throws never rejects a navigation: it still gets the HTML page, and the failure is reported', async () => {
    const reports: string[] = [];
    const router = createSwRouter({
      scopePath: '/',
      requestReattach: () => {
        throw new Error('clients.matchAll failed');
      },
      onReject: (rejection) => reports.push(rejection.message ?? ''),
    });
    const nav = track(router.respond(TARGET, undefined, true));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(nav.res!.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(reports.join(' ')).toContain('re-attach request failed');
  });
});
