/**
 * One server-sent-event response, opened the one way: headers, the `: connected` comment, a heartbeat so proxies and
 * the page see the stream is alive, and registration in the owner's set so `close()` can end it. Used by the change
 * stream (`pageRoutes.ts`) and the command stream (`environmentChannel.ts`).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { apiHeaders } from './previewHeaders.js';

/** How often an idle stream sends a comment. */
export const HEARTBEAT_MS = 15_000;

export interface EventStream {
  /** One event: `data:` is `JSON.stringify(data)`, with an `event:` name when given. */
  send(data: unknown, event?: string): void;
  /** End the response (its close handler runs). */
  close(): void;
}

/** Open `res` as an event stream held in `streams` until it closes; `onEnd` runs once when it does. */
export function openEventStream(req: IncomingMessage, res: ServerResponse, streams: Set<ServerResponse>, onEnd?: () => void): EventStream {
  res.writeHead(200, { ...apiHeaders('text/event-stream; charset=utf-8'), Connection: 'keep-alive' });
  res.write(': connected\n\n');
  const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
  streams.add(res);
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    clearInterval(heartbeat);
    streams.delete(res);
    onEnd?.();
  };
  req.on('close', end);
  res.on('close', end);
  return {
    send: (data, event) => void res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`),
    close: () => void res.end(),
  };
}
