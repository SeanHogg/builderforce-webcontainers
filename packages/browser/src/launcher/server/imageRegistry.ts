/**
 * Pulls public container images: resolves a name to its `linux/386` manifest and settings, and downloads one layer at a
 * time. The registry list is closed, every byte is checked against its digest, and what was pulled is kept on disk.
 */
import { createHash } from 'node:crypto';
import type { PackageCache } from '@seanhogg/builderforce-webcontainers-core';
import {
  CONTAINER_PLATFORM, DOCKER_HUB_REGISTRY, MANIFEST_MEDIA_TYPES, layerProblem, noPlatformReason, parseImageReference, selectPlatform,
  type ImageConfig, type ImageDescriptor, type ImageIndex, type ImageManifest, type ImageReference,
} from '@seanhogg/builderforce-webcontainers-core/containers';
import type { ResolvedImage } from '../protocol.js';
import { DownloadRefusedError, type GuardedDownload, type GuardedDownloadAnswer } from './guardedDownload.js';

/** Most compressed bytes one image may hold. */
export const MAX_IMAGE_BYTES = 512 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
const DOCUMENT_TIMEOUT_MS = 30_000;
const LAYER_TIMEOUT_MS = 10 * 60_000;
const TOKEN_MARGIN_MS = 10_000;
const DEFAULT_TOKEN_SECONDS = 60;

/** Each registry with the other hosts it signs in through and serves layers from; `*.x` is any name below x. */
const REGISTRY_HOSTS: Readonly<Record<string, readonly string[]>> = {
  [DOCKER_HUB_REGISTRY]: ['auth.docker.io', '*.docker.com', '*.r2.cloudflarestorage.com'],
  'ghcr.io': ['pkg-containers.githubusercontent.com'],
  'quay.io': ['*.quay.io', 'quayio-production-s3.s3.amazonaws.com'],
  'public.ecr.aws': ['*.cloudfront.net'],
  'mcr.microsoft.com': ['*.data.mcr.microsoft.com'],
};

/** Why an image cannot be used, worded for the user. */
export class ImageRefusedError extends Error {
  override readonly name = 'ImageRefusedError';
}

export interface ImageRegistry {
  resolve(name: string, signal?: AbortSignal): Promise<ResolvedImage>;
  layer(name: string, digest: string, signal?: AbortSignal): Promise<Uint8Array>;
}

export const hostMatches = (host: string, pattern: string): boolean => (pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern);

const digestOf = (bytes: Uint8Array) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

function checkDigest(bytes: Uint8Array, digest: string, what: string): void {
  if (digestOf(bytes) !== digest) throw new ImageRefusedError(`${what} does not match its digest ${digest}; it was not used.`);
}

/** `Bearer realm="…",service="…",scope="…"` as its fields. */
function challengeOf(header: string | null): Record<string, string> | undefined {
  if (!header || !/^bearer\s/i.test(header)) return undefined;
  return Object.fromEntries([...header.matchAll(/(\w+)="([^"]*)"/g)].map((match) => [match[1]!, match[2]!]));
}

export function createImageRegistry(download: GuardedDownload, cache: PackageCache): ImageRegistry {
  const tokens = new Map<string, { value: string; expires: number }>();
  /** What this launch resolved, so a restart asks the registry nothing. */
  const resolved = new Map<string, Promise<ResolvedImage>>();

  const reference = (name: string): ImageReference => {
    const parsed = parseImageReference(name);
    if (!parsed.ok) throw new ImageRefusedError(parsed.reason);
    if (!Object.hasOwn(REGISTRY_HOSTS, parsed.reference.registry)) {
      throw new ImageRefusedError(`The registry ${parsed.reference.registry} is not supported. Use one of: Docker Hub, ${Object.keys(REGISTRY_HOSTS).filter((host) => host !== DOCKER_HUB_REGISTRY).join(', ')}.`);
    }
    return parsed.reference;
  };

  async function signIn(image: ImageReference, answer: GuardedDownloadAnswer, allowsHost: (host: string) => boolean, signal?: AbortSignal): Promise<string> {
    const refused = new ImageRefusedError(`${image.registry}/${image.repository} is private or does not exist; only public images can be pulled.`);
    const challenge = challengeOf(answer.headers.get('www-authenticate'));
    if (!challenge?.realm || !URL.canParse(challenge.realm)) throw refused;
    const url = new URL(challenge.realm);
    if (challenge.service) url.searchParams.set('service', challenge.service);
    url.searchParams.set('scope', `repository:${image.repository}:pull`);
    const reply = await download({ url: url.href, allowsHost, maxBytes: MAX_DOCUMENT_BYTES, timeoutMs: DOCUMENT_TIMEOUT_MS, signal });
    if (reply.status !== 200) throw refused;
    const { token, access_token: accessToken, expires_in: seconds = DEFAULT_TOKEN_SECONDS } = JSON.parse(reply.body.toString('utf8')) as { token?: string; access_token?: string; expires_in?: number };
    const value = token ?? accessToken;
    if (!value) throw refused;
    tokens.set(`${image.registry}/${image.repository}`, { value, expires: Date.now() + seconds * 1000 - TOKEN_MARGIN_MS });
    return value;
  }

  async function get(image: ImageReference, path: string, limits: { maxBytes: number; timeoutMs: number }, accept?: string, signal?: AbortSignal): Promise<Buffer> {
    const hosts = [image.registry, ...REGISTRY_HOSTS[image.registry]!];
    const allowsHost = (host: string) => hosts.some((pattern) => hostMatches(host, pattern));
    const request = (token: string | undefined) =>
      download({
        url: `https://${image.registry}/v2/${image.repository}/${path}`,
        headers: { ...(accept ? { accept } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
        allowsHost, ...limits, signal,
      });
    const known = tokens.get(`${image.registry}/${image.repository}`);
    let answer = await request(known && known.expires > Date.now() ? known.value : undefined);
    if (answer.status === 401) answer = await request(await signIn(image, answer, allowsHost, signal));
    if (answer.status === 200) return answer.body;
    if (answer.status === 429) throw new Error(`${image.registry} is limiting downloads from this address; try again later.`);
    if ([401, 403, 404].includes(answer.status)) throw new ImageRefusedError(`${image.registry} has no public image ${image.repository}:${image.tag ?? image.digest} (it answered ${answer.status}).`);
    throw new Error(`${image.registry} answered ${answer.status}.`);
  }

  const document = async (image: ImageReference, { digest }: Pick<ImageDescriptor, 'digest'>, kind: 'manifests' | 'blobs', signal?: AbortSignal): Promise<unknown> => {
    const bytes = await get(image, `${kind}/${digest}`, { maxBytes: MAX_DOCUMENT_BYTES, timeoutMs: DOCUMENT_TIMEOUT_MS }, kind === 'manifests' ? Object.values(MANIFEST_MEDIA_TYPES).join(', ') : undefined, signal);
    checkDigest(bytes, digest, 'The image description');
    return JSON.parse(bytes.toString('utf8'));
  };

  async function pull(name: string, signal?: AbortSignal): Promise<ResolvedImage> {
    const image = reference(name);
    const refuse = (reason: string) => new ImageRefusedError(`${name}: ${reason}`);
    const top = await get(image, `manifests/${image.digest ?? image.tag}`, { maxBytes: MAX_DOCUMENT_BYTES, timeoutMs: DOCUMENT_TIMEOUT_MS }, Object.values(MANIFEST_MEDIA_TYPES).join(', '), signal);
    if (image.digest) checkDigest(top, image.digest, name);
    let digest = digestOf(top);
    let manifest = JSON.parse(top.toString('utf8')) as Partial<ImageIndex & ImageManifest>;
    if (manifest.manifests) {
      const choice = selectPlatform(manifest as ImageIndex);
      if (!choice.ok) throw refuse(choice.reason);
      digest = choice.manifest.digest;
      manifest = (await document(image, choice.manifest, 'manifests', signal)) as Partial<ImageManifest>;
    }
    const { config: configDescriptor, layers } = manifest;
    if (!configDescriptor || !layers) throw refuse('Its description has an old or unknown format.');
    const problem = layers.map(layerProblem).find(Boolean);
    if (problem) throw refuse(problem);
    if (layers.reduce((sum, { size }) => sum + size, 0) > MAX_IMAGE_BYTES) throw refuse(`It is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB compressed.`);
    const config = (await document(image, configDescriptor, 'blobs', signal)) as ImageConfig;
    if (config.architecture !== CONTAINER_PLATFORM.architecture || config.os !== CONTAINER_PLATFORM.os) throw refuse(noPlatformReason([`${config.os}/${config.architecture}`]));
    return { digest, config, layers: layers.map(({ mediaType, digest: layerDigest, size }) => ({ mediaType, digest: layerDigest, size })) };
  }

  /** As `docker run` does, an image already pulled works offline. */
  async function resolveOnce(name: string, signal?: AbortSignal): Promise<ResolvedImage> {
    const key = `image:${name}`;
    try {
      const image = await pull(name, signal);
      await cache.put(key, new TextEncoder().encode(JSON.stringify(image)));
      return image;
    } catch (error) {
      if (error instanceof ImageRefusedError || error instanceof DownloadRefusedError) throw error;
      const kept = await cache.get(key);
      if (!kept) throw error;
      console.warn(`[bfwc-launch] ${name}: using the copy pulled before (${error instanceof Error ? error.message : String(error)}).`);
      return JSON.parse(new TextDecoder().decode(kept)) as ResolvedImage;
    }
  }

  const resolve = (name: string, signal?: AbortSignal): Promise<ResolvedImage> => {
    const pending = resolved.get(name) ?? resolveOnce(name, signal);
    resolved.set(name, pending);
    pending.catch(() => resolved.delete(name));
    return pending;
  };

  return {
    resolve,
    async layer(name, digest, signal) {
      const layer = (await resolve(name, signal)).layers.find((candidate) => candidate.digest === digest);
      if (!layer) throw new ImageRefusedError(`${name} has no layer ${digest}.`);
      const kept = await cache.get(digest);
      if (kept && digestOf(kept) === digest) return kept;
      const bytes = await get(reference(name), `blobs/${digest}`, { maxBytes: layer.size, timeoutMs: LAYER_TIMEOUT_MS }, undefined, signal);
      checkDigest(bytes, digest, `A layer of ${name}`);
      await cache.put(digest, bytes);
      return bytes;
    },
  };
}
