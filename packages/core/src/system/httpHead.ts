/**
 * The head of an HTTP/1.1 response read off a raw {@link ByteChannel}: what a
 * WebSocket client (webSocketClient.ts) and a Node program's upgrade request
 * (`http.request` with `Upgrade:`, node/http/upgradeRequest.ts) both wait for
 * before the connection carries something else. One parser, two callers.
 */
import type { ByteChannel } from './types.js';

const HEAD_END = [13, 10, 13, 10];

export function indexOfHeadEnd(bytes: Uint8Array): number {
  outer: for (let i = 0; i + 3 < bytes.length; i++) {
    for (let j = 0; j < 4; j++) if (bytes[i + j] !== HEAD_END[j]) continue outer;
    return i;
  }
  return -1;
}

export interface ParsedHead {
  status: number;
  statusText: string;
  /** Names lower-cased; a repeated header keeps its last value. */
  headers: Record<string, string>;
  /** Every `Set-Cookie` value, when there is one: the only header whose repeats must all survive. */
  cookies?: string[];
}

export function parseHead(text: string): ParsedHead {
  const [statusLine = '', ...lines] = text.split('\r\n');
  const headers: Record<string, string> = {};
  const cookies: string[] = [];
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    headers[name] = line.slice(colon + 1).trim();
    if (name === 'set-cookie') cookies.push(headers[name]);
  }
  const status = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\s*(.*)$/.exec(statusLine);
  return { status: Number(status?.[1] ?? 0), statusText: status?.[2] ?? '', headers, ...(cookies.length > 0 ? { cookies } : {}) };
}

export function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export interface ResponseHead extends ParsedHead {
  /** Bytes that arrived in the same read, after the head. */
  rest: Uint8Array;
  /**
   * The connection past the head. Bytes after `rest` arrive on its `onData`,
   * held until the first listener attaches, so the gap between this promise
   * settling and a reader subscribing loses nothing.
   */
  channel: ByteChannel;
}

/** Read the head off `channel`; undefined when the other end hung up before sending one. */
export function readResponseHead(channel: ByteChannel): Promise<ResponseHead | undefined> {
  return new Promise((resolve) => {
    let buffered: Uint8Array = new Uint8Array(0);
    let settled = false;
    const listeners = new Set<(data: Uint8Array) => void>();
    const early: Uint8Array[] = [];

    const past: ByteChannel = {
      send: (data) => channel.send(data),
      close: () => channel.close(),
      manualFlowControl: () => channel.manualFlowControl(),
      consumed: (bytes) => channel.consumed(bytes),
      onConsumed: (listener) => channel.onConsumed(listener),
      onClose: (listener) => channel.onClose(listener),
      onData(listener) {
        listeners.add(listener);
        for (const bytes of early.splice(0)) listener(bytes);
        return () => listeners.delete(listener);
      },
      get closed() {
        return channel.closed;
      },
    };

    channel.onData((bytes) => {
      if (settled) {
        if (listeners.size) for (const listener of [...listeners]) listener(bytes);
        else early.push(bytes);
        return;
      }
      buffered = concatBytes([buffered, bytes]);
      const end = indexOfHeadEnd(buffered);
      if (end < 0) return;
      settled = true;
      resolve({ ...parseHead(new TextDecoder().decode(buffered.subarray(0, end))), rest: buffered.slice(end + 4), channel: past });
    });
    channel.onClose(() => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    });
  });
}
