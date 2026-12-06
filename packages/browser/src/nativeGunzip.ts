import { GunzipLimitError, type Gunzip } from '@seanhogg/builderforce-webcontainers-core';

export interface NativeGunzipOptions {
  /** Refuse (with a `GunzipLimitError`, which is never retried) to inflate past this many bytes. Default 1 GiB. */
  maxOutputBytes?: number;
}

const DEFAULT_MAX_OUTPUT = 1024 ** 3;
/** Native decompressions in flight at once: each holds its input, its output and the stream's buffers. */
const MAX_CONCURRENT = 2;
const MIN_BUFFER = 64 * 1024;
/** The best gzip ratio is ~1032:1; a larger ISIZE claim cannot be true, so it never sizes an allocation. */
const MAX_RATIO = 1032;

/** The ISIZE trailer (the last 4 bytes, little-endian): the inflated length mod 2^32. A hint only; trailing padding or a multi-member stream make it wrong. */
function isizeHint(gzipped: Uint8Array): number {
  if (gzipped.length < 4) return 0;
  const at = gzipped.length - 4;
  return (gzipped[at]! | (gzipped[at + 1]! << 8) | (gzipped[at + 2]! << 16) | (gzipped[at + 3]! << 24)) >>> 0;
}

/**
 * Readable text for a failure of any shape. The platform's decoder rejects with a `TypeError` whose
 * message is empty (only `code`, e.g. `Z_DATA_ERROR`, says what happened), so the name and code are
 * always included and a non-Error cause falls back to its string form.
 */
function describeCause(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const detail = [error.name, typeof code === 'string' ? code : ''].filter(Boolean).join(' ');
    return error.message ? `${error.message} (${detail})` : detail || 'unknown error';
  }
  const text = String(error);
  return text || 'unknown error';
}

/** At most `limit` holders; the rest wait their turn (a slot is handed over directly, never released and re-raced). */
function semaphore(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return {
    async acquire(): Promise<void> {
      if (active < limit) {
        active++;
        return;
      }
      await new Promise<void>((resolve) => waiting.push(resolve));
    },
    release(): void {
      const next = waiting.shift();
      if (next) next();
      else active--;
    },
  };
}

/**
 * The platform's gunzip (`DecompressionStream`), off the JS thread and measured ~2-3x faster than
 * fflate on real npm tarballs. `undefined` where the platform has none: the installer then keeps its
 * default. The input is fed as one stream chunk (no Blob copy) and the output is read into a buffer
 * sized from the ISIZE trailer; two decompressions run at a time. Output past `maxOutputBytes` rejects
 * with `GunzipLimitError`. Any other failure rejects with a decode error, which the installer retries
 * once with fflate (the native decoder is stricter, e.g. about trailing padding).
 */
export function createNativeGunzip(options: NativeGunzipOptions = {}): Gunzip | undefined {
  if (typeof DecompressionStream === 'undefined' || typeof ReadableStream === 'undefined') return undefined;
  const cap = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
  const slots = semaphore(MAX_CONCURRENT);

  const inflate = async (gzipped: Uint8Array): Promise<Uint8Array> => {
    // DecompressionStream accepts BufferSource, which excludes SharedArrayBuffer-backed views: tarball bytes are never shared memory.
    const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(gzipped as Uint8Array<ArrayBuffer>);
        controller.close();
      },
    });
    const reader = input.pipeThrough(new DecompressionStream('gzip')).getReader();
    let buffer = new Uint8Array(Math.min(cap, Math.max(MIN_BUFFER, Math.min(isizeHint(gzipped), gzipped.length * MAX_RATIO))));
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const needed = length + value.length;
      if (needed > cap) {
        await reader.cancel().catch(() => undefined);
        throw new GunzipLimitError(cap);
      }
      if (needed > buffer.length) {
        let size = buffer.length || MIN_BUFFER;
        while (size < needed) size *= 2;
        const grown = new Uint8Array(Math.min(size, cap));
        grown.set(buffer.subarray(0, length));
        buffer = grown;
      }
      buffer.set(value, length);
      length = needed;
    }
    return length === buffer.length ? buffer : buffer.slice(0, length);
  };

  return async (gzipped) => {
    await slots.acquire();
    try {
      return await inflate(gzipped);
    } catch (error) {
      if (error instanceof GunzipLimitError) throw error;
      throw new Error(`Could not gunzip the package tarball: ${describeCause(error)}`, { cause: error });
    } finally {
      slots.release();
    }
  };
}
