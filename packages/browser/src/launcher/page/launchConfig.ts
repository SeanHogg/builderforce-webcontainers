/**
 * The launcher page's link to its server: the per-launch token (from the URL's
 * fragment, forwarded as a header on every `/__bf/*` request), `launch.json`, the
 * project tree, and the change stream (read with `fetch`, since `EventSource`
 * cannot send the token header).
 */
import type { HostRelay } from '../../app/hostRelay.js';
import { launcherHostRelay } from './aiRelay.js';
import { readFilesStream } from './filesClient.js';
import type { FilesPlan, FilesProgress, FilesScan } from './launchProgress.js';
import { FILES_FIRST_PARAM, FILES_ONLY_PARAM, LAUNCH_PATHS, LAUNCH_TOKEN_HEADER, LAUNCH_TOKEN_PARAM, type LauncherReport, type LaunchInfo, type ProjectChange, type ProjectSnapshot } from '../protocol.js';

/** A launcher request the server answered with an error status (403: the token is not this launcher's). */
export class LaunchHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'LaunchHttpError';
  }
}

/** Whether `value` has the shape of a launch token. */
export function isLaunchToken(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value);
}

/** The token in a launch URL's fragment (`#token=…`), or null. */
export function readLaunchToken(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, '')).get(LAUNCH_TOKEN_PARAM);
  return isLaunchToken(token) ? token : null;
}

export type FetchLike = (input: string, init?: { headers?: Record<string, string>; signal?: AbortSignal; method?: string; body?: string }) => Promise<Response>;

/** One server-sent event: its `event` name (default `message`) and its `data`. */
export interface ServerEvent {
  event: string;
  data: string;
}

/**
 * Split server-sent-event text into complete events; what is left (an event not yet
 * terminated by a blank line) is returned as `rest`, to prepend to the next chunk.
 */
export function parseServerEvents(buffer: string): { events: ServerEvent[]; rest: string } {
  const normalized = buffer.replace(/\r\n?/g, '\n');
  const blocks = normalized.split('\n\n');
  const rest = blocks.pop() ?? '';
  const events: ServerEvent[] = [];
  for (const block of blocks) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':') || line === '') continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (data.length > 0) events.push({ event, data: data.join('\n') });
  }
  return { events, rest };
}

export interface ChangeHandlers {
  change(change: ProjectChange): void;
  /** The server reported a watch failure, or the stream ended or failed. */
  error(message: string): void;
  /** The stream is open: the server is watching, and a file changed from now on is sent. */
  connected?(): void;
  /** The server cannot be reached any more: the request never got an answer, or the stream broke after it started. It does not reconnect. */
  lost?(): void;
}

export interface LaunchClient {
  launch(): Promise<LaunchInfo>;
  /**
   * The project tree, the `first` folders read before the rest; with `only`, nothing but those folders (and their linked packages) and the workspace root's shared files.
   * The answer is a stream (filesStream.ts): `onPlan` hears what is coming, `onProgress` the files as they arrive (at most every 100 ms and every 1%, and once at the end).
   */
  files(first?: readonly string[], options?: { only?: boolean }, onProgress?: (progress: FilesProgress) => void, onPlan?: (plan: FilesPlan) => void, onScan?: (scan: FilesScan) => void): Promise<ProjectSnapshot>;
  /** Follow the change stream until `signal` aborts; resolves when it ends. */
  followChanges(handlers: ChangeHandlers, signal: AbortSignal): Promise<void>;
  /**
   * The model relay through this launch's `/__bf/ai` (the token stays inside the client). Given the launch info, `fetchSource`
   * exists only when the host supplied a live-source handler (`info.sourceRelay`).
   */
  hostRelay(info?: { sourceRelay?: boolean }): HostRelay;
  /** Tell the launcher (`POST /__bf/report`): it writes the diagnostics folder and calls the host's callbacks. */
  report(report: LauncherReport): Promise<void>;
}

export function createLaunchClient(token: string, fetchImpl: FetchLike = (input, init) => fetch(input, init)): LaunchClient {
  const headers = { [LAUNCH_TOKEN_HEADER]: token };
  async function getJson<T>(path: string): Promise<T> {
    const response = await fetchImpl(path, { headers });
    if (!response.ok) throw new LaunchHttpError(`${path} answered ${response.status}: ${await response.text()}`, response.status);
    return (await response.json()) as T;
  }
  return {
    launch: () => getJson<LaunchInfo>(LAUNCH_PATHS.launch),
    async files(first = [], options = {}, onProgress, onPlan, onScan) {
      const query = new URLSearchParams([...first.map((folder) => [FILES_FIRST_PARAM, folder]), ...(options.only ? [[FILES_ONLY_PARAM, '1']] : [])]).toString();
      const path = query ? `${LAUNCH_PATHS.files}?${query}` : LAUNCH_PATHS.files;
      const response = await fetchImpl(path, { headers });
      if (!response.ok) throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
      return readFilesStream(response, { onProgress, onPlan, onScan });
    },
    hostRelay: (info) => launcherHostRelay(token, undefined, { sourceRelay: info === undefined || info.sourceRelay === true }),
    async report(report) {
      const response = await fetchImpl(LAUNCH_PATHS.report, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(report) });
      if (!response.ok) throw new Error(`${LAUNCH_PATHS.report} answered ${response.status}`);
    },
    async followChanges(handlers, signal) {
      // `unreachable`: no answer yet, or the answer's body broke: the server is gone. A bad status is an answer (not lost).
      let unreachable = true;
      try {
        const response = await fetchImpl(LAUNCH_PATHS.changes, { headers, signal });
        unreachable = false;
        if (!response.ok || !response.body) throw new Error(`${LAUNCH_PATHS.changes} answered ${response.status}`);
        handlers.connected?.(); // the server subscribed its watch before answering (pageRoutes.ts `serveChanges`)
        unreachable = true;
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const parsed = parseServerEvents(buffer + value);
          buffer = parsed.rest;
          for (const event of parsed.events) {
            const data = JSON.parse(event.data) as ProjectChange & { message?: string };
            if (event.event === 'error') handlers.error(data.message ?? event.data);
            else handlers.change(data);
          }
        }
        if (!signal.aborted) {
          handlers.error('The change stream ended.');
          handlers.lost?.();
        }
      } catch (error) {
        if (signal.aborted) return;
        handlers.error(error instanceof Error ? error.message : String(error));
        if (unreachable && !(error instanceof SyntaxError)) handlers.lost?.();
      }
    },
  };
}
