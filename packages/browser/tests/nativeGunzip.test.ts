import { describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { GunzipLimitError, isGunzipLimitError } from '@seanhogg/builderforce-webcontainers-core';
import { createNativeGunzip } from '../src/nativeGunzip.js';

describe('createNativeGunzip', () => {
  const gunzip = createNativeGunzip();
  const available = it.skipIf(typeof DecompressionStream === 'undefined');

  it('is undefined where the platform has no DecompressionStream', () => {
    expect(gunzip === undefined).toBe(typeof DecompressionStream === 'undefined');
  });

  available('round-trips a gzip stream', async () => {
    const raw = new Uint8Array(200_000).map((_, i) => (i * 31) % 251);
    expect(await gunzip!(new Uint8Array(gzipSync(raw)))).toEqual(raw);
    expect(await gunzip!(new Uint8Array(gzipSync(new Uint8Array(0))))).toEqual(new Uint8Array(0));
  });

  available('regression: output past the cap rejects with the cap error (which the installer never retries), not a decode error', async () => {
    const capped = createNativeGunzip({ maxOutputBytes: 1000 })!;
    const bomb = new Uint8Array(gzipSync(new Uint8Array(200_000)));
    const error = await capped(bomb).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GunzipLimitError);
    expect(isGunzipLimitError(error)).toBe(true);
    const fits = new Uint8Array(gzipSync(new Uint8Array(900).fill(7)));
    expect(await capped(fits)).toEqual(new Uint8Array(900).fill(7));
  });

  it('grows past a presize smaller than the real output (ISIZE is mod 2^32; the real decoder cannot be made to under-report validly, so the decoder is stubbed)', async () => {
    // Identity "decoder" emitting 16 KiB chunks; the trailer bytes claim 1 byte, so the presize is the 64 KiB minimum.
    class Rechunk {
      constructor() {
        return new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            for (let at = 0; at < chunk.length; at += 16 * 1024) controller.enqueue(chunk.slice(at, at + 16 * 1024));
          },
        });
      }
    }
    vi.stubGlobal('DecompressionStream', Rechunk);
    try {
      const grower = createNativeGunzip()!;
      const raw = new Uint8Array(300_000).map((_, i) => (i * 7) % 253);
      raw.set([1, 0, 0, 0], raw.length - 4);
      expect(await grower(raw)).toEqual(raw);
      const capped = createNativeGunzip({ maxOutputBytes: 200_000 })!;
      expect(await capped(raw).catch((e: unknown) => e)).toBeInstanceOf(GunzipLimitError);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  available('a forged ISIZE trailer is rejected cleanly (the decoder validates the length), with its cause', async () => {
    const raw = new Uint8Array(300_000).map((_, i) => (i * 7) % 253);
    const member = new Uint8Array(gzipSync(raw));
    member.set([1, 0, 0, 0], member.length - 4); // ISIZE claims 1 byte
    const error = (await gunzip!(member).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/^Could not gunzip the package tarball: .+/);
    expect(error.cause).toBeDefined();
  });

  it('regression: the thrown error carries the underlying cause text and cause, even when the cause has an empty message or is not an Error', async () => {
    const causes: unknown[] = [
      Object.assign(new TypeError(''), { code: 'Z_DATA_ERROR' }),
      new Error('bad header'),
      'plain string failure',
      { weird: true },
    ];
    const expected = [/TypeError Z_DATA_ERROR$/, /bad header/, /plain string failure$/, /\[object Object\]$/];
    for (const [i, cause] of causes.entries()) {
      class Failing {
        constructor() {
          return new TransformStream<Uint8Array, Uint8Array>({
            transform(_chunk, controller) {
              controller.error(cause);
            },
          });
        }
      }
      vi.stubGlobal('DecompressionStream', Failing);
      try {
        const failing = createNativeGunzip()!;
        const error = (await failing(new Uint8Array([1, 2, 3])).catch((e: unknown) => e)) as Error;
        expect(error.message).toMatch(/^Could not gunzip the package tarball: /);
        expect(error.message).toMatch(expected[i]!);
        expect(error.cause).toBe(cause);
      } finally {
        vi.unstubAllGlobals();
      }
    }
  });

  it('regression: never runs more than two native decompressions at once, and still finishes them all', async () => {
    let inflight = 0;
    let peak = 0;
    class SlowDecompression {
      constructor() {
        return new TransformStream<Uint8Array, Uint8Array>({
          async transform(chunk, controller) {
            peak = Math.max(peak, ++inflight);
            await new Promise((resolve) => setTimeout(resolve, 5));
            inflight--;
            controller.enqueue(chunk);
          },
        });
      }
    }
    vi.stubGlobal('DecompressionStream', SlowDecompression);
    try {
      const limited = createNativeGunzip()!;
      const results = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => limited(new Uint8Array([n, n, n, n, n, n]))));
      expect(results.map((r) => r[0])).toEqual([1, 2, 3, 4, 5, 6]);
      expect(peak).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  available('regression: a corrupt tarball rejects with a clear message', async () => {
    const bad = new Uint8Array(gzipSync(new TextEncoder().encode('hello world hello world'))).slice(0, 12);
    await expect(gunzip!(bad)).rejects.toThrow(/Could not gunzip the package tarball/);
    await expect(gunzip!(new Uint8Array([1, 2, 3, 4, 5]))).rejects.toThrow(/Could not gunzip the package tarball/);
  });
});
