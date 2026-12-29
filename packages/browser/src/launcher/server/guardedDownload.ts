/**
 * The launcher's GET of a file from a host IT named: https only, every hop's host checked against the caller's rule, at
 * most three redirects, `Authorization` never sent to another host, and the body read under a byte cap and a timeout.
 */

export interface GuardedDownloadRequest {
  url: string;
  headers?: Readonly<Record<string, string>>;
  /** Whether a hop may go to this host (lower case, no port). */
  allowsHost(host: string): boolean;
  maxBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface GuardedDownloadAnswer {
  status: number;
  headers: Headers;
  body: Buffer;
}

export type GuardedDownload = (request: GuardedDownloadRequest) => Promise<GuardedDownloadAnswer>;

/** The request was refused by the launcher's own rules, as opposed to a network failure. */
export class DownloadRefusedError extends Error {
  override readonly name = 'DownloadRefusedError';
}

const MAX_REDIRECTS = 3;
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

function checkedUrl(text: string, base: string | undefined, allowsHost: GuardedDownloadRequest['allowsHost']): URL {
  const url = URL.canParse(text, base) ? new URL(text, base) : undefined;
  if (!url) throw new DownloadRefusedError('The address is not valid.');
  if (url.protocol !== 'https:' || url.username || url.password || url.port !== '') throw new DownloadRefusedError(`Only plain https addresses are allowed, not ${url.origin}.`);
  if (!allowsHost(url.hostname)) throw new DownloadRefusedError(`The host ${url.hostname} is not allowed.`);
  return url;
}

async function readBody(response: Response, maxBytes: number): Promise<Buffer> {
  const tooLarge = () => new DownloadRefusedError(`The answer from ${new URL(response.url || 'https://unknown').hostname} is larger than ${maxBytes} bytes.`);
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > maxBytes) throw tooLarge(); // leaving the loop cancels the stream
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

export function createGuardedDownload(fetchImpl: typeof fetch = (input, init) => fetch(input, init)): GuardedDownload {
  return async ({ url, headers = {}, allowsHost, maxBytes, timeoutMs, signal }) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const abort = signal ? AbortSignal.any([deadline, signal]) : deadline;
    let target = checkedUrl(url, undefined, allowsHost);
    let sent = new Headers(headers);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await fetchImpl(target.href, { method: 'GET', headers: sent, redirect: 'manual', credentials: 'omit', signal: abort });
      const location = response.headers.get('location');
      if (!REDIRECTS.has(response.status) || !location) return { status: response.status, headers: response.headers, body: await readBody(response, maxBytes) };
      await response.body?.cancel();
      const next = checkedUrl(location, target.href, allowsHost);
      if (next.host !== target.host) {
        sent = new Headers(sent);
        sent.delete('authorization');
      }
      target = next;
    }
    throw new DownloadRefusedError(`${new URL(url).hostname} redirected more than ${MAX_REDIRECTS} times.`);
  };
}
