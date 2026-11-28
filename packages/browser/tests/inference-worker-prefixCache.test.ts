/**
 * Item 32: the worker wraps the selected backend with `withPrefixCache` only
 * when the client asks (`prefixCache`), and reuse shows in the generation stats.
 */

import { describe, expect, it } from 'vitest';
import { createInferenceClient, type InferenceWorkerLike } from '../src/inference/client.js';
import { startInferenceWorkerHost } from '../src/inference/worker.js';
import { createMockBackend } from '../src/inference/backends/mock.js';
import type { ChatMessage, ModelRef } from '../src/inference/types.js';

function workerLikeFromPort(port: MessagePort): InferenceWorkerLike {
  const w = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onerror: null as ((event: { message?: string }) => void) | null,
    postMessage: (data: unknown, _transfer?: Transferable[]) => port.postMessage(data),
    terminate: () => port.close(),
  };
  port.onmessage = (event) => w.onmessage?.({ data: event.data });
  return w;
}

function wirePair() {
  const channel = new MessageChannel();
  startInferenceWorkerHost(
    {
      postMessage: (message) => channel.port1.postMessage(message),
      addEventListener: (_t, listener) => {
        channel.port1.onmessage = (e) => (listener as (event: { data: unknown }) => void)({ data: e.data });
      },
      removeEventListener: () => {},
    },
    { backends: [createMockBackend({ msPerToken: 0 })] },
  );
  return workerLikeFromPort(channel.port2);
}

const ref: ModelRef = { id: 'builderforce/tiny-instruct-q4', paramsB: 1.1, quantization: 'q4' };
const messages: ChatMessage[] = [{ role: 'user', content: 'a repeated prompt' }];
const weights = async () => new TextEncoder().encode('weights').buffer as ArrayBuffer;

function memoryCache() {
  const map = new Map<string, ArrayBuffer>();
  return {
    get: async (id: string) =>
      map.has(id)
        ? { id, quantization: 'q4' as const, paramsB: 1, bytes: map.get(id)!, size: map.get(id)!.byteLength, storedAt: 0 }
        : undefined,
    put: async (id: string, entry: { bytes: ArrayBuffer }) => void map.set(id, entry.bytes.slice(0)),
    has: async (id: string) => map.has(id),
    delete: async (id: string) => void map.delete(id),
    keys: async () => [...map.keys()],
  };
}

async function twice(prefixCache: boolean | undefined) {
  const client = createInferenceClient({ createWorker: wirePair, cache: memoryCache(), fetchModel: weights, prefixCache });
  await client.load(ref);
  const tokens: string[][] = [];
  const stats = [];
  for (let i = 0; i < 2; i++) {
    const gen = client.generate(messages, { maxTokens: 4 });
    const out: string[] = [];
    for await (const { token } of gen) out.push(token);
    tokens.push(out);
    stats.push(await gen.stats);
  }
  await client.dispose();
  return { tokens, stats };
}

describe('worker prefix cache (opt-in)', () => {
  it('regression: prefixCache true reports reuse on the repeated prompt, tokens unchanged', async () => {
    const on = await twice(true);
    const off = await twice(undefined);
    expect(on.stats[0]!.prefixTokensReused).toBe(0);
    expect(on.stats[1]!.prefixTokensReused).toBeGreaterThan(0);
    expect(on.tokens).toEqual(off.tokens);
  });

  it('regression: without prefixCache nothing is wrapped and no reuse field is reported', async () => {
    const off = await twice(undefined);
    expect(off.stats[1]!.prefixTokensReused).toBeUndefined();
  });
});
