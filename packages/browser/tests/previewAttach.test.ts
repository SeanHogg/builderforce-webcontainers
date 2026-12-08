import { afterEach, describe, expect, it, vi } from 'vitest';
import { PortCookieJars, type DevServer } from '@seanhogg/builderforce-webcontainers-core';
import { attachPreview } from '../src/previewAttach.js';
import { ATTACH_NONCE } from '../src/protocol.js';
import { host } from './helpers.js';
import { fakeDateClock, recordingTransport as recordingAt, workerEnd } from './previewHarness.js';

const recordingTransport = () => recordingAt('https://k.preview.test');

afterEach(() => vi.useRealTimers());

describe('attaching a preview', () => {
  it('regression: a re-attach request while an attach awaits its acknowledgement is ignored, and honoured once acknowledged or after 3 s', async () => {
    const { processes } = host();
    const { transport, attaches, reattach, reattachLater } = recordingTransport();
    fakeDateClock();
    const stop = attachPreview({ transport, id: 'p1', processes, cookies: new PortCookieJars(), scripts: () => [], bridgeNonce: 'b', mayServePort: () => true });
    reattach('p1'); // the first attach is still unacknowledged: asking again would replace its port
    reattach('p1');
    expect(attaches).toHaveLength(1);
    attaches[0]!.port.postMessage({ type: 'attached', nonce: attaches[0]!.proof.nonce });
    await new Promise((resolve) => setTimeout(resolve, 10));
    reattach('p1'); // acknowledged: the worker really lost it
    expect(attaches).toHaveLength(2);
    reattach('p1'); // the second is unacknowledged: ignored
    expect(attaches).toHaveLength(2);
    reattachLater('p1'); // 3 s with no acknowledgement: presumed lost
    expect(attaches).toHaveLength(3);
    stop();
    processes.dispose();
  });

  it("mints a fresh nonce per attach, chained to the last one the worker acknowledged, and hands the worker no egress", async () => {
    const { processes } = host();
    const { transport, attaches, reattach } = recordingTransport();
    const stop = attachPreview({ transport, id: 'p1', processes, cookies: new PortCookieJars(), scripts: () => [], bridgeNonce: 'b', mayServePort: () => true });
    const acknowledge = async (index: number) => {
      attaches[index]!.port.postMessage({ type: 'attached', nonce: attaches[index]!.proof.nonce });
      await new Promise((resolve) => setTimeout(resolve, 10));
    };
    await acknowledge(0);
    reattach('other');
    reattach('p1');
    expect(attaches).toHaveLength(2);
    const [first, second] = attaches;
    expect(first!.proof.nonce).toMatch(ATTACH_NONCE);
    expect(first!.proof.previous).toBeUndefined();
    expect(second!.proof).toEqual({ nonce: expect.stringMatching(ATTACH_NONCE), previous: first!.proof.nonce });
    expect(second!.proof.nonce).not.toBe(first!.proof.nonce);
    // Egress is the worker's own configuration: nothing beside the proof goes with an attach.
    expect(attaches.every((attach) => attach.extra.length === 0 && !('egress' in attach.proof))).toBe(true);
    stop();
    reattach('p1');
    expect(attaches).toHaveLength(2);
    processes.dispose();
  });

  it('keeps chaining from the last acknowledged nonce when an attach is dropped, and ignores a superseded acknowledgement', async () => {
    const { processes } = host();
    const { transport, attaches, reattach, reattachLater } = recordingTransport();
    fakeDateClock(); // the attaches below go unacknowledged: move past the acknowledgement window instead of waiting it out
    const stop = attachPreview({ transport, id: 'p1', processes, cookies: new PortCookieJars(), scripts: () => [], bridgeNonce: 'b', mayServePort: () => true });
    const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
    attaches[0]!.port.postMessage({ type: 'attached', nonce: attaches[0]!.proof.nonce });
    await tick();
    reattach('p1'); // this attach never reaches the worker: no acknowledgement
    reattachLater('p1');
    expect(attaches[2]!.proof.previous).toBe(attaches[0]!.proof.nonce);
    // A late acknowledgement on a channel already replaced does not move the chain.
    attaches[1]!.port.postMessage({ type: 'attached', nonce: attaches[1]!.proof.nonce });
    await tick();
    reattachLater('p1');
    expect(attaches[3]!.proof.previous).toBe(attaches[0]!.proof.nonce);
    // A forged acknowledgement (wrong nonce) on the current channel does not either.
    attaches[3]!.port.postMessage({ type: 'attached', nonce: '0'.repeat(32) });
    await tick();
    reattachLater('p1');
    expect(attaches[4]!.proof.previous).toBe(attaches[0]!.proof.nonce);
    stop();
    processes.dispose();
  });

  it("refuses, on the page, a port this origin may not reach and the dev server on an application's origin", async () => {
    const { processes } = host();
    const { transport, attaches } = recordingTransport();
    const refused: Array<number | undefined> = [];
    const stop = attachPreview({
      transport,
      id: 'p1',
      processes,
      cookies: new PortCookieJars(),
      scripts: () => [],
      bridgeNonce: 'b',
      mayServePort: (port) => port === 3000,
      onRefused: (port) => refused.push(port),
    });
    const worker = attaches[0]!.port;
    const { ask } = workerEnd(worker);
    expect((await ask('/__port/4000/')).status).toBe(403);
    expect((await ask('/index.html')).status).toBe(403); // no dev server here
    expect((await ask('/__port/3000/')).status).toBe(502); // allowed: nothing listens
    expect(refused).toEqual([4000, undefined]);
    worker.close();
    stop();
    processes.dispose();
  });

  it('regression: every request is acknowledged with accepted before it is answered', async () => {
    const { processes } = host();
    const { transport, attaches } = recordingTransport();
    const stop = attachPreview({ transport, id: 'p1', processes, cookies: new PortCookieJars(), scripts: () => [], bridgeNonce: 'b', mayServePort: (port) => port === 3000 });
    const worker = attaches[0]!.port;
    const seen: Array<{ type: string; reqId?: number }> = [];
    worker.onmessage = (event) => seen.push(event.data as { type: string; reqId?: number });
    worker.postMessage({ type: 'request', reqId: 1, path: '/__port/4000/', search: '', method: 'GET', headers: {}, body: null }); // refused
    worker.postMessage({ type: 'request', reqId: 2, path: '/__port/3000/', search: '', method: 'GET', headers: {}, body: null }); // served (502: nothing listens)
    await vi.waitFor(() => {
      for (const reqId of [1, 2]) expect(seen.some((m) => m.reqId === reqId && m.type === 'response')).toBe(true);
    });
    for (const reqId of [1, 2]) {
      const mine = seen.filter((m) => m.reqId === reqId);
      expect(mine[0]).toEqual({ type: 'accepted', reqId });
    }
    worker.close();
    stop();
    processes.dispose();
  });

  it('regression: a dev-server request that throws is answered 500, not left hanging', async () => {
    const { processes } = host();
    const { transport, attaches } = recordingTransport();
    const server = { handle: async () => { throw new URIError('URI malformed'); } } as unknown as DevServer;
    const stop = attachPreview({ transport, id: 'p1', processes, server, cookies: new PortCookieJars(), scripts: () => [], bridgeNonce: 'b', mayServePort: () => true });
    const worker = attaches[0]!.port;
    const seen: Array<{ type: string; reqId?: number; status?: number; body?: unknown; headers?: Record<string, string> }> = [];
    worker.onmessage = (event) => seen.push(event.data as (typeof seen)[number]);
    worker.postMessage({ type: 'request', reqId: 7, path: '/%E0%A4%A', search: '', method: 'GET', headers: {}, body: null });
    await vi.waitFor(() => expect(seen.some((m) => m.type === 'response')).toBe(true));
    expect(seen[0]).toEqual({ type: 'accepted', reqId: 7 });
    expect(seen.find((m) => m.type === 'response')).toMatchObject({
      reqId: 7,
      status: 500,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      body: 'The preview server failed: URI malformed',
    });
    worker.close();
    stop();
    processes.dispose();
  });
});
