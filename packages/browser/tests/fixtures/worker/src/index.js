// A Worker exercising what the workers runtime provides: KV, R2, a Durable Object with
// storage and a hibernation WebSocket, a scheduled handler, vars and a Container class.
import { DurableObject } from 'cloudflare:workers';
import { Container } from '@cloudflare/containers';
import { greeting } from './greeting';

export class Counter extends DurableObject {
  async fetch(request) {
    if (request.headers.get('upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], ['room']);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    const count = ((await this.ctx.storage.get('count')) ?? 0) + 1;
    await this.ctx.storage.put('count', count);
    return Response.json({ count });
  }

  webSocketMessage(socket, message) {
    socket.send('echo:' + message);
  }
}

export class Sandbox extends Container {}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    switch (url.pathname) {
      case '/health':
        return Response.json({ status: 'ok' });
      case '/vars':
        return Response.json({ greeting: greeting(env), overridden: env.OVERRIDDEN, devVar: env.FROM_DEV_VARS, secretLength: env.JWT_SECRET?.length });
      case '/kv': {
        if (request.method === 'PUT') await env.KV.put('k', await request.text(), { expirationTtl: 60, metadata: { by: 'test' } });
        return Response.json({ value: await env.KV.get('k'), listed: (await env.KV.list({ prefix: 'k' })).keys.map((key) => key.name) });
      }
      case '/r2': {
        if (request.method === 'PUT') await env.BUCKET.put('docs/a.txt', await request.text(), { httpMetadata: { contentType: 'text/plain' } });
        const object = await env.BUCKET.get('docs/a.txt');
        return Response.json({ text: object ? await object.text() : null, listed: (await env.BUCKET.list({ prefix: 'docs/' })).objects.map((entry) => entry.key) });
      }
      case '/counter':
        return env.COUNTER.get(env.COUNTER.idFromName('main')).fetch(request);
      case '/counter-ws':
        return env.COUNTER.get(env.COUNTER.idFromName('main')).fetch(request);
      case '/sandbox':
        return env.SANDBOX.get(env.SANDBOX.idFromName('one')).fetch(request);
      case '/last-cron':
        return Response.json({ cron: await env.KV.get('last-cron') });
      default:
        return new Response('not found', { status: 404 });
    }
  },
  async scheduled(event, env) {
    await env.KV.put('last-cron', event.cron);
  },
};
