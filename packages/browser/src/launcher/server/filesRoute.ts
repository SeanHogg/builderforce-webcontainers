/**
 * `GET /__bf/files`: write the files stream (filesStream.ts) as it is produced. Each line goes out as soon as its file was
 * read, and the next file is not read until the socket has taken the last line (backpressure: a write that returned false
 * waits until the bytes are really on the socket and it has room: the socket's own 'drain' when it is full, a tick for bytes
 * Node 26 still holds corked in the response, never the response's 'drain' alone, which Node 26 swallows when the socket
 * drains first), so a slow page never makes the launcher hold the project in memory. A failure before the plan is a plain 500;
 * one after it destroys the connection
 * (`launcher.ts` `handler`), and a stream with no `end` line is what the page reads as cut short.
 *
 * A client that goes away stops the handler at once, wherever it is (waiting for the walk, for the next file, or for the
 * socket to drain): the stream is closed, and a walk it was waiting on is left to finish for whoever else shares it.
 */
import type { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { encodeFilesLine, FILES_CONTENT_TYPE, type FilesLine } from '../filesStream.js';
import { apiHeaders } from './previewHeaders.js';

/**
 * Resolves on the first of `events` on `primary`, or on `secondaryEvents` (default 'close') on `secondary`, and removes every
 * listener it added.
 */
function eventOf(primary: EventEmitter, events: string[], secondary?: EventEmitter, secondaryEvents: string[] = ['close']): Promise<void> {
  return new Promise((resolve) => {
    const watched: [EventEmitter, string][] = events.map((event) => [primary, event]);
    if (secondary) for (const event of secondaryEvents) watched.push([secondary, event]);
    const done = (): void => {
      for (const [emitter, event] of watched) emitter.off(event, done);
      resolve();
    };
    for (const [emitter, event] of watched) emitter.once(event, done);
  });
}

/**
 * Writes `line`, and resolves once the bytes have really reached the socket and it has room, or the connection is gone. A
 * write that returned true, or to a response that is gone, resolves at once. Otherwise three things can hold the bytes:
 * the socket itself (`writableNeedDrain`: wait for the SOCKET's 'drain'), the response (Node 26 corks the response and keeps
 * chunks in its own buffer until a nextTick, so the socket still looks empty: wait one macrotask for that uncork, then for
 * any progress on the response or socket), or nothing (the socket has them and has room: done). The response's own 'drain'
 * is never the only thing awaited, because Node 26 drops it when the socket empties first. Without a usable socket the
 * response's 'drain' is all there is. 'close' always ends a wait.
 */
async function writeLine(res: ServerResponse, line: string): Promise<void> {
  if (res.destroyed || res.writableEnded || res.write(line)) return;
  for (let tick = 0; ; tick++) {
    if (res.destroyed || res.writableEnded) return;
    const socket = res.socket;
    if (!socket || socket.destroyed) return eventOf(res, ['drain', 'close']);
    if (socket.writableNeedDrain) {
      await eventOf(socket, ['drain', 'close'], res);
      continue;
    }
    const heldByResponse = res.writableLength - socket.writableLength; // corked in the response, not yet on the socket
    if (!(heldByResponse > 0)) return; // the socket has the bytes and room: Node 26 may never emit the response's 'drain'
    if (tick === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve)); // let the response's uncork tick run
      continue;
    }
    await eventOf(res, ['drain', 'close'], socket, ['drain', 'close']); // still held after a tick: wait for any progress
  }
}

const CLOSED = Symbol('closed');

/** `onError` hears a failure of a stream nobody is waiting on any more (the client left), which has no response to carry it. */
export async function serveFilesStream(req: IncomingMessage, res: ServerResponse, lines: AsyncIterable<FilesLine>, onError: (error: unknown) => void = () => undefined): Promise<void> {
  const iterator = lines[Symbol.asyncIterator]();
  // Before the first await: a client that leaves during the walk is heard.
  const closed = new Promise<typeof CLOSED>((resolve) => void res.once('close', () => resolve(CLOSED)));
  let abandoned = false;
  /** The next line, or null once the client is gone (the step still in flight is left to finish and its failure reported). */
  const next = async (): Promise<IteratorResult<FilesLine> | null> => {
    const pending = iterator.next();
    const result = await Promise.race([pending, closed]);
    if (result !== CLOSED) return result;
    abandoned = true;
    pending.catch(onError);
    return null;
  };
  try {
    // The walk and the plan happen before the first byte: a project that cannot be read is an error answer, not a cut stream.
    let step = await next();
    if (!step || res.destroyed) return;
    res.writeHead(200, apiHeaders(FILES_CONTENT_TYPE));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    while (step && !step.done && !res.destroyed) {
      await writeLine(res, encodeFilesLine(step.value));
      if (res.destroyed) break;
      step = await next();
    }
    if (!res.destroyed) res.end();
  } finally {
    // An abandoned step is still running: return() queues behind it, so it is not waited for.
    const returned = iterator.return?.();
    if (abandoned) void returned?.catch(onError);
    else await returned;
  }
}
