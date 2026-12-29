/** What the page and a container's Worker say to each other. Connections are relayed beside these (`RelayedChannels`). */
import type { ResourceReport } from '@seanhogg/builderforce-webcontainers-core';
import type { ContainerBuildSpec, ContainerLimits } from '@seanhogg/builderforce-webcontainers-core/app';
import type { ImageConfig, ImageSettings } from '@seanhogg/builderforce-webcontainers-core/containers';
import type { RelayMessage } from '../node/relayedChannels.js';
import type { ContainerBootFile, ContainerEgressRequest } from '../launcher/protocol.js';

export type BootFiles = Record<ContainerBootFile, Uint8Array>;

/** An image with its compressed layers, lowest first. The Worker checks each against its digest. */
export interface PulledImage {
  digest: string;
  config: ImageConfig;
  layers: Array<{ digest: string; bytes: Uint8Array }>;
}

export interface BuildInput extends Pick<ContainerBuildSpec, 'target' | 'args'> {
  dockerfile: string;
  /** The context's files by relative path; ignored and secret files are already left out. */
  files: Record<string, Uint8Array>;
}

/** A finished build, as it is kept for the next start. */
export interface BuiltImageFiles {
  settings: ImageSettings;
  /** The root file system as one archive. */
  archive: Uint8Array;
}

export type ContainerSource = { kind: 'image'; image: PulledImage } | { kind: 'build'; build: BuildInput } | { kind: 'built'; image: BuiltImageFiles };

export interface ContainerStart {
  type: 'start';
  name: string;
  source: ContainerSource;
  boot: BootFiles;
  command: { command?: string; args?: string[] };
  /** Wins over the image's own variables. */
  env: Record<string, string>;
  limits: Required<ContainerLimits>;
  /** The port the program listens on; absent when the service has none. */
  containerPort?: number;
  /** Names the container reaches the runtime by. */
  hostNames: string[];
  /** The only runtime ports its connections may go to. */
  outboundPorts: number[];
  /** Volume name to path. */
  mounts: Record<string, string>;
  /** Each volume's saved archive; a volume never saved is absent. */
  volumes: Record<string, Uint8Array>;
}

export type EgressAnswer = { status: number; headers: Record<string, string>; body: Uint8Array };

/** What the Worker asks the page for: it has no network of its own. */
export type Question = { kind: 'pull'; image: string } | { kind: 'egress'; request: ContainerEgressRequest };
export interface Answers {
  pull: PulledImage;
  egress: EgressAnswer;
}

export type ToContainer =
  | ContainerStart
  | { type: 'signal'; signal: string }
  | { type: 'exec'; id: number; argv: string[] }
  | { type: 'pause' | 'resume' }
  | { type: 'inbound-open'; connId: number }
  | { type: 'answer'; id: number; answer?: unknown; error?: string }
  | RelayMessage<'inbound'>
  | RelayMessage<'outbound'>;

export type FromContainer =
  | { type: 'started' }
  /** The program opened its port. */
  | { type: 'listening' }
  | { type: 'output'; text: string }
  | { type: 'usage'; report: ResourceReport }
  | { type: 'volume'; name: string; archive: Uint8Array }
  | { type: 'built'; image: BuiltImageFiles }
  /** The program ended; its volumes are still being saved. */
  | { type: 'ended' }
  /** The program ended and its volumes were sent. */
  | { type: 'exit'; code: number }
  | { type: 'exec-exit'; id: number; result?: ExecResult; error?: string }
  | { type: 'outbound-open'; connId: number; port: number }
  | { type: 'ask'; id: number; question: Question }
  | { type: 'failed'; message: string }
  | RelayMessage<'inbound'>
  | RelayMessage<'outbound'>;

export interface ExecResult {
  exitCode: number;
  /** stdout and stderr, at most {@link MAX_EXEC_OUTPUT} characters. */
  output: string;
}

export const MAX_EXEC_OUTPUT = 1024 * 1024;
