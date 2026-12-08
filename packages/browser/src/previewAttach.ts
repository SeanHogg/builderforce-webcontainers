/**
 * Serving one preview id over one transport: the MessageChannel the service
 * worker forwards requests on, re-attached whenever the worker asks (it was
 * restarted and lost its ports).
 *
 * Every attach carries a fresh nonce chained to the last one the worker
 * ACKNOWLEDGED (`AttachProof`, `WireAttached`; W10 control 2): the worker binds
 * the nonce to the relay client and accepts the next attach of the id from that
 * client only with it. The chain advances only on the worker's acknowledgement,
 * so an attach that never arrived leaves it where the worker is; if the two
 * still part, the worker asks for a fresh attach (`stale_nonce` recovery).
 * Nonces go only through `transport.attach` (postMessage to the exact relay
 * origin), never into a URL. An attach carries no egress: that is host-side
 * configuration of the worker (`relayConfig`).
 *
 * What a channel serves is decided here, on the page, for every request: on an
 * application's own origin only that application's ports (never the dev server,
 * which serves the whole project); on the shared origin the dev server and the
 * workspace's ports (see `PreviewOrigins.mayServe`).
 */
import { parsePortPath, type DevServer, type PortCookieJars } from '@seanhogg/builderforce-webcontainers-core';
import { isPortPath, isWireAttached, isWireCancel, isWireRequest, randomNonce, type WireAccepted, type WireIngress, type WireReply, type WireResponse } from './protocol.js';
import type { IngressView } from './previewIngress.js';
import { createPortResponder, type ProcessHost } from './node/index.js';
import type { PreviewTransport } from './transport.js';

export function toWire(reqId: number, served: Awaited<ReturnType<DevServer['handle']>>): { message: WireResponse; transfer: Transferable[] } {
  if (typeof served.body === 'string') {
    return { message: { type: 'response', reqId, status: served.status, headers: served.headers, body: served.body }, transfer: [] };
  }
  const body = served.body.slice().buffer as ArrayBuffer; // a copy: transferring must not detach the VFS's own bytes
  return { message: { type: 'response', reqId, status: served.status, headers: served.headers, body }, transfer: [body] };
}

/** How long an attach may wait for the worker's acknowledgement before a re-attach request is honoured again. */
export const ATTACH_ACK_WAIT_MS = 3_000;

/** The headers of every plain-text error this module answers with (a refusal, a failed server). */
const TEXT_NO_STORE = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' };

export interface PreviewAttachOptions {
  transport: PreviewTransport;
  id: string;
  /** The dev server, when this origin serves it (the shared origin only). */
  server?: DevServer;
  processes: ProcessHost;
  cookies: PortCookieJars;
  scripts: () => readonly string[];
  /** The runtime's preview-message nonce (the injected bridge's), not an attach nonce. */
  bridgeNonce: string;
  /** Whether a request through this transport may reach `port` (its owner's origin). */
  mayServePort(port: number): boolean;
  /** The application ingress this origin serves (`previewIngress`): sent to the worker on every attach and change, and whether (and as whom) a page's port request goes ahead. */
  ingress?: IngressView;
  /** A request was refused here (telemetry). */
  onRefused?(port: number | undefined): void;
}

/** Attach `id` on `transport` now and on every re-attach request; returns what stops it. */
export function attachPreview(options: PreviewAttachOptions): () => void {
  const { transport, id, processes } = options;
  let responder: ReturnType<typeof createPortResponder> | undefined;
  /** The responder the latest attach replaced, kept until the next attach or stop. */
  let retired: ReturnType<typeof createPortResponder> | undefined;
  /** The nonce of the last attach the worker acknowledged. */
  let previous: string | undefined;
  /** The channel of the latest attach: only its acknowledgement advances the chain. */
  let current: MessageChannel | undefined;
  /** When the latest attach was made, until the worker acknowledges it: a re-attach request meanwhile would only replace its port. */
  let unacknowledgedSince: number | undefined;

  const refuse = (reqId: number, reply: (message: WireReply, transfer: Transferable[]) => void, port?: number) => {
    options.onRefused?.(port);
    reply({ type: 'response', reqId, status: 403, headers: TEXT_NO_STORE, body: 'This preview origin may not reach that server.' }, []);
  };

  const attach = () => {
    const channel = new MessageChannel();
    const nonce = randomNonce();
    current = channel;
    unacknowledgedSince = Date.now();
    const reply = (message: WireReply, transfer: Transferable[]) => channel.port1.postMessage(message, transfer);
    // Virtual servers' responses stream (one responder per channel: request ids are per worker). The responder of the
    // channel this one replaces may still be serving a request the worker keeps answering on the old port (the worker
    // drains a replaced port), so it lives one attach longer; the one before it is long done.
    retired?.dispose();
    retired = responder;
    const ports = (responder = createPortResponder(processes, { cookies: options.cookies, scripts: options.scripts, nonce: options.bridgeNonce }));
    channel.port1.onmessage = async (event) => {
      if (isWireAttached(event.data)) {
        if (channel === current && event.data.nonce === nonce) {
          previous = nonce;
          unacknowledgedSince = undefined;
        }
        return;
      }
      if (isWireCancel(event.data)) return ports.cancel(event.data.reqId);
      if (!isWireRequest(event.data)) return;
      const request = event.data;
      // Tell the worker the page is alive and has the request, before anything slow: the head follows.
      reply({ type: 'accepted', reqId: request.reqId } satisfies WireAccepted, []);
      if (isPortPath(request.path)) {
        const port = parsePortPath(request.path)?.port;
        if (port === undefined) return refuse(request.reqId, reply, port);
        // A page's request: the origin check first, then ingress narrows who it acts as (`previewIngress`: it never widens).
        const from = request.from;
        if (from && options.ingress) {
          const verdict = options.ingress.decide(port, from, () => options.mayServePort(port));
          return verdict ? ports.serve(request, reply, verdict.caller) : refuse(request.reqId, reply, port);
        }
        // Everything else (the host's own, a navigation) by origin, as before; an ingress-routed one with no ingress here is refused.
        if (from?.ingress || !options.mayServePort(port)) return refuse(request.reqId, reply, port);
        return ports.serve(request, reply);
      }
      if (!options.server) return refuse(request.reqId, reply);
      try {
        const { message, transfer } = toWire(request.reqId, await options.server.handle(request.path, request.search));
        reply(message, transfer);
      } catch (error) {
        // The request was accepted, so the worker waits for an answer: a throwing server (a malformed URL) answers 500.
        reply({ type: 'response', reqId: request.reqId, status: 500, headers: TEXT_NO_STORE, body: `The preview server failed: ${error instanceof Error ? error.message : String(error)}` }, []);
      }
    };
    transport.attach(id, channel.port2, previous === undefined ? { nonce } : { nonce, previous });
    sendIngress(); // queued on the port until the worker takes it: one per attach (empty included), so a restarted worker knows it has the table
  };
  /** The ingress table, to the worker of the latest attach (the host holds the only other end of that port). */
  const sendIngress = () => {
    if (options.ingress) current?.port1.postMessage({ type: 'ingress', routes: options.ingress.routes() } satisfies WireIngress);
  };

  attach();
  const stopReattach = transport.onReattach((wanted) => {
    if (wanted !== id) return;
    // The worker asks again while the page is still attaching (its acknowledgement is on its way): another attach would replace the port it is about to use.
    if (unacknowledgedSince !== undefined && Date.now() - unacknowledgedSince < ATTACH_ACK_WAIT_MS) return;
    attach();
  });
  const stopIngress = options.ingress?.onChange(sendIngress);
  return () => {
    stopIngress?.();
    stopReattach();
    responder?.dispose();
    responder = undefined;
    retired?.dispose();
    retired = undefined;
  };
}
