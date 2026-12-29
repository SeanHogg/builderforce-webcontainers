/** What a registry says about an image (OCI and Docker schema 2 share these shapes), and the command it starts. */

export const MANIFEST_MEDIA_TYPES = {
  ociIndex: 'application/vnd.oci.image.index.v1+json',
  ociManifest: 'application/vnd.oci.image.manifest.v1+json',
  dockerList: 'application/vnd.docker.distribution.manifest.list.v2+json',
  dockerManifest: 'application/vnd.docker.distribution.manifest.v2+json',
} as const;

const GZIP_LAYERS: ReadonlySet<string> = new Set(['application/vnd.oci.image.layer.v1.tar+gzip', 'application/vnd.docker.image.rootfs.diff.tar.gzip']);

/** The one platform the container engine runs: its virtual machine is a 32-bit PC. */
export const CONTAINER_PLATFORM = { os: 'linux', architecture: '386' } as const;

export interface ImageDescriptor {
  mediaType: string;
  digest: string;
  size: number;
  platform?: { os: string; architecture: string; variant?: string };
}

export interface ImageIndex {
  manifests: ImageDescriptor[];
}

export interface ImageManifest {
  config: ImageDescriptor;
  layers: ImageDescriptor[];
}

/** The `config` object of an image: what the Dockerfile's instructions set. */
export interface ImageSettings {
  Entrypoint?: string[] | null;
  Cmd?: string[] | null;
  Env?: string[] | null;
  WorkingDir?: string;
  User?: string;
  ExposedPorts?: Record<string, object> | null;
  Volumes?: Record<string, object> | null;
  Labels?: Record<string, string> | null;
  StopSignal?: string;
  Shell?: string[] | null;
}

export interface ImageConfig {
  architecture?: string;
  os?: string;
  config?: ImageSettings | null;
}

export type PlatformChoice = { ok: true; manifest: ImageDescriptor } | { ok: false; reason: string };

const platformName = ({ os, architecture, variant }: NonNullable<ImageDescriptor['platform']>) => [os, architecture, variant].filter(Boolean).join('/');

/** The index's build for {@link CONTAINER_PLATFORM}, or which platforms the image has instead. */
export function selectPlatform(index: ImageIndex): PlatformChoice {
  const wanted = index.manifests.find(({ platform }) => platform?.os === CONTAINER_PLATFORM.os && platform.architecture === CONTAINER_PLATFORM.architecture);
  if (wanted) return { ok: true, manifest: wanted };
  // An attestation is listed as unknown/unknown.
  const available = index.manifests.flatMap(({ platform }) => (platform && platform.os !== 'unknown' ? [platformName(platform)] : []));
  return { ok: false, reason: noPlatformReason(available) };
}

export function noPlatformReason(available: readonly string[]): string {
  return `It has no ${platformName(CONTAINER_PLATFORM)} build, the only kind that runs here (it has: ${available.join(', ') || 'none'}).`;
}

/** Why a layer cannot be read, or undefined. */
export function layerProblem({ mediaType }: ImageDescriptor): string | undefined {
  return GZIP_LAYERS.has(mediaType) ? undefined : `A layer is "${mediaType}"; only gzip layers are supported.`;
}

/** The program a container runs, with Docker's rules: the service's command replaces `CMD` and keeps `ENTRYPOINT`. */
export function effectiveCommand(settings: ImageSettings | null | undefined, service: { command?: string; args?: readonly string[] }): string[] {
  const override = service.command !== undefined ? [service.command, ...(service.args ?? [])] : service.args;
  return [...(settings?.Entrypoint ?? []), ...(override ?? settings?.Cmd ?? [])];
}

/** The image's `NAME=value` list as a record. */
export function imageEnv(settings: ImageSettings | null | undefined): Record<string, string> {
  return Object.fromEntries(
    (settings?.Env ?? []).map((line) => {
      const equals = line.indexOf('=');
      return equals < 0 ? [line, ''] : [line.slice(0, equals), line.slice(equals + 1)];
    }),
  );
}
