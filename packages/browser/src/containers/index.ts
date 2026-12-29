/** Containers: Linux images run in the page, each in a virtual machine of its own, with no Docker. */
export { createContainerProvider, type ContainerHost, type ContainerProviderOptions } from './containerProvider.js';
export type { ContainerControls, ContainerInfo } from './containerProvider.js';
export { createContainerStore, type ContainerKey, type ContainerStore } from './containerStore.js';
export { launcherImageSource, type ImageSource } from './imageSource.js';
export type { BootFiles, EgressAnswer, ExecResult, PulledImage } from './protocol.js';
