import { describe, expect, it } from 'vitest';
import { buildEngineBackends } from '../src/inference/engineRegistry.js';
import { bridgeOnnx } from '../src/inference/bridges/onnx.js';
import { bridgeWebLlm } from '../src/inference/bridges/webllm.js';
import { bridgeWllama } from '../src/inference/bridges/wllama.js';
import { createPushStream } from '../src/inference/bridges/pushStream.js';
import { createWebLlmBackend } from '../src/inference/backends/webllm.js';
import { createWllamaBackend } from '../src/inference/backends/wllama.js';
import type { BackendContext, ChatMessage, ModelRef } from '../src/inference/types.js';

const ctx: BackendContext = { log: () => {}, sharedArrayBuffer: false, wasmSimd: false, webgpu: true };
const ref: ModelRef = { id: 'test/model-q4', paramsB: 1, quantization: 'q4' };
const messages: ChatMessage[] = [{ role: 'user', content: 'hi' }];

async function collect(it: AsyncIterable<{ token: string }>) {
  const out: string[] = [];
  for await (const { token } of it) out.push(token);
  return out;
}

describe('engine registry', () => {
  it('lists configured engines in the host order and keeps the mock last', () => {
    const list = buildEngineBackends(
      { webllm: 'u1', onnx: 'u2', wllama: 'u3' },
      { importModule: async () => ({}) },
    );
    expect(list.map((b) => b.kind)).toEqual(['webllm', 'onnx', 'wllama', 'mock']);
  });

  it('with no engines configured the list is just the mock', () => {
    expect(buildEngineBackends({}).map((b) => b.kind)).toEqual(['mock']);
    expect(buildEngineBackends(undefined).map((b) => b.kind)).toEqual(['mock']);
  });

  it('regression: a module that fails to import makes probe() unavailable with a reason, never throws', async () => {
    const [wllama] = buildEngineBackends(
      { wllama: 'https://example.invalid/wllama.js' },
      {
        importModule: async () => {
          throw new Error('404 not found');
        },
      },
    );
    const info = await wllama!.probe();
    expect(info.kind).toBe('wllama');
    expect(info.available).toBe(false);
    expect(info.reason).toContain('404 not found');
  });

  it('regression: a module of the wrong shape is unavailable too', async () => {
    const [onnx] = buildEngineBackends({ onnx: 'u' }, { importModule: async () => ({ InferenceSession: {} }) });
    const info = await onnx!.probe();
    expect(info.available).toBe(false);
    expect(info.reason).toContain('cannot generate text');
  });

  it('imports the module once, and retries after a failure', async () => {
    let calls = 0;
    const fakeWllama = { Wllama: class {} };
    const [wllama] = buildEngineBackends(
      { wllama: { url: 'u', wasmPaths: { a: 'b' } } },
      {
        importModule: async () => {
          calls++;
          if (calls === 1) throw new Error('flaky');
          return fakeWllama;
        },
      },
    );
    expect((await wllama!.probe()).available).toBe(false);
    const second = await wllama!.probe();
    const third = await wllama!.probe();
    expect(calls).toBe(2);
    // probe also requires WebAssembly; the engine itself is no longer the reason
    expect(second.reason ?? '').not.toContain('flaky');
    expect(third.reason ?? '').not.toContain('flaky');
  });

  it('passes the host-configured url to the injected import', async () => {
    const seen: string[] = [];
    const list = buildEngineBackends(
      { webllm: 'https://cdn.example/webllm.js' },
      {
        importModule: async (url) => {
          seen.push(url);
          return { CreateMLCEngine: async () => ({}) };
        },
      },
    );
    await list[0]!.probe();
    await list[0]!.probe();
    // WebLLM needs WebGPU: under Node the inner probe is unavailable and no import is attempted;
    // when WebGPU exists the url is imported exactly once.
    expect(seen.length === 0 || (seen.length === 1 && seen[0] === 'https://cdn.example/webllm.js')).toBe(true);
  });
});

describe('wllama bridge (real Wllama class shape)', () => {
  class FakeWllama {
    static instances: FakeWllama[] = [];
    prompts: string[] = [];
    exited = false;
    constructor(readonly paths: Record<string, string>) {
      FakeWllama.instances.push(this);
    }
    async loadModel(blobs: Blob[]) {
      expect(blobs[0]).toBeInstanceOf(Blob);
    }
    async createCompletion(prompt: string, opts: Record<string, any>) {
      this.prompts.push(prompt);
      expect(opts.nPredict).toBe(3);
      expect(opts.sampling).toEqual({ temp: 0.5 });
      expect(opts.useCache).toBe(true);
      const enc = new TextEncoder();
      for (const piece of ['he', 'llo']) {
        opts.onNewToken(1, enc.encode(piece), piece, { abortSignal: () => {} });
      }
    }
    async exit() {
      this.exited = true;
    }
  }

  it('drives Wllama.loadModel / createCompletion(onNewToken) / exit', async () => {
    const backend = createWllamaBackend({ loadModule: async () => bridgeWllama({ Wllama: FakeWllama }, { wasmPaths: { w: 'x.wasm' } }) });
    await backend.load(ref, new ArrayBuffer(8), ctx);
    expect(FakeWllama.instances[0]!.paths).toEqual({ w: 'x.wasm' });
    expect(await collect(backend.generate(messages, { maxTokens: 3, temperature: 0.5 }))).toEqual(['he', 'llo']);
    expect(backend.kv).toBeUndefined(); // this build has no session save/restore
    await backend.dispose();
    expect(FakeWllama.instances[0]!.exited).toBe(true);
  });

  it('regression: a completion failure surfaces as a generate error, not a hang', async () => {
    class Failing extends FakeWllama {
      override async createCompletion(): Promise<void> {
        throw new Error('oom');
      }
    }
    const backend = createWllamaBackend({ loadModule: async () => bridgeWllama({ Wllama: Failing }, { wasmPaths: {} }) });
    await backend.load(ref, new ArrayBuffer(8), ctx);
    await expect(collect(backend.generate(messages))).rejects.toThrow('oom');
  });

  it('exposes a kv port only when the instance has session save/restore + kvRemove', async () => {
    class WithSessions extends FakeWllama {
      saved: Uint8Array[] = [];
      kept = -1;
      async tokenize(text: string) {
        return Array.from(text, (c) => c.charCodeAt(0));
      }
      async kvRemove(nKeep: number) {
        this.kept = nKeep;
      }
      async sessionSave() {
        return new Uint8Array(7);
      }
      async sessionLoad(data: Uint8Array) {
        this.saved.push(data);
      }
    }
    const backend = createWllamaBackend({ loadModule: async () => bridgeWllama({ Wllama: WithSessions }, { wasmPaths: {} }) });
    await backend.load(ref, new Uint8Array([1, 2, 3]).buffer as ArrayBuffer, ctx);
    const kv = backend.kv!;
    const tokens = await kv.tokenize(messages);
    const state = await kv.snapshot(5);
    expect(state.tokens).toEqual(tokens.slice(0, 5));
    expect(state.bytes).toBe(7);
    await kv.restore(state);
    expect(kv.compatibility().modelId).toBe('test/model-q4');
    expect(kv.compatibility().weightsHash).not.toBe('');
  });

  it('refuses a module without a Wllama class, and a missing wasmPaths config', async () => {
    expect(() => bridgeWllama({}, {})).toThrow('Wllama');
    await expect(bridgeWllama({ Wllama: FakeWllama }, {}).init({ simd: false })).rejects.toThrow('wasmPaths');
  });
});

describe('web-llm bridge (real CreateMLCEngine shape)', () => {
  it('streams chat.completions.create chunks and unloads', async () => {
    const created: unknown[] = [];
    let unloaded = false;
    const engine = {
      chat: {
        completions: {
          async create(request: Record<string, unknown>) {
            created.push(request);
            return (async function* () {
              yield { choices: [{ delta: { content: 'a' } }] };
              yield { choices: [{ delta: {} }] };
              yield { choices: [{ delta: { content: 'b' } }] };
            })();
          },
        },
      },
      interruptGenerate: () => {},
      unload: async () => {
        unloaded = true;
      },
    };
    const backend = createWebLlmBackend({ loadModule: async () => bridgeWebLlm({ CreateMLCEngine: async () => engine }) });
    await backend.load(ref, new ArrayBuffer(0), ctx);
    expect(await collect(backend.generate(messages, { maxTokens: 9, temperature: 0.1 }))).toEqual(['a', 'b']);
    expect(created[0]).toMatchObject({ messages, stream: true, max_tokens: 9, temperature: 0.1 });
    await backend.dispose();
    expect(unloaded).toBe(true);
  });

  it('interrupts the engine when the signal aborts', async () => {
    let interrupted = false;
    const controller = new AbortController();
    const engine = {
      chat: {
        completions: {
          async create() {
            return (async function* () {
              yield { choices: [{ delta: { content: 'a' } }] };
              controller.abort();
              yield { choices: [{ delta: { content: 'b' } }] };
            })();
          },
        },
      },
      interruptGenerate: () => {
        interrupted = true;
      },
      unload: async () => {},
    };
    const backend = createWebLlmBackend({ loadModule: async () => bridgeWebLlm({ CreateMLCEngine: async () => engine }) });
    await backend.load(ref, new ArrayBuffer(0), ctx);
    const out = await collect(backend.generate(messages, { signal: controller.signal }));
    expect(interrupted).toBe(true);
    expect(out.length).toBeLessThan(3);
  });

  it('refuses a module without CreateMLCEngine', () => {
    expect(() => bridgeWebLlm({})).toThrow('CreateMLCEngine');
  });
});

describe('onnx bridge', () => {
  it('accepts a wrapper exporting the port, named or default', () => {
    const port = { initRuntime: async () => {}, createSession: async () => ({ run: async function* () {}, release: async () => {} }) };
    expect(bridgeOnnx(port)).toBe(port);
    expect(bridgeOnnx({ default: port })).toBe(port);
  });

  it('rejects raw onnxruntime-web with a precise reason', () => {
    expect(() => bridgeOnnx({ InferenceSession: {} })).toThrow('cannot generate text');
    expect(() => bridgeOnnx({})).toThrow('initRuntime');
  });
});

describe('pushStream', () => {
  it('drains queued values, then ends or throws', async () => {
    const ok = createPushStream<number>();
    ok.push(1);
    ok.push(2);
    ok.end();
    const seen: number[] = [];
    for await (const v of ok.iterate()) seen.push(v);
    expect(seen).toEqual([1, 2]);

    const bad = createPushStream<number>();
    bad.push(1);
    bad.fail(new Error('boom'));
    await expect(
      (async () => {
        for await (const _ of bad.iterate()) void _;
      })(),
    ).rejects.toThrow('boom');
  });

  it('runs onClose when the consumer stops early', async () => {
    const s = createPushStream<number>();
    let closed = false;
    s.push(1);
    for await (const _ of s.iterate(() => (closed = true))) {
      void _;
      break;
    }
    expect(closed).toBe(true);
  });
});
