import { describe, expect, it } from 'vitest';
import { channelWhenDialled, createChannelPair } from '../../src/system/byteChannel.js';
import { concatBytes, indexOfHeadEnd, parseHead, readResponseHead } from '../../src/system/httpHead.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('httpHead', () => {
  it('finds the blank line that ends a head', () => {
    expect(indexOfHeadEnd(encoder.encode('HTTP/1.1 200 OK\r\na: b\r\n\r\nbody'))).toBe(21);
    expect(indexOfHeadEnd(encoder.encode('HTTP/1.1 200 OK\r\na: b\r\n'))).toBe(-1);
  });

  it('parses the status line and lower-cases header names', () => {
    expect(parseHead('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: abc')).toEqual({
      status: 101,
      statusText: 'Switching Protocols',
      headers: { upgrade: 'websocket', 'sec-websocket-accept': 'abc' },
    });
    expect(parseHead('garbage')).toEqual({ status: 0, statusText: '', headers: {} });
  });

  it('concatenates byte chunks', () => {
    expect(concatBytes([new Uint8Array([1]), new Uint8Array([2, 3])])).toEqual(new Uint8Array([1, 2, 3]));
  });
});

describe('readResponseHead', () => {
  it('resolves with the head split across writes, the bytes after it, and everything that follows', async () => {
    const [client, server] = createChannelPair();
    const reading = readResponseHead(client);
    server.send(encoder.encode('HTTP/1.1 101 Switching Protocols\r\nUpgr'));
    server.send(encoder.encode('ade: websocket\r\n\r\nfirst'));
    const head = (await reading)!;
    expect(head.status).toBe(101);
    expect(head.headers.upgrade).toBe('websocket');
    expect(decoder.decode(head.rest)).toBe('first');

    // Sent before anyone listens on the channel past the head: held, not lost.
    server.send(encoder.encode('second'));
    await tick();
    const seen: string[] = [];
    head.channel.onData((data) => seen.push(decoder.decode(data)));
    server.send(encoder.encode('third'));
    await tick();
    expect(seen).toEqual(['second', 'third']);
  });

  it('resolves undefined when the other end hangs up before a head', async () => {
    const [client, server] = createChannelPair();
    const reading = readResponseHead(client);
    server.close();
    expect(await reading).toBeUndefined();
  });
});

describe('channelWhenDialled', () => {
  it('relays both ways once the dial settles, delivering what was sent while waiting', async () => {
    const [far, farServer] = createChannelPair();
    const client = channelWhenDialled(Promise.resolve(far));
    const heard: string[] = [];
    farServer.onData((data) => heard.push(decoder.decode(data)));
    const back: string[] = [];
    client.onData((data) => back.push(decoder.decode(data)));
    client.send(encoder.encode('ping'));
    await tick();
    farServer.send(encoder.encode('pong'));
    await tick();
    expect(heard).toEqual(['ping']);
    expect(back).toEqual(['pong']);
  });

  it('hangs up when nothing is there to dial', async () => {
    const client = channelWhenDialled(Promise.resolve(undefined));
    const closed = new Promise<void>((resolve) => client.onClose(resolve));
    await closed;
    expect(client.closed).toBe(true);
  });

  it('closes the far end when the client hangs up', async () => {
    const [far, farServer] = createChannelPair();
    const client = channelWhenDialled(Promise.resolve(far));
    const closed = new Promise<void>((resolve) => farServer.onClose(resolve));
    await tick();
    client.close();
    await closed;
    expect(farServer.closed).toBe(true);
  });
});
