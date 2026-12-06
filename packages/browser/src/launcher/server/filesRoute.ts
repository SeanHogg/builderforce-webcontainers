/**
 * `GET /__bf/files`: write the files stream (filesStream.ts) as it is produced. Each line goes out as soon as its file was
 * read, and the next file is not read until the socket has taken the last line (backpressure: a write that returned false is
 * awaited by its own write callback, not the response's 'drain', which Node 26 swallows when the socket drains first), so a slow page never makes
 * the launcher hold the project in memory. A failure before the plan is a plain 500; one after it destroys the connection
 * (`launcher.ts` `handler`), and a stream with no `end` line is what the page reads as cut short.
 *
 * A client that goes away stops the handler at once, wherever it is (waiting for the walk, for the next file, or for the
 * socket to drain): the stream is closed, and a walk it was waiting on is left to finish for whoever else shares it.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { encodeFilesLine, FILES_CONTENT_TYPE, type FilesLine } from '../filesStream.js';
import { apiHeaders } from './previewHeaders.js';

/**
 * Writes `line`, and resolves once `res` can take more writes, or is gone (already, or when it closes). A write that
 * returned false is awaited by its own completion callback (called once the chunk is flushed to the socket, with or without
 * an error), raced against 'drain' and 'close': Node 26 swallows the response's 'drain' when the socket drains first, so
 * 'drain' alone can never come.
 */
function writeLine(res: ServerResponse, line: string): Promise<void> {
  return new Promise((resolve) => {
    if (res.destroyed || res.writableEnded) return resolve();
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      res.off('drain', done);
      res.off('close', done);
      resolve();
    };
    const full = !res.write(line, done);
    if (!full || settled) return done();
    res.once('drain', done);
    res.once('close', done);
  });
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
