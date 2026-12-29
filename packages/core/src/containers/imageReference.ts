/** Image references as `docker pull` reads them: `redis:alpine`, `ghcr.io/owner/app@sha256:…`. */

export interface ImageReference {
  /** The registry's API host. */
  registry: string;
  repository: string;
  tag?: string;
  digest?: string;
}

export type ParsedImageReference = { ok: true; reference: ImageReference } | { ok: false; reason: string };

export const DOCKER_HUB_REGISTRY = 'registry-1.docker.io';
const DOCKER_HUB_NAMES: ReadonlySet<string> = new Set(['docker.io', 'index.docker.io', DOCKER_HUB_REGISTRY]);
const DEFAULT_TAG = 'latest';
const MAX_REFERENCE_LENGTH = 512;

const REPOSITORY = /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*$/;
const TAG = /^\w[\w.-]{0,127}$/;
const REGISTRY = /^[a-z0-9.-]+(?::\d{1,5})?$/i;
export const IMAGE_DIGEST = /^sha256:[0-9a-f]{64}$/;

const refused = (reason: string): ParsedImageReference => ({ ok: false, reason });

export function parseImageReference(text: string): ParsedImageReference {
  if (text.length === 0 || text.length > MAX_REFERENCE_LENGTH) return refused('An image name is missing or too long.');
  const [named = '', digest, ...rest] = text.split('@');
  if (rest.length > 0 || (digest !== undefined && !IMAGE_DIGEST.test(digest))) return refused(`"${text}" has a digest that is not sha256:<64 hex digits>.`);
  const slash = named.indexOf('/');
  const first = named.slice(0, Math.max(slash, 0));
  // As Docker decides it: the first part is a registry only when it could not be a Docker Hub user.
  const hasRegistry = /[.:]/.test(first) || first === 'localhost';
  const host = hasRegistry ? first.toLowerCase() : 'docker.io';
  if (!REGISTRY.test(host)) return refused(`"${host}" is not a registry host.`);
  const path = hasRegistry ? named.slice(slash + 1) : named;
  const colon = path.lastIndexOf(':');
  const name = colon < 0 ? path : path.slice(0, colon);
  const tag = colon < 0 ? undefined : path.slice(colon + 1);
  if (tag !== undefined && !TAG.test(tag)) return refused(`"${text}" has an invalid tag.`);
  const onHub = DOCKER_HUB_NAMES.has(host);
  const repository = onHub && !name.includes('/') ? `library/${name}` : name;
  if (!REPOSITORY.test(repository)) return refused(`"${text}" is not an image name; repositories are lower case.`);
  const version = digest ? { ...(tag ? { tag } : {}), digest } : { tag: tag ?? DEFAULT_TAG };
  return { ok: true, reference: { registry: onHub ? DOCKER_HUB_REGISTRY : host, repository, ...version } };
}
