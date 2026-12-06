import { gunzipSync, inflateSync } from 'fflate';

/** Decompresses one gzip stream (a tarball). A port: the browser backs it with the platform's native `DecompressionStream`. */
export type Gunzip = (gzipped: Uint8Array) => Promise<Uint8Array>;

/** Where the deflate data starts: past the 10-byte header and its optional extra, name, comment and header-CRC fields. */
function gzipHeaderLength(data: Uint8Array): number {
  if (data.length < 18 || data[0] !== 0x1f || data[1] !== 0x8b || data[2] !== 8) throw new Error('invalid gzip data');
  const flags = data[3]!;
  let at = 10;
  if (flags & 4) at += 2 + (data[at]! | (data[at + 1]! << 8));
  for (const bit of [8, 16]) if (flags & bit) while (data[at++] !== 0 && at < data.length);
  if (flags & 2) at += 2;
  return at;
}

/**
 * The default: fflate, synchronous and portable, wrapped async. `gunzipSync` sizes its output from the
 * last 4 bytes (ISIZE), so a member followed by padding (some tarballs carry trailing zeros) comes back
 * wrong or empty without an error. When ISIZE does not match what it returned, the first member's
 * deflate data is inflated on its own, which stops at the final block and ignores whatever follows.
 */
export const fflateGunzip: Gunzip = async (gzipped) => {
  const isize = gzipped.length >= 4 ? new DataView(gzipped.buffer, gzipped.byteOffset, gzipped.byteLength).getUint32(gzipped.length - 4, true) : 0;
  try {
    const out = gunzipSync(gzipped);
    if (out.length > 0 && out.length >>> 0 === isize) return out;
  } catch {
    // padded or damaged: the lenient pass below decides
  }
  return inflateSync(gzipped.subarray(gzipHeaderLength(gzipped)));
};

/**
 * A gunzip port refused to inflate past its output cap (a decompression bomb). Never retried with
 * another decoder: both sides (the port and `gunzipWithFallback`) agree through `gunzipLimit`.
 */
export class GunzipLimitError extends Error {
  readonly gunzipLimit = true;
  constructor(readonly limit: number) {
    super(`The package tarball inflates past ${limit} bytes; refusing to decompress it.`);
    this.name = 'GunzipLimitError';
  }
}

export const isGunzipLimitError = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { gunzipLimit?: unknown }).gunzipLimit === true;

/**
 * Inflate with an injected port, falling back once to fflate when the port rejects with a decode error
 * (a native decoder is stricter than fflate: it rejects trailing padding some tarballs carry). The cap
 * error and an abort are rethrown; when fflate fails too the error names the package.
 */
export async function gunzipWithFallback(gunzip: Gunzip | undefined, gzipped: Uint8Array, label: string, signal?: AbortSignal): Promise<Uint8Array> {
  if (!gunzip) return fflateGunzip(gzipped);
  try {
    return await gunzip(gzipped);
  } catch (error) {
    if (isGunzipLimitError(error) || signal?.aborted) throw error;
    try {
      return await fflateGunzip(gzipped);
    } catch (second) {
      throw new Error(`Could not gunzip ${label}: ${second instanceof Error ? second.message : String(second)}`);
    }
  }
}
