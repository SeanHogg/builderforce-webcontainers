/**
 * Bridge: the REAL `@mlc-ai/web-llm` package -> our `WebLlmModule` port.
 *
 * Assumed public API of the library, nothing else is touched:
 *   - `CreateMLCEngine(modelId: string, engineConfig?)` -> `MLCEngine`. WebLLM
 *     downloads and caches the weights itself from its model list, so the
 *     weights bytes the client hands the worker are NOT used: `ModelRef.id`
 *     must be a WebLLM model id (e.g. `Llama-3.2-1B-Instruct-q4f16_1-MLC`).
 *   - `engine.chat.completions.create({ messages, stream: true, max_tokens,
 *        temperature })` -> async iterable of chunks whose text is
 *     `chunk.choices[0].delta.content`. WebLLM applies the model's own chat
 *     template, so the bridge sends `options.messages` and only falls back to
 *     the rendered prompt as one user message.
 *   - `engine.interruptGenerate()` stops a stream; `engine.unload()` frees the model.
 */

import type { WebLlmModel, WebLlmModule } from '../backends/webllm.js';

interface ChatChunk {
  choices?: Array<{ delta?: { content?: string | null } }>;
}

interface MlcEngine {
  chat: { completions: { create(request: Record<string, unknown>): Promise<AsyncIterable<ChatChunk>> } };
  interruptGenerate(): void;
  unload(): Promise<void>;
}

type CreateEngine = (modelId: string, config?: Record<string, unknown>) => Promise<MlcEngine>;

/** Turn the imported `@mlc-ai/web-llm` namespace into the adapter's module port. */
export function bridgeWebLlm(namespace: unknown): WebLlmModule {
  const ns = namespace as { CreateMLCEngine?: CreateEngine; default?: { CreateMLCEngine?: CreateEngine } } | null;
  const create = ns?.CreateMLCEngine ?? ns?.default?.CreateMLCEngine;
  if (typeof create !== 'function') {
    throw new Error('web-llm module does not export `CreateMLCEngine`');
  }
  return {
    async init() {
      /* the engine is created per model in loadModel */
    },
    async loadModel(modelId): Promise<WebLlmModel> {
      const engine = await create(modelId);
      return {
        generate(prompt, options) {
          return (async function* () {
            const onAbort = () => engine.interruptGenerate();
            options.signal?.addEventListener('abort', onAbort, { once: true });
            try {
              if (options.signal?.aborted) return;
              const chunks = await engine.chat.completions.create({
                messages: options.messages ?? [{ role: 'user', content: prompt }],
                stream: true,
                max_tokens: options.maxTokens,
                temperature: options.temperature,
              });
              for await (const chunk of chunks) {
                const text = chunk.choices?.[0]?.delta?.content;
                if (text) yield text;
                if (options.signal?.aborted) return;
              }
            } finally {
              options.signal?.removeEventListener('abort', onAbort);
            }
          })();
        },
        release: () => engine.unload(),
      };
    },
  };
}
