import {
  PREVIEW_ID,
  attachProofOf,
  ingressRoutesOf,
  isPortPath,
  isWireReply,
  previewPrefix,
  type AttachProof,
  type RequestOrigin,
  type WireAttached,
  type WireCancel,
  type WireResponse,
} from './protocol.js';
import type { AttachClient, AttachMode, IngressRejection } from './swBindings.js';
import { createIngressGuard } from './swGuard.js';
import { createSwIngressTable } from './swIngressTable.js';
import { notRunningPage, type NotRunningReason } from './swNotRunningPage.js';
import { createPortDrain } from './swPortDrain.js';

export type { LookupRequest } from './swGuard.js';
import { DEFAULT_MAX_BODY_BYTES, readBoundedBody, type BodySource } from './swBody.js';

export { attachModeOf, type AttachClient, type AttachMode, type AttachRefusal, type IngressRejection } from './swBindings.js';
export { DEFAULT_MAX_BODY_BYTES, readBoundedBody, type BodySource } from './swBody.js';

/** The part of MessagePort the router uses — a fake in tests, a real port in the worker. */
export interface PortLike {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  /** Closed when the worker refuses the port. */
  close?(): void;
}

export interface PreviewTarget {
  id: string;
  path: string;
  search: string;
  /** A port request a preview page made (see `RequestOrigin`): forwarded to the page side, which decides who the page acts as. */
  from?: RequestOrigin;
}

/** The parts of a request a virtual server needs (method, headers, body). */
export interface RequestDetails {
  method: string;
  headers: Record<string, string>;
  body: ArrayBuffer | null;
}

export interface RoutedResponse {
  status: number;
  headers: Record<string, string>;
  /** A stream when the page streams the body (a virtual server's response): chunks arrive as the server writes them. */
  body: string | ArrayBuffer | ReadableStream<Uint8Array> | null;
}

export interface SwRouterOptions {
  /** The worker registration's scope path (`/__bfwc/` or `/`). */
  scopePath: string;
  /**
   * Ask open pages to re-attach `id` (the worker restarted and lost its ports). May return how many pages it asked: a navigation that
   * finds no port then says whether any page was there to answer (0 = no Builderforce tab open).
   */
  requestReattach(id: string): Promise<number | void> | number | void;
  /** How long a page has to take up (accept or answer) one request; past it the page is presumed gone and its port is released. */
  timeoutMs?: number;
  /**
   * How long a request may wait for its response head in all, counted from when it was routed (a dev server compiling
   * a route; the acknowledgement only swaps the clock that applies, it never extends it). Default 290 s,
   * just under the ~5-minute ceiling browsers put on a service worker's fetch event, so the preview gets a readable
   * 504 rather than a network error. Past it the request is cancelled; the port stays.
   */
  responseTimeoutMs?: number;
  /** How long to wait for a page to re-attach before giving up. */
  reattachWaitMs?: number;
  /** How long a top-level NAVIGATION waits for a page to re-attach (default 15 s): the tab that runs the preview was just backgrounded by opening this one, so it reconnects slowly. */
  navigationReattachWaitMs?: number;
  /** While a navigation waits, how often pages are asked again to re-attach (default 2 s). */
  reattachRetryMs?: number;
  /** The largest request body a virtual server is handed (default 32 MiB); larger is 413. */
  maxBodyBytes?: number;
  /** Who registered the worker (`attachModeOf(scriptUrl)`); default `same-origin`. */
  attachMode?: AttachMode;
  /** `clients.get(id)`. Without it every unbound client is refused and a live attach binding never moves. */
  getClient?(clientId: string): Promise<AttachClient | undefined>;
  /** Told about every refused attach or request. Its failures are ignored. */
  onReject?(rejection: IngressRejection): void;
  /** The clock for cached client verdicts (tests). */
  now?(): number;
}

const TEXT = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' };

/**
 * Request routing for the preview service worker, with no worker globals in it.
 *
 * Browsers stop idle service workers at will, and a stopped worker forgets every
 * MessagePort it held. So a request for an unknown preview id is not a 404: the
 * router asks open pages to re-attach and waits briefly. A port that stops
 * answering (its tab closed) is dropped on timeout, so the NEXT request goes
 * through the re-attach path instead of timing out forever.
 *
 * Two timers keep liveness apart from server latency. The page acknowledges every
 * request (`accepted`) as it hands it to its server; until then `timeoutMs` runs,
 * and on expiry the page is presumed gone (504, port released). Once accepted, a
 * slow server (a dev server compiling a route) gets `responseTimeoutMs` instead;
 * on expiry only that request fails (504, cancelled on the page) and the port and
 * its other requests are untouched. A page that never acknowledges (an older one)
 * is held to `timeoutMs` alone.
 *
 * A virtual server's response streams: the page sends the head (`streaming`),
 * then `chunk` messages and an `end`, and the router answers the fetch with a
 * ReadableStream fed by them. The timeout covers only the wait for the head (an
 * event stream may stay open indefinitely); cancelling the stream (the preview
 * closed its EventSource) tells the page to hang up on the server.
 *
 * Routing integrity (W10 control 2) is decided by the guard (`swGuard`):
 * `acceptAttach`, `admit` and the client lookup; `readBody` caps request bodies.
 */
export function createSwRouter(options: SwRouterOptions) {
  const prefix = previewPrefix(options.scopePath);
  const timeoutMs = options.timeoutMs ?? 30_000;
  const responseTimeoutMs = options.responseTimeoutMs ?? 290_000;
  const reattachWaitMs = options.reattachWaitMs ?? 3_000;
  const navigationReattachWaitMs = options.navigationReattachWaitMs ?? 15_000;
  const reattachRetryMs = options.reattachRetryMs ?? 2_000;
  const ports = new Map<string, PortLike>();
  const waiters = new Map<string, Array<(port: PortLike) => void>>();
  const pending = new Map<number, (response: WireResponse) => void>();
  /** Per request the page has not yet answered: what to do when it accepts (swaps the take-up clock for the response clock). */
  const acceptances = new Map<number, () => void>();
  const streams = new Map<number, ReadableStreamDefaultController<Uint8Array>>();
  /** Attaches the guard is still judging, per preview id. */
  const attaching = new Map<string, number>();
  let nextId = 0;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const guard = createIngressGuard({
    ...options,
    previewIdOf: (url) => match(url)?.id ?? null,
    // A virtual-server page the worker forgot (restart) gets its absolute-URL remap back.
    onIdentified: (clientId, url) => {
      const target = match(url);
      if (target) rememberClient(clientId, target);
    },
    hasRemap: (clientId) => clientServers.has(clientId),
  });

  /** Answer what is still in flight on a port that is going away: a 502 for a request, an error for a stream. */
  function failInFlight(port: PortLike): void {
    for (const reqId of drain.inflightOf(port)) {
      const answer = pending.get(reqId);
      pending.delete(reqId);
      acceptances.delete(reqId);
      answer?.({ type: 'response', reqId, status: 502, headers: TEXT, body: 'The preview detached before it answered.' });
      streams.get(reqId)?.error(new Error('The preview detached.')); // a no-op on a stream that already closed
      streams.delete(reqId);
    }
  }

  /** Stop listening to `port`, close it, and fail whatever is still in flight on it. */
  function closePort(port: PortLike): void {
    failInFlight(port);
    drain.forget(port);
    port.onmessage = null;
    port.close?.();
  }

  /** Requests in flight on a port an attach replaced finish on it (`swPortDrain`); it closes after the last. */
  const drain = createPortDrain<PortLike>(closePort);

  /** Drop `port` for `id`: forget it, stop listening and close it. Every removal goes through here. */
  function releasePort(id: string, port: PortLike): void {
    if (ports.get(id) === port) ports.delete(id);
    closePort(port);
  }

  /**
   * Install a port `acceptAttach` has admitted (acknowledging `nonce` on it). The
   * port it replaces is retired, not cut off: a request in flight on it is still answered.
   */
  function attach(id: string, port: PortLike, nonce: string): void {
    const previous = ports.get(id);
    if (previous && previous !== port) {
      ports.delete(id);
      drain.retire(previous, id);
    }
    ports.set(id, port);
    port.onmessage = (event) => {
      const reply = event.data;
      const routes = ingressRoutesOf(reply);
      // Only the current port speaks for the preview's routes; a retired one is only finishing its requests.
      if (routes) return ports.get(id) === port ? ingress.set(id, routes) : undefined;
      if (!isWireReply(reply)) return;
      if (!drain.owns(port, reply.reqId)) return; // a port answers only the requests sent on it
      if (reply.type === 'accepted') return acceptances.get(reply.reqId)?.(); // the page is alive: the response clock starts
      if (reply.type === 'response') {
        pending.get(reply.reqId)?.(reply);
        pending.delete(reply.reqId);
        if (!reply.streaming) drain.settle(port, reply.reqId);
        return;
      }
      const controller = streams.get(reply.reqId);
      if (!controller) return;
      try {
        if (reply.type === 'chunk') return controller.enqueue(new Uint8Array(reply.data));
        streams.delete(reply.reqId);
        drain.settle(port, reply.reqId);
        if (reply.error) controller.error(new Error(reply.error));
        else controller.close();
      } catch {
        streams.delete(reply.reqId); // the reader already went away
        drain.settle(port, reply.reqId);
      }
    };
    // The page advances its nonce chain only on this, so a dropped attach never desyncs it.
    port.postMessage({ type: 'attached', nonce } satisfies WireAttached);
    for (const wake of waiters.get(id) ?? []) wake(port);
    waiters.delete(id);
  }

  /**
   * An attach from `client` (`event.source`) carrying `proof` (`attachProofOf`),
   * decided by the guard (nonce, attacher, binding, unique id per tab). A refused
   * port is closed (a stale nonce from the bound client also asks it for a fresh
   * attach). An attach carries no egress: that is the worker's own configuration.
   */
  async function acceptAttach(id: string, port: PortLike, client: AttachClient | null | undefined, proof: AttachProof | null | undefined): Promise<boolean> {
    // Only the preview's own page (or the first claimant) counts as "an attach on its way": another window that
    // may attach could otherwise hold the counter up and keep the real page from being asked again.
    const owner = guard.ownerOf(id);
    const counted = owner === undefined || owner === client?.id;
    if (counted) attaching.set(id, (attaching.get(id) ?? 0) + 1);
    let accepted = false;
    try {
      accepted = await guard.checkAttach(id, client, proof);
      if (accepted) attach(id, port, attachProofOf(proof)!.nonce);
    } finally {
      if (counted) {
        const left = (attaching.get(id) ?? 1) - 1;
        if (left > 0) attaching.set(id, left);
        else attaching.delete(id);
      }
    }
    if (accepted) return true;
    port.close?.();
    // A request waited on this attach (and so did not ask for another): ask now that it is refused.
    if (counted && !attaching.has(id) && waiters.has(id) && !ports.has(id)) {
      try {
        await options.requestReattach(id);
      } catch (error) {
        guard.report({ reason: 'ingress.attach_rejected', id, clientId: client?.id, message: `re-attach request failed: ${String(error)}` });
      }
    }
    return false;
  }

  /** Check a routed request against the client bindings (see the guard): 403, or `null` = go ahead. */
  async function admit(target: PreviewTarget, clientId: string | undefined, resultingClientId: string | undefined): Promise<RoutedResponse | null> {
    if (await guard.checkClient(target.id, clientId || undefined, resultingClientId || undefined)) return null;
    return { status: 403, headers: TEXT, body: 'This page may not reach that preview.' };
  }

  /** A virtual server's request body, or a 413 when it is over `maxBodyBytes`. */
  async function readBody(target: PreviewTarget, source: BodySource, clientId?: string): Promise<{ body: ArrayBuffer } | { refused: RoutedResponse }> {
    const body = await readBoundedBody(source, maxBodyBytes);
    if (body) return { body };
    guard.report({ reason: 'ingress.body_too_large', id: target.id, clientId });
    return { refused: { status: 413, headers: TEXT, body: 'The request body is too large.' } };
  }

  function match(url: URL): PreviewTarget | null {
    if (!url.pathname.startsWith(prefix)) return null;
    const rest = url.pathname.slice(prefix.length);
    const slash = rest.indexOf('/');
    const id = slash < 0 ? rest : rest.slice(0, slash);
    // Ids are `[A-Za-z0-9_-]`; a dotted segment is a real file beside the worker
    // (`sw.js`, `relay.html`), which must load from the network.
    if (!id || !PREVIEW_ID.test(id)) return null;
    return { id, path: slash < 0 ? '/' : rest.slice(slash), search: url.search };
  }

  /** What `portFor` learned while it waited, for the answer when no port came. */
  interface ReattachProbe {
    /** The most pages any ask reached; undefined when `requestReattach` does not say. */
    pagesAsked?: number;
  }

  /**
   * The port for `id`, asking open pages to re-attach when the worker has none. A subresource waits `reattachWaitMs`; a
   * NAVIGATION waits `navigationReattachWaitMs` and asks again every `reattachRetryMs` until a port arrives. `probe` collects
   * how many pages were asked.
   */
  async function portFor(id: string, navigation = false, probe?: ReattachProbe): Promise<PortLike | undefined> {
    const known = ports.get(id);
    if (known) return known;
    const ask = async () => {
      const asked = await options.requestReattach(id);
      if (probe && typeof asked === 'number') probe.pagesAsked = Math.max(probe.pagesAsked ?? 0, asked);
    };
    const arrived = new Promise<PortLike | undefined>((resolve) => {
      const list = waiters.get(id) ?? [];
      list.push(resolve);
      waiters.set(id, list);
      setTimeout(() => resolve(undefined), navigation ? navigationReattachWaitMs : reattachWaitMs);
    });
    if (navigation) {
      const retry = setInterval(() => {
        if (ports.has(id) || attaching.has(id)) return;
        ask().catch((error) => guard.report({ reason: 'ingress.attach_rejected', id, message: `re-attach request failed: ${String(error)}` }));
      }, reattachRetryMs);
      void arrived.then(() => clearInterval(retry));
    }
    // An attach already on its way (being judged by the guard) answers this wait: asking for another would
    // only replace its port a moment after the first request went out on it.
    if (!attaching.has(id)) await ask();
    return arrived;
  }

  /**
   * Pages served by a virtual server (`/__bfwc/<id>/__port/3000/`) write absolute
   * URLs (`/style.css`, `fetch('/api')`). A service worker sees every request its
   * clients make, so a same-origin request from such a page that falls outside
   * the preview prefix is mapped back under that server's path.
   */
  const clientServers = new Map<string, { id: string; prefix: string; port: number }>();

  function rememberClient(clientId: string | undefined, target: PreviewTarget): void {
    if (!clientId || !isPortPath(target.path)) return;
    const found = /^\/__port\/(\d+)/.exec(target.path)!;
    clientServers.set(clientId, { id: target.id, prefix: found[0], port: Number(found[1]) });
    if (clientServers.size > 200) clientServers.delete(clientServers.keys().next().value!);
  }

  /** Each preview's ingress table (`swIngressTable`): what a page's absolute URLs route by. */
  const ingress = createSwIngressTable({ waitMs: reattachWaitMs, requestAttach: (id) => void portFor(id) });

  /**
   * A same-origin request outside the preview prefix: by the ingress table first
   * (a virtual-server page: its non-catch-all routes only), then — for a
   * virtual-server page — back under the server that served it.
   */
  function matchForClient(url: URL, clientId: string | undefined, origin: string): PreviewTarget | null {
    const direct = match(url);
    if (direct) return clientId ? withOrigin(direct, clientId) : direct;
    if (!clientId || url.origin !== origin) return null;
    const server = clientServers.get(clientId);
    const id = server?.id ?? guard.previewOf(clientId);
    const routed = id === undefined ? null : ingress.route(id, url, server);
    if (routed) return routed;
    return server ? { id: server.id, path: server.prefix + url.pathname, search: url.search } : null;
  }

  /** A port request from a page of the same preview carries who made it (`from`); anything else (the host's, a navigation) goes as it is. */
  function withOrigin(target: PreviewTarget, clientId: string): PreviewTarget {
    if (!isPortPath(target.path)) return target;
    const server = clientServers.get(clientId);
    if (server?.id === target.id) return { ...target, from: { port: server.port } };
    return guard.previewOf(clientId) === target.id ? { ...target, from: {} } : target;
  }

  /** A navigation that found no port gets a page saying why (no tab open, or it did not reconnect), never plain text. */
  function notRunning(target: PreviewTarget, probe: ReattachProbe): RoutedResponse {
    const reason: NotRunningReason = probe.pagesAsked === 0 ? 'no-tab' : 'timeout';
    const body = notRunningPage({ reason, retryPath: `${prefix}${target.id}${target.path}${target.search}` });
    return { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, body };
  }

  async function respond(target: PreviewTarget, details?: RequestDetails, navigation = false): Promise<RoutedResponse> {
    // ONE deadline for the whole request (browsers cut a fetch event off at ~5 minutes): the response clock
    // counts down from here, not from the acknowledgement, so a late `accepted` never extends it.
    const now = options.now ?? Date.now;
    const deadline = now() + responseTimeoutMs;
    const probe: ReattachProbe = {};
    await portFor(target.id, navigation, probe);
    const port = ports.get(target.id); // read again: the port it woke may have been replaced since
    if (!port) return navigation ? notRunning(target, probe) : { status: 503, headers: TEXT, body: 'This preview is not running in any open tab.' };
    const reqId = ++nextId;
    return new Promise((resolve) => {
      /** Fail this request with a 504 after `cleanup` (what the expiry does to the port). */
      const expire = (body: string, cleanup: () => void) => {
        pending.delete(reqId);
        acceptances.delete(reqId);
        cleanup();
        resolve({ status: 504, headers: TEXT, body });
      };
      // Two clocks: the page has `timeoutMs` to take the request up (past it the page is presumed gone and its port
      // released); once it has accepted, the server has what is left of the deadline to answer (a slow server is not a dead page).
      let timer = setTimeout(() => expire('The preview did not answer in time.', () => releasePort(target.id, port)), timeoutMs);
      acceptances.set(reqId, () => {
        acceptances.delete(reqId);
        clearTimeout(timer);
        timer = setTimeout(
          () =>
            expire('The preview server did not answer in time.', () => {
              port.postMessage({ type: 'cancel', reqId } satisfies WireCancel); // the page hangs up on the server
              drain.settle(port, reqId);
            }),
          Math.max(0, deadline - now()),
        );
      });
      pending.set(reqId, (response) => {
        clearTimeout(timer);
        acceptances.delete(reqId);
        if (!response.streaming) return resolve({ status: response.status, headers: response.headers, body: response.body });
        const body = new ReadableStream<Uint8Array>({
          start: (controller) => void streams.set(reqId, controller),
          cancel: () => {
            if (streams.delete(reqId)) port.postMessage({ type: 'cancel', reqId } satisfies WireCancel);
            drain.settle(port, reqId);
          },
        });
        resolve({ status: response.status, headers: response.headers, body });
      });
      drain.begin(port, reqId);
      port.postMessage({ type: 'request', reqId, path: target.path, search: target.search, ...details, ...(target.from ? { from: target.from } : {}) });
    });
  }

  function detach(id: string): boolean {
    guard.release(id);
    ingress.forget(id);
    for (const retired of drain.retired(id)) closePort(retired); // a detached preview keeps nothing draining
    const port = ports.get(id);
    if (port) releasePort(id, port);
    return !!port;
  }


  /** Judge the client (rebuilding its remap if it is a virtual-server page), then route the URL for it. */
  async function resolveForClient(url: URL, clientId: string, origin: string): Promise<PreviewTarget | null> {
    const scope = await guard.identify(clientId);
    // A dev-server document has no remap to fall back on: its absolute URLs route only by the ingress table, which a restart lost.
    if (typeof scope !== 'string' && !clientServers.has(clientId)) await ingress.await(scope.preview);
    return matchForClient(url, clientId, origin);
  }

  return { acceptAttach, mayAttach: guard.mayAttach, admit, readBody, match, matchForClient, needsClientLookup: guard.needsLookup, resolveForClient, rememberClient, respond, detach };
}

export type SwRouter = ReturnType<typeof createSwRouter>;
