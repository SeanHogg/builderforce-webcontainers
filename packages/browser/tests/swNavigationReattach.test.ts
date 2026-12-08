import { describe, expect, it } from 'vitest';
import { createSwRouter, type AttachClient, type PortLike } from '../src/swRouter.js';
import { isWireAttached, isWireRequest, randomNonce } from '../src/protocol.js';

const HOST_PAGE: AttachClient = { id: 'host', type: 'window', url: 'https://h.test/editor' };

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

const attach = (router: ReturnType<typeof createSwRouter>, id: string) => router.acceptAttach(id, answeringPort(), HOST_PAGE, { nonce: randomNonce() });
const TARGET = { id: 'p1', path: '/', search: '?x=1' };

describe('a navigation waits longer than a subresource for the preview tab to reconnect', () => {
  it('regression: a navigation waits past the subresource window and succeeds when the attach lands later', async () => {
    const router = createSwRouter({ scopePath: '/', requestReattach: () => 1, reattachWaitMs: 30, navigationReattachWaitMs: 500, reattachRetryMs: 20 });
    setTimeout(() => void attach(router, 'p1'), 120); // well past reattachWaitMs
    const res = await router.respond(TARGET, undefined, true);
    expect(res).toMatchObject({ status: 200, body: 'served /' });
  });

  it('regression: a navigation asks the pages to re-attach again and again while it waits', async () => {
    let asked = 0;
    const router = createSwRouter({
      scopePath: '/',
      requestReattach: () => {
        asked++;
        return 1;
      },
      reattachWaitMs: 30,
      navigationReattachWaitMs: 400,
      reattachRetryMs: 25,
    });
    setTimeout(() => void attach(router, 'p1'), 150);
    await router.respond(TARGET, undefined, true);
    expect(asked).toBeGreaterThanOrEqual(3); // the first ask plus the retries; they stop once the port arrives
    const after = asked;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(asked).toBe(after);
  });

  it('regression: a subresource still gives up at the short window with the plain-text 503', async () => {
    const router = createSwRouter({ scopePath: '/', requestReattach: () => 1, reattachWaitMs: 30, navigationReattachWaitMs: 500, reattachRetryMs: 20 });
    setTimeout(() => void attach(router, 'p1'), 150);
    const res = await router.respond(TARGET);
    expect(res.status).toBe(503);
    expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(res.body).toBe('This preview is not running in any open tab.');
  });

  it('regression: a navigation with no Builderforce tab open gets the HTML page with the "no tab" reason', async () => {
    const router = createSwRouter({ scopePath: '/', requestReattach: () => 0, reattachWaitMs: 10, navigationReattachWaitMs: 60, reattachRetryMs: 20 });
    const res = await router.respond(TARGET, undefined, true);
    expect(res.status).toBe(503);
    expect(res.headers).toEqual({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    expect(res.body).toContain('No Builderforce tab answered');
    expect(res.body).toContain('href="/__bfwc/p1/?x=1"');
  });

  it('regression: a navigation whose asked tab never reconnects gets the HTML page with the "did not reconnect" reason', async () => {
    const router = createSwRouter({ scopePath: '/', requestReattach: () => 2, reattachWaitMs: 10, navigationReattachWaitMs: 60, reattachRetryMs: 20 });
    const res = await router.respond(TARGET, undefined, true);
    expect(res.status).toBe(503);
    expect(String(res.body)).toContain('did not reconnect in time');
    expect(String(res.body)).not.toContain('No Builderforce tab answered');
  });

  it('a requestReattach that does not count pages still yields the page (reason: did not reconnect)', async () => {
    const router = createSwRouter({ scopePath: '/', requestReattach() {}, reattachWaitMs: 10, navigationReattachWaitMs: 40, reattachRetryMs: 20 });
    const res = await router.respond(TARGET, undefined, true);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(String(res.body)).toContain('did not reconnect in time');
  });
});
