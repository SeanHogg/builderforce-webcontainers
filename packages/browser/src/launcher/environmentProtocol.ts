/**
 * The environment channel's wire contract (UX-01: the host lists and controls launcher runs). The runtime boots in
 * the launcher PAGE; the Node server only relays:
 *  - page → server, `POST /__bf/environment`: an {@link EnvironmentPost}, either a `frame` (the projected
 *    `EnvironmentView` plus a tail of log lines, re-sent on runtime state changes, coalesced, each with a rising
 *    `seq`) or an `ack` (the outcome of a command);
 *  - server → page, `GET /__bf/commands?page=<id>` (server-sent events, one `data:` per {@link EnvironmentCommand}).
 * Both routes sit behind the launch-token check. Every page load makes one {@link EnvironmentPost.pageId}; the NEWEST
 * connected page owns the channel (commands go to it alone, other pages' posts are ignored), and when it disconnects
 * the most recent remaining page takes over.
 *
 * A frame's `logs` are the environment view's tail, for a host that lists environments; the live per-line stream
 * stays the `/__bf/report` log reports (the host's `onLog`). Both are intended.
 * Pure types and helpers, shared by both sides.
 */
import type { EnvironmentView } from '@seanhogg/builderforce-webcontainers-core/app/view';

/** The commands request's query parameter naming the page (its instance id). */
export const ENVIRONMENT_PAGE_PARAM = 'page';

/** A command the host sends the page; `id` pairs it with its ack. */
export type EnvironmentCommand =
  | { id: string; kind: 'restart' | 'stopService' | 'startService'; serviceId: string }
  | { id: string; kind: 'stopAll' };

/** One log line, `ServiceLogEntry`-like. */
export interface EnvironmentLogLine {
  serviceId: string;
  source: 'output' | 'runtime';
  text: string;
  at?: number;
}

export type EnvironmentPost =
  | { kind: 'frame'; pageId: string; /** Rises with every frame a page builds; the server drops one at or below the last it accepted. */ seq: number; view: EnvironmentView; logs?: EnvironmentLogLine[] }
  | { kind: 'ack'; pageId: string; id: string; ok: boolean; reason?: string };

/** The largest `/__bf/environment` body the launcher reads. */
export const MAX_ENVIRONMENT_BYTES = 4 * 1024 * 1024;

/**
 * What `LocalLauncher.environment` is: the host's view of, and control over, the run in the launcher page.
 * Boot: the page opens its command stream before the runtime is up, so a command sent while it boots is not
 * refused; it waits for the runtime (bounded by the command timeout). `view()` is null until the runtime's first frame.
 */
export interface LauncherEnvironmentControl {
  /** The owning page's latest frame view; null until it sends one, and again once that page disconnects. */
  view(): EnvironmentView | null;
  /** The latest frame's log tail. */
  logs?(): readonly EnvironmentLogLine[];
  /** `listener` runs after every frame (and when the view clears); returns the unsubscribe. */
  onChange(listener: () => void): () => void;
  /** Each rejects with the page's reason, when the launcher is closed, no page is connected, the page disconnects, or the page does not answer in time. */
  restart(id: string): Promise<void>;
  stopService(id: string): Promise<void>;
  startService(id: string): Promise<void>;
  stopAll(): Promise<void>;
}

const SERVICE_KINDS: ReadonlySet<string> = new Set(['restart', 'stopService', 'startService']);

/** The command in `value`, or null when it is not one. */
export function parseEnvironmentCommand(value: unknown): EnvironmentCommand | null {
  if (typeof value !== 'object' || value === null) return null;
  const input = value as Record<string, unknown>;
  if (typeof input.id !== 'string' || input.id === '' || typeof input.kind !== 'string') return null;
  if (input.kind === 'stopAll') return { id: input.id, kind: 'stopAll' };
  if (SERVICE_KINDS.has(input.kind) && typeof input.serviceId === 'string' && input.serviceId !== '') {
    return { id: input.id, kind: input.kind as 'restart' | 'stopService' | 'startService', serviceId: input.serviceId };
  }
  return null;
}
