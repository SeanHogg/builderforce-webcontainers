/**
 * The server half of the environment channel, driven with fake pages: frames in, commands out, acks back, ownership
 * between several pages. Requests and responses are small stand-ins holding exactly what the routes touch.
 */
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEnvironmentChannel, MAX_LOG_LINES, MAX_LOG_TEXT, MAX_SERVICES, parseEnvironmentPost, type EnvironmentChannel } from '../../src/launcher/server/environmentChannel.js';
import { MAX_ENVIRONMENT_BYTES, parseEnvironmentCommand } from '../../src/launcher/environmentProtocol.js';

const service = (id: string) => ({ id, type: 'application', role: 'backend', runtime: 'node', state: 'running', oneShot: false, finished: false, restarts: 0, dependsOn: [], waitingOn: [] });
const view = (name: string | null = 'p', services: unknown[] = []) => ({ id: 'p', name, environment: null, tier: null, services, edges: [], issues: [], freshness: { updatedAt: 1 } });
const frame = (pageId: string, seq: number, extra: Record<string, unknown> = {}) => ({ kind: 'frame', pageId, seq, view: view(), ...extra });

class FakeResponse extends EventEmitter {
  status = 0;
  writes: string[] = [];
  ended = false;
  writeHead(status: number): this {
    this.status = status;
    return this;
  }
  write(chunk: string): boolean {
    this.writes.push(chunk);
    return true;
  }
  end(chunk?: unknown): void {
    if (typeof chunk === 'string') this.writes.push(chunk);
    this.ended = true;
    this.emit('close');
  }
}

function request(method: string, body?: unknown): IncomingMessage {
  const chunk = body === undefined ? [] : [typeof body === 'string' || Buffer.isBuffer(body) ? Buffer.from(body) : Buffer.from(JSON.stringify(body))];
  const req = Readable.from(chunk) as unknown as IncomingMessage;
  (req as { method: string }).method = method;
  (req as { headers: object }).headers = {};
  return req;
}

const asResponse = (res: FakeResponse) => res as unknown as ServerResponse;

const open: EnvironmentChannel[] = [];
function channelOf(options?: Parameters<typeof createEnvironmentChannel>[0]): EnvironmentChannel {
  const channel = createEnvironmentChannel(options);
  open.push(channel);
  return channel;
}
afterEach(() => {
  vi.useRealTimers();
  for (const channel of open.splice(0)) channel.close();
});

/** A page connecting: its command stream. */
function connect(channel: EnvironmentChannel, pageId: string): FakeResponse {
  const stream = new FakeResponse();
  channel.serveCommands(request('GET'), asResponse(stream), pageId);
  return stream;
}

async function post(channel: EnvironmentChannel, body: unknown): Promise<FakeResponse> {
  const res = new FakeResponse();
  await channel.serveEnvironment(request('POST', body), asResponse(res));
  return res;
}

/** The commands a fake page stream received. */
const commandsOf = (stream: FakeResponse) => stream.writes.filter((w) => w.startsWith('data: ')).map((w) => JSON.parse(w.slice(6)) as { id: string; kind: string; serviceId?: string });

describe('environment channel (server)', () => {
  it('keeps the latest frame, scrubbed, and tells listeners; unsubscribing stops the calls', async () => {
    const channel = channelOf();
    connect(channel, 'a');
    const seen = vi.fn();
    const off = channel.control.onChange(seen);
    expect(channel.control.view()).toBeNull();
    const res = await post(channel, { ...frame('a', 1, { view: view('https://u:pw@host'), logs: [{ serviceId: 'web', source: 'output', text: 'Authorization: Bearer abc123' }] }) });
    expect(res.status).toBe(204);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(channel.control.view()?.name).not.toContain('pw');
    expect(channel.control.logs?.()[0]?.text).not.toContain('abc123');
    off();
    await post(channel, frame('a', 2));
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('regression: a frame at or below the last accepted seq is dropped', async () => {
    const channel = channelOf();
    connect(channel, 'a');
    await post(channel, frame('a', 5, { view: view('five') }));
    await post(channel, frame('a', 4, { view: view('four') }));
    await post(channel, frame('a', 5, { view: view('again') }));
    expect(channel.control.view()?.name).toBe('five');
    await post(channel, frame('a', 6, { view: view('six') }));
    expect(channel.control.view()?.name).toBe('six');
  });

  it('refuses a bad body, a wrong method, an oversized body and a missing page id; a closed channel answers 410', async () => {
    const channel = channelOf();
    expect((await post(channel, '{nope')).status).toBe(400);
    expect((await post(channel, { kind: 'frame', seq: 1, view: view() })).status).toBe(400);
    const wrong = new FakeResponse();
    await channel.serveEnvironment(request('GET'), asResponse(wrong));
    expect(wrong.status).toBe(405);
    expect((await post(channel, Buffer.alloc(MAX_ENVIRONMENT_BYTES + 1, 0x20))).status).toBe(413);
    const noPage = new FakeResponse();
    channel.serveCommands(request('GET'), asResponse(noPage), null);
    expect(noPage.status).toBe(400);
    channel.close();
    expect((await post(channel, frame('a', 1))).status).toBe(410);
    const late = new FakeResponse();
    channel.serveCommands(request('GET'), asResponse(late), 'a');
    expect(late.status).toBe(410);
  });

  it('sends a command to the page and resolves with its ok ack; a failed ack rejects with the reason', async () => {
    const channel = channelOf();
    const stream = connect(channel, 'a');
    const done = channel.control.restart('api');
    const [command] = commandsOf(stream);
    expect(command).toMatchObject({ kind: 'restart', serviceId: 'api' });
    await post(channel, { kind: 'ack', pageId: 'a', id: command!.id, ok: true });
    await expect(done).resolves.toBeUndefined();

    const failing = channel.control.stopAll();
    const second = commandsOf(stream)[1]!;
    expect(second).toEqual({ id: second.id, kind: 'stopAll' });
    await post(channel, { kind: 'ack', pageId: 'a', id: second.id, ok: false, reason: 'no such service' });
    await expect(failing).rejects.toThrow('no such service');
  });

  it('regression: when the owning page disconnects, waiting commands reject at once and the view clears', async () => {
    const channel = channelOf();
    const stream = connect(channel, 'a');
    await post(channel, frame('a', 1, { logs: [{ serviceId: 'web', source: 'output', text: 'hi' }] }));
    const seen = vi.fn();
    channel.control.onChange(seen);
    const waiting = channel.control.restart('web');
    const outcome = expect(waiting).rejects.toThrow('The launcher page disconnected.');
    stream.end();
    await outcome;
    expect(channel.control.view()).toBeNull();
    expect(channel.control.logs?.()).toEqual([]);
    expect(seen).toHaveBeenCalledTimes(1);
    await expect(channel.control.restart('web')).rejects.toThrow('not connected');
  });

  it('regression: the newest page owns the channel; another page\'s frames and acks are ignored', async () => {
    const channel = channelOf();
    const older = connect(channel, 'old');
    await post(channel, frame('old', 1, { view: view('old view') }));
    const newer = connect(channel, 'new');
    expect(channel.control.view()).toBeNull();

    const waiting = channel.control.restart('web');
    expect(commandsOf(older)).toEqual([]);
    const [command] = commandsOf(newer);
    expect(command).toMatchObject({ kind: 'restart' });
    // The older page cannot ack, nor speak for the environment.
    await post(channel, { kind: 'ack', pageId: 'old', id: command!.id, ok: true });
    await post(channel, frame('old', 9, { view: view('stale') }));
    expect(channel.control.view()).toBeNull();
    await post(channel, { kind: 'ack', pageId: 'new', id: command!.id, ok: true });
    await expect(waiting).resolves.toBeUndefined();

    // The newest page's frame is the view; when it leaves, the older one owns the channel again (its seq counts afresh).
    await post(channel, frame('new', 3, { view: view('new view') }));
    expect(channel.control.view()?.name).toBe('new view');
    newer.end();
    expect(channel.control.view()).toBeNull();
    await post(channel, frame('old', 1, { view: view('old again') }));
    expect(channel.control.view()?.name).toBe('old again');
    const toOlder = channel.control.stopAll();
    expect(commandsOf(older)).toHaveLength(1);
    toOlder.catch(() => undefined);
  });

  it('a page that reconnects keeps its view and its waiting commands', async () => {
    const channel = channelOf();
    connect(channel, 'a');
    await post(channel, frame('a', 1, { view: view('kept') }));
    const waiting = channel.control.restart('web');
    const again = connect(channel, 'a');
    expect(channel.control.view()?.name).toBe('kept');
    const [command] = commandsOf(connect(channel, 'a'));
    expect(command).toBeUndefined();
    expect(again.ended).toBe(false);
    waiting.catch(() => undefined);
  });

  it('regression: a command for a stopped launcher rejects, and one waiting is rejected on close; listeners are dropped', async () => {
    const channel = channelOf();
    const stream = connect(channel, 'a');
    const seen = vi.fn();
    channel.control.onChange(seen);
    const waiting = channel.control.startService('web');
    channel.close();
    await expect(waiting).rejects.toThrow('stopped');
    await expect(channel.control.stopService('web')).rejects.toThrow('stopped');
    expect(stream.ended).toBe(true);
    expect(seen).not.toHaveBeenCalled();
  });

  it('regression: a command with no page connected rejects at once', async () => {
    await expect(channelOf().control.restart('web')).rejects.toThrow('not connected');
  });

  it('regression: a page that never acks times out with an error', async () => {
    vi.useFakeTimers();
    const channel = channelOf({ commandTimeoutMs: 5_000 });
    connect(channel, 'a');
    const outcome = expect(channel.control.restart('web')).rejects.toThrow('did not answer');
    await vi.advanceTimersByTimeAsync(5_001);
    await outcome;
  });
});

describe('parseEnvironmentPost', () => {
  const parse = (value: unknown) => parseEnvironmentPost(JSON.parse(JSON.stringify(value)));

  it('regression: keeps at most 500 log lines (the newest) and truncates each text to 4096', () => {
    const logs = Array.from({ length: MAX_LOG_LINES + 10 }, (_, i) => ({ serviceId: 'web', source: 'output', text: i === MAX_LOG_LINES + 9 ? 'x'.repeat(MAX_LOG_TEXT + 50) : `line ${i}` }));
    const post = parse(frame('a', 1, { logs }));
    expect(post?.kind === 'frame' && post.logs).toHaveLength(MAX_LOG_LINES);
    if (post?.kind !== 'frame') throw new Error('frame expected');
    expect(post.logs![0]!.text).toBe('line 10');
    expect(post.logs![MAX_LOG_LINES - 1]!.text).toHaveLength(MAX_LOG_TEXT);
  });

  it('regression: drops a malformed service, caps the services and scrubs keys', () => {
    const services = [service('ok'), { id: 'no-state' }, 'junk', ...Array.from({ length: MAX_SERVICES + 20 }, (_, i) => service(`s${i}`))];
    const post = parse(frame('a', 1, { view: view('p', services) }));
    if (post?.kind !== 'frame') throw new Error('frame expected');
    expect(post.view.services).toHaveLength(MAX_SERVICES);
    expect(post.view.services[0]!.id).toBe('ok');
    const keyed = parse(frame('a', 1, { view: { ...view(), extra: { 'https://u:secret@h/x': 1 } } }));
    expect(JSON.stringify(keyed)).not.toContain('secret');
  });

  it('refuses a post with no page id, no seq, or a bad view', () => {
    expect(parseEnvironmentPost({ kind: 'frame', seq: 1, view: view() })).toBeNull();
    expect(parseEnvironmentPost({ kind: 'frame', pageId: 'a', view: view() })).toBeNull();
    expect(parseEnvironmentPost({ kind: 'frame', pageId: 'a', seq: 1, view: { id: 1 } })).toBeNull();
    expect(parseEnvironmentPost({ kind: 'ack', pageId: 'a', id: 'x', ok: 'yes' })).toBeNull();
  });
});

describe('parseEnvironmentCommand', () => {
  it('accepts the four commands and nothing else', () => {
    expect(parseEnvironmentCommand({ id: '1', kind: 'stopAll' })).toEqual({ id: '1', kind: 'stopAll' });
    expect(parseEnvironmentCommand({ id: '1', kind: 'restart', serviceId: 'a' })).toEqual({ id: '1', kind: 'restart', serviceId: 'a' });
    expect(parseEnvironmentCommand({ id: '1', kind: 'restart' })).toBeNull();
    expect(parseEnvironmentCommand({ id: '1', kind: 'format' })).toBeNull();
    expect(parseEnvironmentCommand(null)).toBeNull();
  });
});
