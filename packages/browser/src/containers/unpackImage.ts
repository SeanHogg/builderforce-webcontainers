/** A pulled image as its root file system: each layer checked against its digest, inflated and applied. */
import { applyLayers, untar, type RootFs, type TarEntry } from '@seanhogg/builderforce-webcontainers-core/containers';
import { createNativeGunzip } from '../nativeGunzip.js';
import type { PulledImage } from './protocol.js';

const MAX_LAYER_BYTES = 1024 ** 3;

async function digestOf(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return `sha256:${[...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export async function unpackImage({ layers }: Pick<PulledImage, 'layers'>): Promise<RootFs> {
  const gunzip = createNativeGunzip({ maxOutputBytes: MAX_LAYER_BYTES });
  if (!gunzip) throw new Error('This browser cannot decompress image layers (it has no DecompressionStream).');
  const unpacked = await Promise.all(
    layers.map(async ({ digest, bytes }): Promise<TarEntry[]> => {
      if ((await digestOf(bytes)) !== digest) throw new Error(`An image layer does not match its digest ${digest}; it was not used.`);
      return untar(await gunzip(bytes));
    }),
  );
  return applyLayers(unpacked);
}
