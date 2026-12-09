/** `LaunchClient.postEnvironment` / `followCommands` and the shared `readServerEvents`, against a fake `fetch`. */
import { describe, expect, it, vi } from 'vitest';
import { createLaunchClient, readServerEvents, type FetchLike } from '../../src/launcher/page/launchConfig.js';
import { LAUNCH_PATHS, LAUNCH_TOKEN_HEADER } from '../../src/launcher/protocol.js';
import type { EnvironmentCommand } from '../../src/launcher/environmentProtocol.js';

const TOKEN = 'launch-token-0123456789';

/** An event-stream response whose body arrives in the given chunks. */
function sse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status });
}

const ack = { kind: 'ack' as const, pageId: 'p1', id: 'c1', ok: true };

describe('postEnvironment', () => {
  it('posts the JSON with the launch token', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => new Response(null, { status: 204 }));
    await createLaunchClient(TOKEN, fetchImpl).postEnvironment(ack);
    const [path, init] = fetchImpl.mock.calls[0]!;
    expect(path).toBe(LAUNCH_PATHS.environment);
    expect(init).toMatchObject({ method: 'POST', headers: { [LAUNCH_TOKEN_HEADER]: TOKEN, 'Content-Type': 'application/json' } });
    expect(JSON.parse(init!.body!)).toEqual(ack);
  });

  it('rejects on a non-OK status', async () => {
    const client = createLaunchClient(TOKEN, async () => new Response('no', { status: 410 }));
    await expect(client.postEnvironment(ack)).rejects.toThrow('410');
  });
});

describe('followCommands', () => {
  it('opens the stream with the page id and token, parses commands split across chunks, and calls onOpen', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => sse([': connected\n\ndata: {"id":"1","kind":"restart","ser', 'viceId":"api"}\n\ndata: {"id":"2","kind":"stopAll"}\n\n']));
    const seen: EnvironmentCommand[] = [];
    const onOpen = vi.fn();
    await createLaunchClient(TOKEN, fetchImpl).followCommands('page 1', (command) => void seen.push(command), new AbortController().signal, { onOpen });
    expect(fetchImpl.mock.calls[0]![0]).toBe(`${LAUNCH_PATHS.commands}?page=page%201`);
    expect(fetchImpl.mock.calls[0]![1]!.headers).toMatchObject({ [LAUNCH_TOKEN_HEADER]: TOKEN });
    expect(seen).toEqual([{ id: '1', kind: 'restart', serviceId: 'api' }, { id: '2', kind: 'stopAll' }]);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('ignores non-JSON and unknown commands (reporting them as unreadable) and keeps reading', async () => {
    const fetchImpl = async () => sse(['data: not json\n\ndata: {"id":"1","kind":"format"}\n\ndata: {"id":"2","kind":"stopService","serviceId":"web"}\n\n']);
    const seen: EnvironmentCommand[] = [];
    const unreadable: string[] = [];
    await createLaunchClient(TOKEN, fetchImpl).followCommands('p', (command) => void seen.push(command), new AbortController().signal, { onUnreadable: (data) => void unreadable.push(data) });
    expect(seen).toEqual([{ id: '2', kind: 'stopService', serviceId: 'web' }]);
    expect(unreadable).toEqual(['not json', '{"id":"1","kind":"format"}']);
  });

  it('rejects on a non-OK status, so the caller can reconnect', async () => {
    const client = createLaunchClient(TOKEN, async () => sse([], 403));
    await expect(client.followCommands('p', () => undefined, new AbortController().signal)).rejects.toThrow('403');
  });

  it('resolves when the stream ends, so the caller can reconnect', async () => {
    const client = createLaunchClient(TOKEN, async () => sse([': connected\n\n']));
    await expect(client.followCommands('p', () => undefined, new AbortController().signal)).resolves.toBeUndefined();
  });
});

describe('readServerEvents', () => {
  it('reads named events and a throw from the handler ends the read', async () => {
    const seen: string[] = [];
    await readServerEvents(sse(['event: error\ndata: {"message":"x"}\n\ndata: 2\n\n']), (event) => void seen.push(`${event.event}:${event.data}`));
    expect(seen).toEqual(['error:{"message":"x"}', 'message:2']);
    await expect(
      readServerEvents(sse(['data: 1\n\ndata: 2\n\n']), () => {
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
  });
});
