import { describe, expect, it } from 'vitest';
import { createPortResponder } from '../src/node/index.js';
import type { ProcessHost } from '../src/node/processHost.js';
import type { WireReply, WireRequest } from '../src/protocol.js';

const request = (reqId: number): WireRequest => ({ type: 'request', reqId, path: '/__port/3000/events', search: '', method: 'GET', headers: {}, body: null });

describe('port responder cancel', () => {
  it('regression: a request cancelled before its head never streams its body', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let hungUp = false;
    let pulled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled = true;
        controller.enqueue(new Uint8Array([1]));
      },
      cancel: () => void (hungUp = true),
    }, { highWaterMark: 0 });
    // A server whose head is slow (a dev server compiling): the cancel lands while the request is still opening.
    const host = {
      requestStream: async () => {
        await gate;
        return { status: 200, headers: { 'content-type': 'text/event-stream' }, body };
      },
    } as unknown as ProcessHost;
    const replies: WireReply[] = [];
    const responder = createPortResponder(host);
    const served = responder.serve(request(5), (reply) => replies.push(reply));
    responder.cancel(5);
    release();
    await served;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(replies).toEqual([]); // no head, no chunk, no end
    expect(hungUp).toBe(true); // the server's response stream was hung up on
    expect(pulled).toBe(false);
  });

  it('streams a request whose cancel arrived after its head as before, and forgets an early cancel for another request', async () => {
    const host = {
      requestStream: async () => ({ status: 200, headers: {}, body: new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new Uint8Array([7])), c.close()) }) }),
    } as unknown as ProcessHost;
    const replies: WireReply[] = [];
    const responder = createPortResponder(host);
    responder.cancel(99); // never served here: nothing to remember
    await responder.serve(request(1), (reply) => replies.push(reply));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(replies.map((r) => r.type)).toEqual(['response', 'chunk', 'end']);
  });
});
