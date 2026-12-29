/**
 * `@seanhogg/builderforce-webcontainers-core/containers` — the pure half of the container engine: image references and
 * manifests, layers, Dockerfiles, and the scripts that start a program in the guest. No browser APIs and no I/O.
 */
export { parseImageReference, DOCKER_HUB_REGISTRY, IMAGE_DIGEST } from './imageReference.js';
export type { ImageReference, ParsedImageReference } from './imageReference.js';
export { selectPlatform, noPlatformReason, layerProblem, effectiveCommand, imageEnv, CONTAINER_PLATFORM, MANIFEST_MEDIA_TYPES } from './ociImage.js';
export type { ImageConfig, ImageDescriptor, ImageIndex, ImageManifest, ImageSettings, PlatformChoice } from './ociImage.js';
export { applyLayer, applyLayers, placeEntry, resolveInRootfs, rootfsArchive, rootfsBytes, ImageLayerError } from './layers.js';
export type { RootFs } from './layers.js';
export { resolveGuestUser } from './guestUser.js';
export type { GuestUser, GuestUserChoice } from './guestUser.js';
export { guestScript, mountTable } from './guestCommand.js';
export type { GuestCommand } from './guestCommand.js';
export { parseDockerfile, expandWord } from './dockerfile.js';
export type { CommandForm, Dockerfile, DockerfileInstruction, DockerfileIssue, DockerfileStage } from './dockerfile.js';
export { globToRegExp } from '../glob.js';
export { untar, writeTar } from '../installer/tar.js';
export type { TarEntry } from '../installer/tar.js';
