/**
 * The browser-safe source guard (`@seanhogg/builderforce-webcontainers/source-guard`): the one policy the launcher's Node
 * handler and a page host share. The launcher-side behaviour is covered in launcher/sourceRelay.test.ts; this file covers
 * what is specific to the shared core: no Node-only API, the optional signal, and forwarding `Accept` only.
 */
import { describe, expect, it } from 'vitest';
import { createSourceGuard, SOURCE_FETCH_DEFAULTS } from '../src/sourceGuard.js';

const HOST = 'hacker-news.firebaseio.com';
const URL_OK = `https://${HOST}/v0/topstories.json`;

function fakeFetch(body: BodyInit | null, init: ResponseInit = {}, seen: { url: string; init: RequestInit }[] = []): typeof fetch {
  return (async (url: string, requestInit: RequestInit) => {
    seen.push({ url, init: requestInit });
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' }, ...init });
  }) as unknown as typeof fetch;
}

describe('createSourceGuard', () => {
  it('keeps the launcher defaults: 2 MB and 10 s', () => {
    expect(SOURCE_FETCH_DEFAULTS).toEqual({ maxBytes: 2 * 1024 * 1024, timeoutMs: 10_000 });
  });

  it('works without a caller signal and forwards only the Accept header', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const guard = createSourceGuard({ allowedHosts: [HOST], fetchImpl: fakeFetch('[1]', {}, seen) });
    const answer = await guard({ url: URL_OK, headers: { accept: 'application/json', 'X-Custom': '1', Cookie: 'a=b' } });
    expect(answer).toEqual({ status: 200, body: '[1]', contentType: 'application/json' });
    expect(seen[0]!.init.headers).toEqual({ accept: 'application/json' });
  });

  it('regression: a multi-byte character split across chunks decodes intact, with no Buffer involved', async () => {
    const bytes = new TextEncoder().encode('héllo €');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 2)); // splits the two-byte "é"
        controller.enqueue(bytes.slice(2));
        controller.close();
      },
    });
    const guard = createSourceGuard({ allowedHosts: [HOST], fetchImpl: fakeFetch(stream) });
    await expect(guard({ url: URL_OK })).resolves.toMatchObject({ body: 'héllo €' });
  });

  it('regression: a caller signal that is already aborted stops the read', async () => {
    const seenAborted: boolean[] = [];
    const hangs = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        seenAborted.push(init.signal?.aborted === true);
        if (init.signal?.aborted) reject(new Error('aborted'));
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
    const caller = new AbortController();
    caller.abort();
    const guard = createSourceGuard({ allowedHosts: [HOST], fetchImpl: hangs });
    await expect(guard({ url: URL_OK }, caller.signal)).rejects.toThrow('aborted');
    expect(seenAborted).toEqual([true]);
  });

  it('stops at the caller signal', async () => {
    const hangs = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
    const caller = new AbortController();
    const guard = createSourceGuard({ allowedHosts: [HOST], fetchImpl: hangs });
    const pending = guard({ url: URL_OK }, caller.signal);
    caller.abort();
    await expect(pending).rejects.toThrow('aborted');
  });
});
