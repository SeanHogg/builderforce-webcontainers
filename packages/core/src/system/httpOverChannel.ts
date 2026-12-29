/**
 * One HTTP/1.1 exchange over a raw {@link ByteChannel}: how the page reaches a server it knows only as a TCP port (a
 * container's). The connection is closed after the response, so its end can also mark the end of the body.
 */
import { concatBytes, readResponseHead, type ResponseHead } from './httpHead.js';
import { pushStream, textResponse, type PushStream } from './httpStream.js';
import { joinChannels } from './byteChannel.js';
import type { ByteChannel, HttpRequestData, HttpStreamResponse } from './types.js';

const CRLF = '\r\n';
const MAX_CHUNK_LINE = 1024;
const BODILESS_STATUS: ReadonlySet<number> = new Set([204, 304]);
/** Headers this exchange decides itself. */
const OWN_HEADERS: ReadonlySet<string> = new Set(['connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade', 'accept-encoding']);
/** The connection's own headers: the caller sees a decoded body, not this connection. */
const HOP_HEADERS: ReadonlySet<string> = new Set(['connection', 'transfer-encoding', 'keep-alive']);

const isPlain = (text: string) => !/[\r\n\0]/.test(text);

/** The request line and headers as bytes. A header that could start another line is left out. */
function headBytes(request: HttpRequestData, headers: ReadonlyArray<readonly [name: string, value: string]>, host: string): Uint8Array {
  if (!isPlain(request.url) || !/^[A-Z]+$/i.test(request.method)) throw new Error('The request line is not valid.');
  const plain = headers.filter(([name, value]) => isPlain(name) && isPlain(value));
  const named = plain.some(([name]) => name.toLowerCase() === 'host') ? plain : [['Host', host] as const, ...plain];
  return new TextEncoder().encode(`${request.method} ${request.url} HTTP/1.1${CRLF}${named.map(([name, value]) => `${name}: ${value}${CRLF}`).join('')}${CRLF}`);
}

function requestBytes(request: HttpRequestData, host: string): Uint8Array {
  const headers = Object.entries(request.headers).filter(([name, value]) => !OWN_HEADERS.has(name.toLowerCase()));
  const length = request.body?.byteLength ?? 0;
  if (length > 0 || !['GET', 'HEAD'].includes(request.method)) headers.push(['Content-Length', String(length)]);
  // The preview hands bodies on as they are, so they must not arrive compressed.
  headers.push(['Accept-Encoding', 'identity'], ['Connection', 'close']);
  return concatBytes([headBytes(request, headers, host), ...(request.body ? [request.body] : [])]);
}

/** Turns the bytes of a body into its content. `write` returns true once the body is complete. */
interface BodyDecoder {
  write(bytes: Uint8Array, emit: (content: Uint8Array) => void): boolean;
  /** Whether the connection's end is a proper end of the body. */
  readonly endsWithConnection: boolean;
}

function lengthDecoder(length: number): BodyDecoder {
  let left = length;
  return {
    endsWithConnection: false,
    write(bytes, emit) {
      const content = bytes.subarray(0, left);
      left -= content.byteLength;
      emit(content);
      return left === 0;
    },
  };
}

const untilClose: BodyDecoder = {
  endsWithConnection: true,
  write(bytes, emit) {
    emit(bytes);
    return false;
  },
};

function chunkedDecoder(): BodyDecoder {
  let state: 'size' | 'data' | 'data-end' | 'trailer' = 'size';
  let line = '';
  let left = 0;
  /** Reads up to a line end; undefined while the line is not whole. */
  const takeLine = (bytes: Uint8Array, from: number): { text?: string; next: number } => {
    const end = bytes.indexOf(10, from);
    line += String.fromCharCode(...bytes.subarray(from, end < 0 ? Math.min(bytes.length, from + MAX_CHUNK_LINE + 1) : end));
    if (line.length > MAX_CHUNK_LINE) throw new Error('A chunk line is too long.');
    if (end < 0) return { next: bytes.length };
    const text = line.replace(/\r$/, '');
    line = '';
    return { text, next: end + 1 };
  };
  return {
    endsWithConnection: false,
    write(bytes, emit) {
      let at = 0;
      while (at < bytes.length) {
        if (state === 'data') {
          const content = bytes.subarray(at, at + left);
          emit(content);
          at += content.byteLength;
          left -= content.byteLength;
          if (left === 0) state = 'data-end';
          continue;
        }
        const { text, next } = takeLine(bytes, at);
        at = next;
        if (text === undefined) return false;
        if (state === 'data-end') state = 'size';
        else if (state === 'trailer') {
          if (text === '') return true;
        } else {
          const size = /^([0-9a-f]+)\s*(?:;.*)?$/i.exec(text);
          if (!size) throw new Error('A chunk has no valid size.');
          left = parseInt(size[1]!, 16);
          state = left === 0 ? 'trailer' : 'data';
        }
      }
      return false;
    },
  };
}

function decoderFor(head: ResponseHead): BodyDecoder {
  if (/\bchunked\b/i.test(head.headers['transfer-encoding'] ?? '')) return chunkedDecoder();
  const length = head.headers['content-length'];
  return length !== undefined && /^\d+$/.test(length) ? lengthDecoder(Number(length)) : untilClose;
}

/** Reads the body into `body`, crediting the sender only as the reader keeps up. */
function pumpBody(head: ResponseHead, body: PushStream): void {
  const { channel } = head;
  const decoder = decoderFor(head);
  const finish = (error?: unknown) => {
    if (error === undefined) body.end();
    else body.fail(error);
    channel.close();
  };
  const accept = (bytes: Uint8Array) => {
    if (body.done) return;
    try {
      const complete = decoder.write(bytes, (content) => void body.push(content.slice()));
      if (complete) finish();
    } catch (error) {
      finish(error);
    }
    void body.ready().then(() => channel.consumed(bytes.byteLength));
  };
  if (head.headers['content-length'] === '0') return finish();
  if (head.rest.byteLength > 0) accept(head.rest);
  channel.onData(accept);
  const closed = () => {
    if (!body.done) finish(decoder.endsWithConnection ? undefined : new Error('The server closed the connection before the response was complete.'));
  };
  channel.onClose(closed);
  if (channel.closed) closed();
}

/** `host` names the server in the `Host` header when the request has none. */
export async function requestOverChannel(channel: ByteChannel, request: HttpRequestData, host = 'localhost'): Promise<HttpStreamResponse> {
  channel.manualFlowControl();
  const reading = readResponseHead(channel);
  channel.send(requestBytes(request, host));
  const head = await reading;
  if (!head || head.status === 0) {
    channel.close();
    return textResponse(502, 'The server closed the connection without a response.');
  }
  const headers: HttpStreamResponse['headers'] = Object.fromEntries(Object.entries(head.headers).filter(([name]) => !HOP_HEADERS.has(name)));
  if (head.cookies) headers['set-cookie'] = head.cookies;
  const body = pushStream(() => channel.close());
  if (request.method === 'HEAD' || BODILESS_STATUS.has(head.status)) {
    body.end();
    channel.close();
  } else pumpBody(head, body);
  return { status: head.status, statusText: head.statusText, headers, body: body.stream };
}

/** Passes an upgrade request (a WebSocket's) on as it is; `socket` then carries the server's answer and all that follows. */
export function upgradeOverChannel(channel: ByteChannel, request: HttpRequestData, socket: ByteChannel, host = 'localhost'): void {
  channel.send(headBytes(request, Object.entries(request.headers), host));
  joinChannels(channel, socket);
}
