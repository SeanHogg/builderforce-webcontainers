/**
 * `serveFilesStream` (`filesRoute.ts`) over a real HTTP socket: backpressure, a failure after the plan, HEAD, and a client
 * that leaves at any point (during the walk, or while the socket is full) without leaving the handler hanging.
 */
import { EventEmitter } from 'node:events';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeFilesLine, type FilesLine } from '../../src/launcher/filesStream.js';
import { readFilesStream } from '../../src/launcher/page/filesClient.js';
import { serveFilesStream } from '../../src/launcher/server/filesRoute.js';

const plan: FilesLine = { kind: 'plan', root: '/p', totalFiles: 1, totalBytes: 1, folders: [], skipped: [] };
const end: FilesLine = { kind: 'end', skipped: [], capped: 0 };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A server whose one route is `serveFilesStream` over `lines`; `settled` resolves when the handler returns, `errors` collects reported failures. */
async function serve(lines: AsyncIterable<FilesLine>) {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => void (settle = resolve));
  const errors: unknown[] = [];
  const server: Server = createServer((req, res) => {
    serveFilesStream(req, res, lines, (error) => errors.push(error))
      .catch((error: unknown) => {
        errors.push(error);
        if (res.headersSent) res.destroy();
        else res.writeHead(500).end();
      })
      .finally(settle);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  return { port: (server.address() as AddressInfo).port, settled, errors };
}

/** An iterable over `iterator` that records whether it was returned. */
function iterableOf(iterator: AsyncIterator<FilesLine>): AsyncIterable<FilesLine> {
  return { [Symbol.asyncIterator]: () => iterator };
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('serveFilesStream', () => {
  it('writes each line as ndjson', async () => {
    async function* lines(): AsyncGenerator<FilesLine> {
      yield plan;
      yield end;
    }
    const { port } = await serve(iterableOf(lines()));
    const response = await fetch(`http://127.0.0.1:${port}/`);
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    expect(await response.text()).toBe(encodeFilesLine(plan) + encodeFilesLine(end));
  });

  it('regression: the next batch is not read until the socket has drained', async () => {
    // A fake response whose write() refuses (returns false) until the test emits 'drain': no real socket buffer involved.
    const total = 5;
    let produced = 0;
    async function* lines(): AsyncGenerator<FilesLine> {
      yield plan;
      for (let i = 0; i < total; i++) {
        produced++;
        yield { kind: 'file', path: `f${i}`, content: 'x' };
      }
      yield end;
    }
    const res = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
      writeHead: vi.fn(),
      written: [] as string[],
      write(chunk: string) {
        this.written.push(chunk);
        return false; // the socket is full until 'drain'
      },
      end() {
        this.writableEnded = true;
      },
    });
    const done = serveFilesStream({ method: 'GET' } as IncomingMessage, res as unknown as ServerResponse, lines());
    await sleep(50);
    expect(res.written).toEqual([encodeFilesLine(plan)]); // the plan is written; the first file is not even read
    expect(produced).toBe(0);
    await sleep(50);
    expect(produced).toBe(0); // still waiting for drain
    // Each drain lets exactly one more line be read and written.
    for (let i = 1; i <= total; i++) {
      res.emit('drain');
      await sleep(20);
      expect(produced).toBe(i);
      expect(res.written).toHaveLength(i + 1);
    }
    res.emit('drain'); // the end line is written, then one more drain finishes the stream
    await sleep(20);
    res.emit('drain');
    await done;
    expect(res.written.at(-1)).toBe(encodeFilesLine(end));
    expect(res.writableEnded).toBe(true);
  });

  it('regression: an error after the plan destroys the connection: the client sees no end line, and reading rejects', async () => {
    async function* lines(): AsyncGenerator<FilesLine> {
      yield plan;
      await sleep(20);
      throw new Error('read failed');
    }
    const { port, errors } = await serve(iterableOf(lines()));
    const response = await fetch(`http://127.0.0.1:${port}/`);
    await expect(readFilesStream(response)).rejects.toThrow();
    expect(errors).toHaveLength(1);
  });

  it('regression: an error before the plan is a plain 500', async () => {
    async function* lines(): AsyncGenerator<FilesLine> {
      throw new Error('cannot read the project');
    }
    const { port } = await serve(iterableOf(lines()));
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(500);
  });

  it('regression: HEAD answers the headers with no body, reads only up to the plan, and closes the stream', async () => {
    const returned = vi.fn(async () => ({ done: true as const, value: undefined }));
    let pulled = 0;
    const iterator: AsyncIterator<FilesLine> = {
      next: async () => ({ done: false, value: pulled++ === 0 ? plan : end }),
      return: returned,
    };
    const { port, settled } = await serve(iterableOf(iterator));
    const response = await fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    expect(await response.text()).toBe('');
    await settled;
    expect(pulled).toBe(1);
    expect(returned).toHaveBeenCalledTimes(1);
  });

  it('regression: a client that leaves during the walk settles the handler at once, and the stream is returned (the walk is not waited for)', async () => {
    let started!: () => void;
    const walking = new Promise<void>((resolve) => void (started = resolve));
    const returned = vi.fn(async () => ({ done: true as const, value: undefined }));
    const iterator: AsyncIterator<FilesLine> = {
      next: () => {
        started();
        return new Promise<IteratorResult<FilesLine>>(() => undefined); // the walk never ends
      },
      return: returned,
    };
    const { port, settled } = await serve(iterableOf(iterator));
    const req = request({ host: '127.0.0.1', port });
    req.on('error', () => undefined);
    req.end();
    await walking;
    req.destroy();
    await settled;
    expect(returned).toHaveBeenCalledTimes(1);
  });

  it('regression: a client that leaves while the socket is full settles the handler and returns the stream', async () => {
    const returned = vi.fn(async () => ({ done: true as const, value: undefined }));
    let produced = 0;
    const iterator: AsyncIterator<FilesLine> = {
      next: async () => ({ done: false, value: produced++ === 0 ? plan : { kind: 'file', path: `f${produced}`, content: 'x'.repeat(1_000_000) } }),
      return: returned,
    };
    const { port, settled } = await serve(iterableOf(iterator));
    const req = request({ host: '127.0.0.1', port });
    req.on('error', () => undefined);
    const response = await new Promise<import('node:http').IncomingMessage>((resolve) => void req.on('response', resolve).end());
    response.pause();
    await sleep(300); // the server is now waiting for the drain
    req.destroy();
    await settled;
    expect(returned).toHaveBeenCalledTimes(1);
  });
});
