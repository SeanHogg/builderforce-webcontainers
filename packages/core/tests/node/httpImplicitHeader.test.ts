import { describe, expect, it } from 'vitest';
import { serve } from './helpers.js';

/**
 * What the `compression` middleware (which Next.js runs on its dev server) does to a response: `on-headers` replaces
 * `res.writeHead` with a wrapper that runs a hook first, and `res.on` holds `drain` listeners back until that hook
 * has run (it decides whether the body is compressed, then hands the held listeners to the response).
 */
const MIDDLEWARE = `
  function useCompressionLikeMiddleware(res) {
    let held = [];
    const on = res.on;
    res.on = function (type, listener) {
      if (held && type === 'drain') { held.push(listener); return this; }
      return on.call(this, type, listener);
    };
    const writeHead = res.writeHead;
    res.writeHead = function (...args) {
      const release = held; held = null;
      for (const listener of release) on.call(res, 'drain', listener);
      console.log('hook ran');
      return writeHead.apply(this, args);
    };
  }
`;

const hooksRun = (log: string) => log.split('hook ran').length - 1;
const body = (response: { body: Uint8Array } | undefined) => new TextDecoder().decode(response?.body);

describe('implicit response head', () => {
  it('regression: flushHeaders() and a first write() go through a writeHead that middleware replaced, so held-back drain listeners reach the response (Next 15 `next dev` never answered)', async () => {
    const { kernel, output, kill } = await serve({
      'server.js': `
        const http = require('http');
        ${MIDDLEWARE}
        http.createServer(async (req, res) => {
          useCompressionLikeMiddleware(res);
          let drained = null;
          res.on('drain', () => drained && drained());
          res.flushHeaders();
          for (let i = 0; i < 4; i++) {
            const ok = res.write(Buffer.alloc(20000, 'a'));
            if (!ok) await new Promise((resolve) => (drained = resolve));
          }
          res.end('done');
        }).listen(3000);
      `,
    });
    const whole = await Promise.race([kernel.request(3000, { url: '/' }), new Promise<undefined>((resolve) => setTimeout(resolve, 3000))]);
    expect(whole?.status).toBe(200);
    expect(whole?.body.length).toBe(80004);
    expect(body(whole).endsWith('done')).toBe(true);
    kill();
    expect(hooksRun(await output)).toBe(1);
  });

  it('the first write() sends the head through the replaced writeHead, once', async () => {
    const { kernel, output, kill } = await serve({
      'server.js': `
        const http = require('http');
        ${MIDDLEWARE}
        http.createServer((req, res) => {
          useCompressionLikeMiddleware(res);
          res.statusCode = 201;
          res.write('a');
          res.write('b');
          res.end('c');
        }).listen(3000);
      `,
    });
    const whole = await kernel.request(3000, { url: '/' });
    expect(whole?.status).toBe(201);
    expect(body(whole)).toBe('abc');
    kill();
    expect(hooksRun(await output)).toBe(1);
  });

  it('end() with no body sends the head through the replaced writeHead, and an explicit writeHead is not run twice', async () => {
    const { kernel, output, kill } = await serve({
      'server.js': `
        const http = require('http');
        ${MIDDLEWARE}
        http.createServer((req, res) => {
          useCompressionLikeMiddleware(res);
          if (req.url === '/explicit') { res.writeHead(202, { 'x-a': '1' }); res.write('x'); }
          res.end();
        }).listen(3000);
      `,
    });
    expect((await kernel.request(3000, { url: '/' }))?.status).toBe(200);
    const explicit = await kernel.request(3000, { url: '/explicit' });
    expect(explicit?.status).toBe(202);
    expect(explicit?.headers['x-a']).toBe('1');
    kill();
    expect(hooksRun(await output)).toBe(2);
  });
});
