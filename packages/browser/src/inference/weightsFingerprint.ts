/**
 * Cheap, deterministic identity for a weights buffer, used as the
 * `weightsHash` part of the KV compatibility key. It hashes the byte length
 * and up to 4096 evenly strided bytes (FNV-1a), so it costs O(1) in the model
 * size. It distinguishes different weight files in practice; it is not a
 * cryptographic checksum, and a host that has a real digest should prefer it.
 */
export function weightsFingerprint(weights: ArrayBuffer): string {
  const bytes = new Uint8Array(weights);
  const samples = Math.min(bytes.length, 4096);
  const stride = samples > 0 ? bytes.length / samples : 1;
  let hash = 0x811c9dc5;
  for (let i = 0; i < samples; i++) {
    hash ^= bytes[Math.floor(i * stride)] ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${bytes.length}:${hash.toString(16)}`;
}
