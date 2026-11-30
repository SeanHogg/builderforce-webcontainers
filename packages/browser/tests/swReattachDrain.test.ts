import { describe, expect, it } from 'vitest';
import { createSwRouter, type AttachClient, type PortLike } from '../src/swRouter.js';
import { createPortDrain } from '../src/swPortDrain.js';
import { isWireRequest, randomNonce } from '../src/protocol.js';

/** Let the router's pending microtasks run. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const HOST_PAGE: AttachClient = { id: 'host', type: 'window', url: 'https://h.test/editor' };

/** A page-side port that holds every request until `answer` is called (a request still in flight). */
function holdingPort() {
  const requests: Array<{ reqId: number; path: string }> = [];
  const port: PortLike & { requests: typeof requests; closed: boolean; answer(index: number, body: string): void } = {
    requests,
    closed: false,
    onmessage: null,
    postMessage(message) {
      if (isWireRequest(message)) requests.push({ reqId: message.reqId, path: message.path });
    },
    close() {
      port.closed = true;
    },
    answer(index, body) {
      port.onmessage?.({ data: { type: 'response', reqId: requests[index]!.reqId, status: 200, headers: {}, body } });
    },
  };
  return port;
}

/** Attaches as the host page with the nonce chain the page keeps: each attach names the last one. */
function attacher(router: ReturnType<typeof createSwRouter>, id: string) {
  let previous: string | undefined;
  return (port: PortLike) => {
    const nonce = randomNonce();
    const proof = previous === undefined ? { nonce } : { nonce, previous };
    previous = nonce;
    return router.acceptAttach(id, port, HOST_PAGE, proof);
  };
}

describe('re-attach while a request is in flight', () => {
  it('regression: the request still completes on the port it was sent on, which closes after it', async () => {
    const router = createSwRouter({ scopePath: '/', requestReattach() {}, timeoutMs: 1_000 });
    const attach = attacher(router, 'p1');
    const first = holdingPort();
    await attach(first);

    const response = router.respond({ id: 'p1', path: '/', search: '' });
    await flush();
    expect(first.requests).toHaveLength(1);

    const second = holdingPort();
    expect(await attach(second)).toBe(true); // the worker asked for a fresh attach while the page request was out
    expect(first.closed).toBe(false); // still answering
    expect(first.onmessage).not.toBeNull();

    first.answer(0, 'served by the first port');
    expect(await response).toMatchObject({ status: 200, body: 'served by the first port' });
    expect(first.closed).toBe(true);
    expect(first.onmessage).toBeNull();

    // New requests go to the new port only.
    const next = router.respond({ id: 'p1', path: '/next', search: '' });
    await flush();
    expect(first.requests).toHaveLength(1);
    expect(second.requests).toHaveLength(1);
    second.answer(0, 'second');
    expect((await next).body).toBe('second');
  });

  it('regression: a request arriving while an attach is being judged does not ask for another attach', async () => {
    let asked = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const router = createSwRouter({
      scopePath: '/',
      requestReattach() {
        asked++;
      },
      reattachWaitMs: 1_000,
      getClient: async () => {
        await gate; // the guard's client lookup is still out
        return HOST_PAGE;
      },
    });
    const port = holdingPort();
    const attaching = attacher(router, 'p1')(port);
    const response = router.respond({ id: 'p1', path: '/', search: '' });
    await flush();
    release();
    expect(await attaching).toBe(true);
    await flush();
    expect(asked).toBe(0);
    port.answer(0, 'ok');
    expect((await response).status).toBe(200);
  });

  it('still asks for an attach when none is on its way', async () => {
    let asked = 0;
    const router = createSwRouter({ scopePath: '/', requestReattach() { asked++; }, reattachWaitMs: 10 });
    expect((await router.respond({ id: 'p1', path: '/', search: '' })).status).toBe(503);
    expect(asked).toBe(1);
  });

  it('regression: a forged attach is still refused while the old port drains, and the live port keeps serving', async () => {
    const router = createSwRouter({ scopePath: '/', requestReattach() {}, timeoutMs: 1_000 });
    const attach = attacher(router, 'p1');
    const live = holdingPort();
    await attach(live);
    const response = router.respond({ id: 'p1', path: '/', search: '' });
    await flush();

    const forged = holdingPort();
    expect(await router.acceptAttach('p1', forged, HOST_PAGE, { nonce: randomNonce(), previous: 'not-the-last-nonce' })).toBe(false);
    expect(forged.closed).toBe(true);
    expect(live.closed).toBe(false);
    live.answer(0, 'still live');
    expect((await response).body).toBe('still live');
  });

  it('closes a draining port when its preview detaches', async () => {
    const router = createSwRouter({ scopePath: '/', requestReattach() {}, timeoutMs: 20 });
    const attach = attacher(router, 'p1');
    const first = holdingPort();
    await attach(first);
    const response = router.respond({ id: 'p1', path: '/', search: '' });
    await flush();
    await attach(holdingPort());
    router.detach('p1');
    expect(first.closed).toBe(true);
    expect((await response).status).toBe(504); // nothing will answer it any more
  });
});

describe('createPortDrain', () => {
  it('releases an idle port at once and a busy one after its last request', () => {
    const released: string[] = [];
    const drain = createPortDrain<{ name: string }>((port) => void released.push(port.name));
    const idle = { name: 'idle' };
    drain.retire(idle, 'p1');
    expect(released).toEqual(['idle']);

    const busy = { name: 'busy' };
    drain.begin(busy, 1);
    drain.begin(busy, 2);
    drain.retire(busy, 'p1');
    expect(drain.retired('p1')).toEqual([busy]);
    drain.settle(busy, 1);
    expect(released).toEqual(['idle']);
    drain.settle(busy, 2);
    expect(released).toEqual(['idle', 'busy']);
    expect(drain.retired('p1')).toEqual([]);
  });

  it('never releases a port that is still current, and forget drops a port without releasing it', () => {
    const released: string[] = [];
    const drain = createPortDrain<{ name: string }>((port) => void released.push(port.name));
    const current = { name: 'current' };
    drain.begin(current, 1);
    drain.settle(current, 1);
    expect(released).toEqual([]);

    const gone = { name: 'gone' };
    drain.begin(gone, 1);
    drain.retire(gone, 'p2');
    drain.forget(gone);
    drain.settle(gone, 1);
    expect(released).toEqual([]);
    expect(drain.retired('p2')).toEqual([]);
  });
});
