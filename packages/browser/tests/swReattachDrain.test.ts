import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSwRouter, type AttachClient, type PortLike } from '../src/swRouter.js';
import { createPortDrain } from '../src/swPortDrain.js';
import { isWireRequest, randomNonce } from '../src/protocol.js';
import { PortCookieJars } from '@seanhogg/builderforce-webcontainers-core';
import { attachPreview } from '../src/previewAttach.js';
import { host } from './helpers.js';
import { fakeDateClock, recordingTransport } from './previewHarness.js';

afterEach(() => vi.useRealTimers());

/** Let the router's pending microtasks run. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const HOST_PAGE: AttachClient = { id: 'host', type: 'window', url: 'https://h.test/editor' };

/** A page-side port that holds every request until `answer` is called (a request still in flight). */
function holdingPort() {
  const requests: Array<{ reqId: number; path: string }> = [];
  const port: PortLike & { requests: typeof requests; posted: unknown[]; closed: boolean; answer(index: number, body: string): void; send(data: unknown): void } = {
    requests,
    posted: [],
    closed: false,
    onmessage: null,
    postMessage(message) {
      port.posted.push(message);
      if (isWireRequest(message)) requests.push({ reqId: message.reqId, path: message.path });
    },
    send(data) {
      port.onmessage?.({ data });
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
    const router = createSwRouter({
      scopePath: '/',
      requestReattach() {
        asked++;
      },
      reattachWaitMs: 1_000,
    });
    const port = holdingPort();
    const attaching = attacher(router, 'p1')(port); // judged asynchronously by the guard
    const response = router.respond({ id: 'p1', path: '/', search: '' }); // runs before the judgement ends
    await flush();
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
    const router = createSwRouter({ scopePath: '/', requestReattach() {}, timeoutMs: 30_000 });
    const attach = attacher(router, 'p1');
    const first = holdingPort();
    await attach(first);
    const response = router.respond({ id: 'p1', path: '/', search: '' });
    await flush();
    await attach(holdingPort());
    router.detach('p1');
    expect(first.closed).toBe(true);
    // Changed from the first version of this test (504 after the full timeout): a detach now fails what was in
    // flight at once, with a 502, instead of leaving it to the 30 s timer.
    expect((await response).status).toBe(502);
  });
});

const streamHead = (port: ReturnType<typeof holdingPort>, index = 0) =>
  port.send({ type: 'response', reqId: port.requests[index]!.reqId, status: 200, headers: {}, body: null, streaming: true });
const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

/** A router with a streamed response open on its first port, which a second attach then retires. */
async function streamOnRetiredPort(options: { timeoutMs?: number } = {}) {
  const router = createSwRouter({ scopePath: '/', requestReattach() {}, timeoutMs: options.timeoutMs ?? 1_000 });
  const attach = attacher(router, 'p1');
  const first = holdingPort();
  await attach(first);
  const response = router.respond({ id: 'p1', path: '/events', search: '' });
  await flush();
  streamHead(first);
  const reader = ((await response).body as ReadableStream<Uint8Array>).getReader();
  const second = holdingPort();
  await attach(second);
  return { router, attach, first, second, reader, reqId: first.requests[0]!.reqId };
}

describe('a retired port that is still draining', () => {
  it('regression: a stream on it keeps flowing, and the port closes when the stream ends', async () => {
    const { first, reader, reqId } = await streamOnRetiredPort();
    expect(first.closed).toBe(false);
    first.send({ type: 'chunk', reqId, data: bytes('a') });
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('a');
    expect(first.closed).toBe(false);
    first.send({ type: 'end', reqId });
    expect(first.closed).toBe(true);
    expect((await reader.read()).done).toBe(true);
  });

  it('regression: cancelling a stream on it hangs up on the page and closes the port', async () => {
    const { first, reader, reqId } = await streamOnRetiredPort();
    await reader.cancel();
    expect(first.posted).toContainEqual({ type: 'cancel', reqId });
    expect(first.closed).toBe(true);
  });

  it('regression: a detach errors the stream still open on it, and closes the port', async () => {
    const { router, first, reader } = await streamOnRetiredPort();
    router.detach('p1');
    expect(first.closed).toBe(true);
    await expect(reader.read()).rejects.toThrow('detached');
  });

  it('regression: a request timing out on it closes only that port, and the current one keeps serving', async () => {
    const router = createSwRouter({ scopePath: '/', requestReattach() {}, timeoutMs: 30 });
    const attach = attacher(router, 'p1');
    const first = holdingPort();
    await attach(first);
    const timedOut = router.respond({ id: 'p1', path: '/', search: '' });
    await flush();
    const second = holdingPort();
    await attach(second);
    expect((await timedOut).status).toBe(504);
    expect(first.closed).toBe(true);
    expect(second.closed).toBe(false);
    const next = router.respond({ id: 'p1', path: '/next', search: '' });
    await flush();
    second.answer(0, 'second');
    expect((await next).body).toBe('second');
  });

  it('regression: its ingress table is ignored, while the current port still updates it', async () => {
    const router = createSwRouter({ scopePath: '/', requestReattach() {}, timeoutMs: 1_000 });
    const attach = attacher(router, 'p1');
    const first = holdingPort();
    await attach(first);
    first.send({ type: 'ingress', routes: [{ path: '/api', port: 8000 }] });
    const held = router.respond({ id: 'p1', path: '/', search: '' });
    await flush();
    const second = holdingPort();
    await attach(second);
    await router.admit({ id: 'p1', path: '/index.html', search: '' }, undefined, 'doc');
    const route = () => router.matchForClient(new URL('https://p.test/api/x'), 'doc', 'https://p.test')?.path;
    expect(route()).toBe('/__port/8000/api/x');
    first.send({ type: 'ingress', routes: [{ path: '/api', port: 9000 }] }); // retired: ignored
    expect(route()).toBe('/__port/8000/api/x');
    second.send({ type: 'ingress', routes: [{ path: '/api', port: 7000 }] });
    expect(route()).toBe('/__port/7000/api/x');
    first.answer(0, 'done');
    await held;
  });

  it('regression: a port answers only the requests sent on it', async () => {
    const router = createSwRouter({ scopePath: '/', requestReattach() {}, timeoutMs: 1_000 });
    const attach = attacher(router, 'p1');
    const first = holdingPort();
    await attach(first);
    const response = router.respond({ id: 'p1', path: '/', search: '' });
    await flush();
    const second = holdingPort();
    await attach(second);
    second.send({ type: 'response', reqId: first.requests[0]!.reqId, status: 200, headers: {}, body: 'forged by another port' });
    first.answer(0, 'real');
    expect((await response).body).toBe('real');
  });
});

describe('a re-attach request that waits on an attach being judged', () => {
  const countingRouter = (extra: Partial<Parameters<typeof createSwRouter>[0]> = {}) => {
    const state = { asked: 0 };
    const router = createSwRouter({ scopePath: '/', requestReattach() { state.asked++; }, reattachWaitMs: 20, ...extra });
    return { router, state };
  };

  it('regression: asks again once that attach is refused, instead of answering 503 with nobody asked', async () => {
    const { router, state } = countingRouter();
    const refused = router.acceptAttach('p1', holdingPort(), HOST_PAGE, { nonce: 'not-a-nonce' });
    const response = router.respond({ id: 'p1', path: '/', search: '' });
    expect(state.asked).toBe(0); // suppressed while the attach is judged
    expect(await refused).toBe(false);
    await flush();
    expect(state.asked).toBe(1);
    expect((await response).status).toBe(503);
  });

  it('regression: two concurrent attaches for one id leave nothing suppressing the next request', async () => {
    const { router, state } = countingRouter();
    const attach = attacher(router, 'p1');
    const results = await Promise.all([attach(holdingPort()), attach(holdingPort())]);
    expect(results).toEqual([true, true]);
    router.detach('p1');
    expect((await router.respond({ id: 'p1', path: '/', search: '' })).status).toBe(503);
    expect(state.asked).toBe(1);
  });

  it('regression: an attach from a window that is not the live owner cannot suppress the request for a re-attach', async () => {
    const other: AttachClient = { id: 'other', type: 'window', url: 'https://h.test/other' };
    const live = new Map([HOST_PAGE, other].map((c) => [c.id, c]));
    const { router, state } = countingRouter({ timeoutMs: 10, getClient: async (id) => live.get(id) });
    await attacher(router, 'p1')(holdingPort());
    expect((await router.respond({ id: 'p1', path: '/', search: '' })).status).toBe(504); // the port is released, the owner remains
    const stranger = router.acceptAttach('p1', holdingPort(), other, { nonce: randomNonce() }); // the guard looks the live owner up
    const response = router.respond({ id: 'p1', path: '/', search: '' });
    expect(state.asked).toBe(1);
    expect(await stranger).toBe(false);
    await response;
  });
});

describe('a stream across two re-attaches, page side', () => {
  const SSE = `
    require('http').createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let n = 0;
      const timer = setInterval(() => res.write('data: ' + (++n) + '\\n\\n'), 10);
      req.on('close', () => clearInterval(timer));
    }).listen(3000);
  `;
  const until = async (condition: () => boolean) => {
    const started = Date.now();
    while (!condition()) {
      if (Date.now() - started > 5_000) throw new Error('timed out waiting for a condition');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  it('regression: the stream survives one re-attach and is ended with an error by the second, never left hanging', async () => {
    const { processes } = host({ 'server.js': SSE });
    const ready = new Promise<void>((resolve) => processes.servers.onListening(() => resolve()));
    const proc = processes.run('node', ['server.js']);
    await ready;
    const { transport, attaches, reattachLater } = recordingTransport();
    fakeDateClock(); // the attaches are never acknowledged here: each re-attach moves past the acknowledgement window
    const stop = attachPreview({ transport, id: 'p1', processes, cookies: new PortCookieJars(), scripts: () => [], bridgeNonce: 'b', mayServePort: () => true });
    const messages: Array<{ type: string; reqId?: number; error?: string }> = [];
    attaches[0]!.port.onmessage = (event) => void messages.push(event.data as (typeof messages)[number]);
    attaches[0]!.port.postMessage({ type: 'request', reqId: 1, path: '/__port/3000/events', search: '', method: 'GET', headers: {}, body: null });
    await until(() => messages.some((m) => m.type === 'chunk'));

    reattachLater('p1'); // the worker asked again: its old port keeps answering, so the stream must keep flowing
    const before = messages.filter((m) => m.type === 'chunk').length;
    await until(() => messages.filter((m) => m.type === 'chunk').length > before);
    expect(messages.some((m) => m.type === 'end')).toBe(false);

    reattachLater('p1'); // the channel two attaches back is retired for good: its stream ends, telling the worker
    await until(() => messages.some((m) => m.type === 'end'));
    expect(messages.find((m) => m.type === 'end')).toMatchObject({ reqId: 1, error: 'detached' });
    stop();
    proc.kill();
    await proc.wait();
    processes.dispose();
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

  it('knows which port owns which request', () => {
    const drain = createPortDrain<{ name: string }>(() => undefined);
    const a = { name: 'a' };
    const b = { name: 'b' };
    drain.begin(a, 1);
    expect([drain.owns(a, 1), drain.owns(b, 1), drain.owns(a, 2), drain.inflightOf(a)]).toEqual([true, false, false, [1]]);
    drain.settle(a, 1);
    expect(drain.owns(a, 1)).toBe(false);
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
