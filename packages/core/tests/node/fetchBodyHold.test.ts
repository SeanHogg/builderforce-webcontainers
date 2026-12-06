import { describe, expect, it } from 'vitest';
import { holdWhileReading } from '../../src/node/http/client.js';
import { exec, kernelWith, serve } from './helpers.js';

describe('fetch body read keeps the process alive', () => {
  it('regression: awaiting response.json() of a loopback response whose body arrives after its head does not let the process exit', async () => {
    const { kernel, kill } = await serve({
      'server.js': `
        const http = require('http');
        http.createServer((req, res) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          setTimeout(() => res.end(JSON.stringify({ ok: true })), 120);
        }).listen(3000);
      `,
      'client.js': `
        (async () => {
          for (let i = 0; i < 3; i++) {
            const res = await fetch('http://localhost:3000/');
            console.log(res.status, JSON.stringify(await res.json()));
          }
        })();
      `,
    });
    const { output, code } = await exec(kernel, 'node', ['client.js']);
    expect(output).toBe('200 {"ok":true}\n200 {"ok":true}\n200 {"ok":true}\n');
    expect(code).toBe(0);
    kill();
  });

  it('regression: awaiting response.json() of a network response whose body arrives after its head does not let the process exit', async () => {
    // The head is ready at once; the body only after a delay, as a database or API behind the network does.
    const slowBody = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            setTimeout(() => {
              controller.enqueue(new TextEncoder().encode('{"ok":true}'));
              controller.close();
            }, 150);
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const kernel = kernelWith(
      { 'client.js': `fetch('https://api.example.test/q').then((r) => r.json()).then((v) => console.log('got', JSON.stringify(v)));` },
      { fetch: async () => slowBody() },
    );
    const { output, code } = await exec(kernel, 'node', ['client.js']);
    expect(output).toBe('got {"ok":true}\n');
    expect(code).toBe(0);
  });

  it('regression: consuming a body with json()/text() holds the loop until the call settles, not only while a chunk is read', async () => {
    let holds = 0;
    const hold = () => {
      holds++;
      return () => {
        holds--;
      };
    };
    const wrapped = holdWhileReading(new Response('{"a":1}', { status: 201, headers: { 'x-k': 'v' } }), hold);
    expect(wrapped.status).toBe(201);
    expect(wrapped.headers.get('x-k')).toBe('v');
    const pending = wrapped.json();
    expect(holds).toBeGreaterThan(0); // held from the call itself
    expect(await pending).toEqual({ a: 1 });
    expect(holds).toBe(0);
    const text = holdWhileReading(new Response('abc'), hold).text();
    expect(holds).toBeGreaterThan(0);
    expect(await text).toBe('abc');
    expect(holds).toBe(0);
  });

  const counter = () => {
    const state = { holds: 0 };
    const hold = () => {
      state.holds++;
      return () => {
        state.holds--;
      };
    };
    return { state, hold };
  };

  it('regression: a network response keeps url, redirected and type, and they stay redefinable', () => {
    const { hold } = counter();
    const source = new Response('x');
    Object.defineProperties(source, { url: { value: 'https://a.test/p' }, redirected: { value: true }, type: { value: 'cors' } });
    const wrapped = holdWhileReading(source, hold);
    expect(wrapped.url).toBe('https://a.test/p');
    expect(wrapped.redirected).toBe(true);
    expect(wrapped.type).toBe('cors');
    Object.defineProperty(wrapped, 'url', { value: 'https://b.test/', configurable: true });
    expect(wrapped.url).toBe('https://b.test/');
    expect(holdWhileReading(new Response('x'), hold, 'http://localhost:3000/p').url).toBe('http://localhost:3000/p');
  });

  it('regression: clone().json() holds the loop like the original and keeps the response properties', async () => {
    const { state, hold } = counter();
    const source = new Response('{"a":1}');
    Object.defineProperty(source, 'url', { value: 'https://a.test/p' });
    const wrapped = holdWhileReading(source, hold);
    const clone = wrapped.clone();
    expect(clone.url).toBe('https://a.test/p');
    const pending = clone.json();
    expect(state.holds).toBeGreaterThan(0);
    expect(await pending).toEqual({ a: 1 });
    expect(state.holds).toBe(0);
    expect(await wrapped.json()).toEqual({ a: 1 });
    expect(state.holds).toBe(0);
  });

  it('regression: the hold is released when a read rejects (invalid JSON, body already used)', async () => {
    const { state, hold } = counter();
    const bad = holdWhileReading(new Response('not json'), hold);
    await expect(bad.json()).rejects.toThrow();
    expect(state.holds).toBe(0);
    const used = holdWhileReading(new Response('abc'), hold);
    await used.text();
    await expect(used.text()).rejects.toThrow();
    expect(state.holds).toBe(0);
  });
});
