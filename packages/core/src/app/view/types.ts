/**
 * The environment view's data: what a surface (the launcher page, the web frontend, a container target) hands
 * `projectEnvironment` (`EnvironmentSnapshot`), and what it gets back (`EnvironmentView`). Plain data, no DOM and no
 * runtime: the same projection serves every surface.
 */
import type { EnvironmentTier } from '../../manifest/types.js';
import type { ServiceResources } from '../../node/resourceUsage.js';
import type { ApplicationSpec, ContainerLimits, ServiceRole, ServiceType } from '../spec.js';
import type { ServiceState } from '../lifecycle.js';

/** Where a service last failed, as a surface reports it (`ServiceSnapshot.error` is one). */
export interface ServiceErrorView {
  /** `start`, `readiness`, `exit`, `dependency`, `declined`: shown as it is. */
  phase: string;
  message: string;
  /** Set when the process had exited. */
  exitCode?: number;
  /** The runtime starts the service again on its own. */
  willRestart?: boolean;
}

/** One service as a surface knows it right now. A service the spec lists and this omits has not been reported yet (`discovered`). */
export interface ServiceStateInput {
  id: string;
  state: ServiceState;
  port?: number;
  url?: string;
  restarts: number;
  lastError?: ServiceErrorView;
  /** The runtime provider's id, when the surface knows it better than the spec (`ServiceSnapshot.runtime`). */
  runtime?: string;
  /** The last process's exit code (a finished one-off task has 0). */
  exitCode?: number;
  /** Its measured CPU and memory, when the surface measures. */
  resources?: ServiceResources;
}

/** One issue or decline about the environment (a launch plan message is one). */
export interface EnvironmentIssue {
  severity: 'error' | 'warning' | 'info';
  kind: 'issue' | 'declined' | 'skipped';
  /** What it is about: a manifest path, a service id, a file. */
  subject?: string;
  text: string;
  /** Fuller lines behind `text` that a report lists. */
  details?: readonly string[];
}

/** The services of a spec (nothing else of it is read by the projection). */
export type EnvironmentViewSpec = Pick<ApplicationSpec, 'services'>;

/** The input of `projectEnvironment`: a plain snapshot. */
export interface EnvironmentSnapshot {
  id: string;
  name: string | null;
  environment?: string | null;
  tier?: EnvironmentTier | null;
  spec: EnvironmentViewSpec;
  services: readonly ServiceStateInput[];
  issues?: readonly EnvironmentIssue[];
  /** `Date.now()` when the snapshot was taken. */
  updatedAt: number;
}

export interface ServiceView {
  id: string;
  type: ServiceType;
  role: ServiceRole;
  /** The runtime provider's id (the surface's, else the spec's). */
  runtime: string;
  state: ServiceState;
  /** Runs to completion (an install, a migration) rather than staying up. */
  oneShot: boolean;
  /** A one-off that completed: stopped with exit code 0 (`isFinishedTask`). */
  finished: boolean;
  port?: number;
  url?: string;
  restarts: number;
  exitCode?: number;
  lastError?: ServiceErrorView;
  resources?: ServiceResources;
  /** The image a container runs, or absent when it is built from a Dockerfile. */
  image?: string;
  /** A container's memory and CPU limits, defaults applied. */
  limits?: Required<ContainerLimits>;
  /** Direct dependencies that are services of the spec, in the spec's order. */
  dependsOn: string[];
  /** The dependencies that are not ready yet (running, or a one-off that finished), in `dependsOn` order. */
  waitingOn: string[];
}

/** `from` is the dependency, `to` the service that waits for it: the way a start flows. */
export interface EnvironmentEdge {
  from: string;
  to: string;
}

export interface EnvironmentView {
  id: string;
  name: string | null;
  environment: string | null;
  tier: EnvironmentTier | null;
  /** Tasks first, then databases, then long-running services (`orderServices`), unless the projection was asked for the order given. */
  services: ServiceView[];
  edges: EnvironmentEdge[];
  issues: EnvironmentIssue[];
  freshness: { updatedAt: number };
}
