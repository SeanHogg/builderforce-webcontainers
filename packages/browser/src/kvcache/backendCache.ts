/**
 * Prefix-cache decorator: real KV reuse in front of `InferenceBackend.generate`.
 *
 * On generate it tokenizes the prompt with the backend's own tokenizer, finds
 * the longest EXACT stored prefix under the backend's compatibility key
 * (model id, weights hash, tokenizer, positional config, attention config:
 * `compatibility.ts`), restores that KV state, lets the backend decode only the
 * rest, and stores the new prompt state (`prefixStore.ts`: LRU byte bound +
 * radix index). A state under a different compatibility key is unreachable, so
 * a mismatch can never restore. A backend without a `kv` port, or a failure in
 * the cache path, degrades to a plain pass-through: caching can slow nothing
 * down and can never change the generated tokens. Failures are reported
 * through `report`, not swallowed.
 */

import type { ChatMessage, GenerateOptions, InferenceBackend, InferenceToken } from '../inference/types.js';
import { encodeCompatibilityKey } from './compatibility.js';
import type { PrefixStore } from './prefixStore.js';

export interface PrefixCacheOptions {
  store: PrefixStore;
  /** Where cache-path failures are reported (the worker passes its log channel). */
  report?: (message: string) => void;
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function withPrefixCache(backend: InferenceBackend, options: PrefixCacheOptions): InferenceBackend {
  const { store } = options;
  const report = options.report ?? (() => {});
  let extras: { prefixTokensReused?: number } = {};

  async function* generate(messages: ChatMessage[], genOptions?: GenerateOptions): AsyncIterable<InferenceToken> {
    extras = {};
    const kv = backend.kv;
    if (!kv) {
      yield* backend.generate(messages, genOptions);
      return;
    }

    let tokens: number[] | undefined;
    let compatKey = '';
    let reused = 0;
    try {
      tokens = await kv.tokenize(messages);
      compatKey = encodeCompatibilityKey(kv.compatibility()).key;
      const hit = store.lookup(compatKey, tokens);
      if (hit && hit.length > 0) {
        await kv.restore(hit.state);
        reused = hit.length;
      }
    } catch (error) {
      report(`prefix cache restore failed, decoding without reuse: ${errorMessage(error)}`);
      reused = 0;
    }
    extras = { prefixTokensReused: reused };

    yield* backend.generate(messages, genOptions);

    // Store the prompt state only for a generation that ran to the end.
    if (!tokens || tokens.length === 0 || genOptions?.signal?.aborted || reused === tokens.length) return;
    try {
      const state = await kv.snapshot(tokens.length);
      if (state.tokens.length === tokens.length) store.insert(compatKey, state);
    } catch (error) {
      report(`prefix cache snapshot failed: ${errorMessage(error)}`);
    }
  }

  // `Object.create` keeps `kind`, `probe`, `load`, `kv`, `countPromptTokens` and `dispose`
  // delegating to the real backend (including a `kv` getter evaluated per access).
  return Object.create(backend, {
    generate: { value: generate },
    takeGenerationExtras: {
      value: () => {
        const taken = extras;
        extras = {};
        return taken;
      },
    },
  }) as InferenceBackend;
}
