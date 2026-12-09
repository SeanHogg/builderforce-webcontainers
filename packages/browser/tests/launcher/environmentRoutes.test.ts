/**
 * The environment channel's two routes through the page origin's router (`servePageOrigin`), with a fake request and
 * response: the launch token gates both, and both are 404 where the launcher has no channel.
 */
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { LAUNCH_PATHS, LAUNCH_TOKEN_HEADER } from '../../src/launcher/protocol.js';
import { createEnvironmentChannel, type EnvironmentChannel } from '../../src/launcher/server/environmentChannel.js';
import { servePageOrigin, type PageRouteContext } from '../../src/launcher/server/pageRoutes.js';

const TOKEN = 'launch-token-0123456789';

class FakeResponse extends EventEmitter {
  status = 0;
  body = '';
  writeHead(status: number): this {
    this.status = status;
    return this;
  }
  write(chunk: string): boolean {
    this.body += chunk;
    return true;
  }
  end(chunk?: unknown): void {
    if (typeof chunk === 'string') this.body += chunk;
    else if (Buffer.isBuffer(chunk)) this.body += chunk.toString('utf8');
    this.emit('close');
  }
}

function request(method: string, headers: Record<string, string>): IncomingMessage {
  const req = Readable.from([]) as unknown as IncomingMessage;
  (req as { method: string }).method = method;
  (req as { headers: Record<string, string> }).headers = headers;
  return req;
}

const channels: EnvironmentChannel[] = [];
afterEach(() => channels.splice(0).forEach((channel) => channel.close()));

async function call(method: string, path: string, options: { token?: string; environment?: boolean } = {}) {
  const channel = options.environment ? createEnvironmentChannel() : undefined;
  if (channel) channels.push(channel);
  const context = { token: TOKEN, environment: channel, streams: new Set<ServerResponse>() } as unknown as PageRouteContext;
  const res = new FakeResponse();
  const headers: Record<string, string> = {};
  if (options.token !== undefined) headers[LAUNCH_TOKEN_HEADER] = options.token;
  await servePageOrigin(request(method, headers), res as unknown as ServerResponse, new URL(path, 'https://localhost:1'), context);
  return { res, context, channel };
}

describe('environment routes', () => {
  it.each([
    ['POST', LAUNCH_PATHS.environment],
    ['GET', `${LAUNCH_PATHS.commands}?page=a`],
  ])('regression: %s %s answers 403 without the launch token, and 403 with a wrong one', async (method, path) => {
    expect((await call(method, path, { environment: true })).res.status).toBe(403);
    expect((await call(method, path, { environment: true, token: 'wrong-token-0123456789' })).res.status).toBe(403);
  });

  it.each([
    ['POST', LAUNCH_PATHS.environment],
    ['GET', `${LAUNCH_PATHS.commands}?page=a`],
  ])('regression: %s %s is a 404 where the launcher has no environment channel', async (method, path) => {
    expect((await call(method, path, { token: TOKEN })).res.status).toBe(404);
  });

  it('with the token and a channel, the command stream opens (and needs a page id)', async () => {
    const open = await call('GET', `${LAUNCH_PATHS.commands}?page=a`, { token: TOKEN, environment: true });
    expect(open.res.status).toBe(200);
    expect(open.res.body).toContain(': connected');
    // The channel keeps its own streams (the context's set is the change streams'): a command reaches this one.
    const sent = open.channel!.control.stopAll();
    expect(open.res.body).toContain('"kind":"stopAll"');
    sent.catch(() => undefined);
    expect((await call('GET', LAUNCH_PATHS.commands, { token: TOKEN, environment: true })).res.status).toBe(400);
  });

  it('the environment route answers 405 to a GET', async () => {
    expect((await call('GET', LAUNCH_PATHS.environment, { token: TOKEN, environment: true })).res.status).toBe(405);
  });
});
