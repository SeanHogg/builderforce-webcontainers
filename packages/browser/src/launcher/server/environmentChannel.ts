/**
 * The server half of the environment channel (`../environmentProtocol.ts`): keeps the owning page's latest frame, sends
 * the host's commands to that page over server-sent events and resolves each one with the page's ack. Behind the
 * launch-token check in `pageRoutes.ts`, like every `/__bf/*` route.
 *
 * Ownership: the NEWEST connected page owns the channel. Commands go to its stream alone; frames and acks from any
 * other page id are ignored. When the owner disconnects (or a newer page replaces it) every waiting command rejects at
 * once and the view clears; the most recent remaining page then owns the channel and its next frame is the view.
 */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { EnvironmentView } from '@seanhogg/builderforce-webcontainers-core/app/view';
import { scrubCredentials } from '../../security/securityEvent.js';
import { MAX_ENVIRONMENT_BYTES, type EnvironmentCommand, type EnvironmentLogLine, type EnvironmentPost, type LauncherEnvironmentControl } from '../environmentProtocol.js';
import { openEventStream, type EventStream } from './eventStream.js';
import { readBoundedBody, send, sendText } from './httpResponses.js';
import { apiHeaders } from './previewHeaders.js';

/** How long a command waits for the page's ack (a restart waits for readiness, so it is generous). */
export const COMMAND_TIMEOUT_MS = 120_000;
export const MAX_LOG_LINES = 500;
export const MAX_LOG_TEXT = 4096;
export const MAX_SERVICES = 200;

export interface EnvironmentChannelOptions {
  commandTimeoutMs?: number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface EnvironmentChannel {
  readonly control: LauncherEnvironmentControl;
  /** `GET /__bf/commands?page=<id>`; a missing id is a 400. */
  serveCommands(req: IncomingMessage, res: ServerResponse, pageId: string | null): void;
  /** `POST /__bf/environment`. */
  serveEnvironment(req: IncomingMessage, res: ServerResponse): Promise<void>;
  /** Ends the streams, rejects every command still waiting and drops the listeners; later commands reject. */
  close(): void;
}

/** `value` with every string inside, keys included, scrubbed of credentials. */
function scrubbed<T>(value: T): T {
  if (typeof value === 'string') return scrubCredentials(value) as T;
  if (Array.isArray(value)) return value.map(scrubbed) as T;
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [scrubCredentials(key), scrubbed(item)])) as T;
  return value;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A service entry the host can list: its required fields present with the right types. */
function validService(value: unknown): boolean {
  return isRecord(value) && typeof value.id === 'string' && typeof value.state === 'string' && typeof value.type === 'string' && typeof value.role === 'string' && typeof value.runtime === 'string' && typeof value.restarts === 'number' && Array.isArray(value.dependsOn) && Array.isArray(value.waitingOn);
}

/** The post in `value` (frames scrubbed and bounded: services, log lines, text), or null when it is not one. */
export function parseEnvironmentPost(value: unknown): EnvironmentPost | null {
  if (!isRecord(value) || typeof value.pageId !== 'string' || value.pageId === '') return null;
  const pageId = value.pageId;
  if (value.kind === 'ack') {
    if (typeof value.id !== 'string' || typeof value.ok !== 'boolean') return null;
    return { kind: 'ack', pageId, id: value.id, ok: value.ok, ...(typeof value.reason === 'string' ? { reason: scrubCredentials(value.reason).slice(0, MAX_LOG_TEXT) } : {}) };
  }
  if (value.kind !== 'frame' || typeof value.seq !== 'number' || !Number.isFinite(value.seq)) return null;
  const view = value.view;
  if (!isRecord(view) || typeof view.id !== 'string' || !Array.isArray(view.services)) return null;
  const logs: EnvironmentLogLine[] = Array.isArray(value.logs)
    ? value.logs.slice(-MAX_LOG_LINES).flatMap((line: unknown): EnvironmentLogLine[] => {
        if (!isRecord(line) || typeof line.serviceId !== 'string' || typeof line.text !== 'string') return [];
        return [{ serviceId: scrubCredentials(line.serviceId), source: line.source === 'runtime' ? 'runtime' : 'output', text: scrubCredentials(line.text).slice(0, MAX_LOG_TEXT), ...(typeof line.at === 'number' ? { at: line.at } : {}) }];
      })
    : [];
  const bounded = { ...view, services: view.services.filter(validService).slice(0, MAX_SERVICES) };
  return { kind: 'frame', pageId, seq: value.seq, view: scrubbed(bounded) as unknown as EnvironmentView, logs };
}

interface Pending {
  resolve(): void;
  reject(error: Error): void;
  timer: unknown;
}

interface PageStream {
  pageId: string;
  stream: EventStream;
}

export function createEnvironmentChannel(options: EnvironmentChannelOptions = {}): EnvironmentChannel {
  const timeoutMs = options.commandTimeoutMs ?? COMMAND_TIMEOUT_MS;
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const open = new Set<ServerResponse>();
  /** In connect order; the last is the owner. */
  let pages: PageStream[] = [];
  const pending = new Map<string, Pending>();
  const listeners = new Set<() => void>();
  let latest: EnvironmentView | null = null;
  let tail: readonly EnvironmentLogLine[] = [];
  let lastSeq = -1;
  let closed = false;

  const owner = (): PageStream | undefined => pages[pages.length - 1];

  function notify(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A host's failing listener never breaks the channel.
      }
    }
  }

  function settle(id: string, ok: boolean, reason?: string): void {
    const waiting = pending.get(id);
    if (!waiting) return;
    pending.delete(id);
    clearTimer(waiting.timer);
    if (ok) waiting.resolve();
    else waiting.reject(new Error(reason ?? 'The launcher page refused the command.'));
  }

  /** The owner changed or went away: what belonged to it is gone. */
  function resetOwner(reason: string): void {
    for (const id of [...pending.keys()]) settle(id, false, reason);
    const hadView = latest !== null || tail.length > 0;
    latest = null;
    tail = [];
    lastSeq = -1;
    if (hadView) notify();
  }

  function command(kind: EnvironmentCommand['kind'], serviceId?: string): Promise<void> {
    if (closed) return Promise.reject(new Error('The launcher is stopped.'));
    const current = owner();
    if (!current) return Promise.reject(new Error('The launcher page is not connected.'));
    const id = randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimer(() => {
        pending.delete(id);
        reject(new Error(`The launcher page did not answer within ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      current.stream.send({ id, kind, ...(serviceId !== undefined ? { serviceId } : {}) });
    });
  }

  const control: LauncherEnvironmentControl = {
    view: () => latest,
    logs: () => tail,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    restart: (serviceId) => command('restart', serviceId),
    stopService: (serviceId) => command('stopService', serviceId),
    startService: (serviceId) => command('startService', serviceId),
    stopAll: () => command('stopAll'),
  };

  return {
    control,
    serveCommands(req, res, pageId) {
      const text = apiHeaders('text/plain; charset=utf-8');
      if (req.method !== 'GET') return sendText(req, res, 405, { ...text, Allow: 'GET' }, 'Method not allowed.');
      if (closed) return sendText(req, res, 410, text, 'The launcher is stopped.');
      if (!pageId) return sendText(req, res, 400, text, 'The page id is missing.');
      const previousOwner = owner()?.pageId;
      // A page that reconnects replaces its own earlier stream (without ending the run's view).
      const entry: PageStream = {
        pageId,
        stream: openEventStream(req, res, open, () => {
          const wasOwner = owner() === entry;
          pages = pages.filter((page) => page !== entry);
          if (wasOwner && !closed) resetOwner('The launcher page disconnected.');
        }),
      };
      pages = [...pages.filter((page) => page.pageId !== pageId), entry];
      if (previousOwner !== undefined && previousOwner !== pageId) resetOwner('The launcher page was replaced by a newer one.');
    },
    async serveEnvironment(req, res) {
      const text = apiHeaders('text/plain; charset=utf-8');
      if (req.method !== 'POST') return sendText(req, res, 405, { ...text, Allow: 'POST' }, 'Method not allowed.');
      if (closed) return sendText(req, res, 410, text, 'The launcher is stopped.');
      const body = await readBoundedBody(req, MAX_ENVIRONMENT_BYTES);
      if (body === null) return sendText(req, res, 413, text, 'The environment post is too large.');
      let post: EnvironmentPost | null = null;
      try {
        post = parseEnvironmentPost(JSON.parse(body.toString('utf8')));
      } catch {
        // Not JSON: the 400 below.
      }
      if (!post) return sendText(req, res, 400, text, 'Not an environment post.');
      // Only the owning page speaks for the environment; another page's post is accepted and ignored.
      if (post.pageId === owner()?.pageId) {
        if (post.kind === 'ack') settle(post.id, post.ok, post.reason);
        else if (post.seq > lastSeq) {
          lastSeq = post.seq;
          latest = post.view;
          tail = post.logs ?? [];
          notify();
        }
      }
      send(req, res, 204, text);
    },
    close() {
      closed = true;
      for (const stream of [...open]) stream.end();
      open.clear();
      pages = [];
      for (const id of [...pending.keys()]) settle(id, false, 'The launcher is stopped.');
      listeners.clear();
    },
  };
}
