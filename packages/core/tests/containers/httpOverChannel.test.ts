import { describe, expect, it } from 'vitest';
import { createChannelPair, readBody, requestOverChannel } from '../../src/system/index.js';

const text = new TextEncoder();
const request = { method: 'GET', url: '/a?b=1', headers: { 'X-A': 'b', Connection: 'upgrade' }, body: null };

async function exchange(reply: string[], sent = request) {
  const [client, server] = createChannelPair();
  let received = '';
  server.onData((bytes) => {
    received += new TextDecoder().decode(bytes);
    if (!received.endsWith('\r\n\r\n')) return;
    for (const part of reply) server.send(text.encode(part));
    server.close();
  });
  const response = await requestOverChannel(client, sent);
  return { received, response, body: () => readBody(response.body).then((bytes) => new TextDecoder().decode(bytes)) };
}

describe('requestOverChannel', () => {
  it('sends one closed request and reads a body by length', async () => {
    const { received, response, body } = await exchange(['HTTP/1.1 200 OK\r\nContent-Length: 5\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\n\r\nhel', 'lo']);
    expect(received).toBe('GET /a?b=1 HTTP/1.1\r\nHost: localhost\r\nX-A: b\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n');
    expect(response).toMatchObject({ status: 200, headers: { 'set-cookie': ['a=1', 'b=2'] } });
    expect(await body()).toBe('hello');
  });
  it('joins chunks split anywhere', async () => {
    const reply = 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n6;x=y\r\n world\r\n0\r\n\r\n';
    expect(await (await exchange([...reply])).body()).toBe('hello world');
  });
  it('reads to the end of the connection without a length', async () => expect(await (await exchange(['HTTP/1.0 200 OK\r\n\r\nall', ' of it'])).body()).toBe('all of it'));
  it('fails a body cut short', async () => await expect((await exchange(['HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nhel'])).body()).rejects.toThrow('before the response was complete'));
  it('answers 502 when the server says nothing', async () => expect((await exchange([])).response.status).toBe(502));
  it('drops a header that would add a line', async () => {
    const { received } = await exchange(['HTTP/1.1 204 No Content\r\n\r\n'], { ...request, headers: { 'X-A': 'b\r\nEvil: 1' } as never });
    expect(received).not.toContain('Evil');
  });
});
