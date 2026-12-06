/**
 * `GET /__bf/files`: write the files stream (filesStream.ts) as it is produced. Each line goes out as soon as its file was
 * read, and the next file is not read until the socket has taken the last line (backpressure), so a slow page never makes
 * the launcher hold the project in memory. A failure before the plan is a plain 500; one after it destroys the connection
 * (`launcher.ts` `handler`), and a stream with no `end` line is what the page reads as cut short.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { encodeFilesLine, FILES_CONTENT_TYPE, type FilesLine } from '../filesStream.js';
import { apiHeaders } from './previewHeaders.js';

/** Resolves once `res` can take more writes, or is gone. */
function drained(res: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      res.off('drain', done);
      res.off('close', done);
      resolve();
    };
    res.once('drain', done);
    res.once('close', done);
  });
}

export async function serveFilesStream(req: IncomingMessage, res: ServerResponse, lines: AsyncIterable<FilesLine>): Promise<void> {
  const iterator = lines[Symbol.asyncIterator]();
  try {
    // The walk and the plan happen before the first byte: a project that cannot be read is an error answer, not a cut stream.
    let step = await iterator.next();
    res.writeHead(200, apiHeaders(FILES_CONTENT_TYPE));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    let open = true;
    res.on('close', () => void (open = false));
    for (; !step.done && open; step = await iterator.next()) {
      if (!res.write(encodeFilesLine(step.value))) await drained(res);
    }
    res.end();
  } finally {
    await iterator.return?.();
  }
}
