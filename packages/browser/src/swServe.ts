/**
 * What the preview service worker does with a routed request, with no worker globals in it (so tests drive it):
 * which requests are TOP-LEVEL navigations, asking attacher pages to re-attach, and answering a routed request
 * (`serve`, `toVirtualServer`). `sw.ts` only wires worker events to these.
 */
import { REATTACH, isPortPath } from './protocol.js';
import { stampPreviewResponse, type PreviewStamp, type StampRequest } from './previewCsp.js';
import type { BodySource, PreviewTarget, RoutedResponse, SwRouter } from './swRouter.js';

/**
 * A top-level navigation: the user opened the preview in a tab (`mode: 'navigate'`, `destination: 'document'`). It waits longer
 * for the preview tab to reconnect and gets a readable page when none does. The studio's own preview iframe
 * (`destination: 'iframe'`) is a navigation too, but its tab is the foreground one that holds the port: it keeps the short wait.
 */
export const isTopLevelNavigation = (request: Pick<Request, 'mode' | 'destination'>): boolean => request.mode === 'navigate' && request.destination === 'document';

/** What the stamp needs to know of a request: a top-level navigation, any other navigation (a frame), or a subresource. */
export const requestKindOf = (request: Pick<Request, 'mode' | 'destination'>): StampRequest =>
  isTopLevelNavigation(request) ? 'top-level' : request.mode === 'navigate' ? 'frame' : 'subresource';

/** A page the worker can post to. */
export interface AttacherPage {
  postMessage(message: unknown): void;
}

/**
 * Ask every page that may attach to re-attach `id`, and return how many were asked. Only pages that may attach are asked: a
 * preview document must never get the chance to answer first. The count lets a navigation that finds no port say whether any
 * Builderforce tab was there.
 */
export function askAttachers<P extends AttacherPage>(pages: readonly P[], mayAttach: (page: P) => boolean, id: string): number {
  let asked = 0;
  for (const page of pages) {
    if (!mayAttach(page)) continue;
    page.postMessage({ type: REATTACH, id });
    asked++;
  }
  return asked;
}

/** Statuses whose responses must not carry a body. */
const NULL_BODY = new Set([101, 204, 205, 304]);

export interface ServeEvent {
  request: Request;
  clientId?: string;
  resultingClientId?: string;
}

export type ServeRouter = Pick<SwRouter, 'admit' | 'rememberClient' | 'respond' | 'readBody'>;

export function createSwServe(router: ServeRouter, stamp: PreviewStamp) {
  /** Forward a request a virtual server answers: method, headers and a size-limited body. */
  async function toVirtualServer(target: PreviewTarget, request: Request, clientId: string | undefined): Promise<RoutedResponse> {
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => (headers[key] = value));
    let body: ArrayBuffer | null = null;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const read = await router.readBody(target, request as unknown as BodySource, clientId);
      if ('refused' in read) return read.refused;
      body = read.body;
    }
    return router.respond(target, { method: request.method, headers, body }, isTopLevelNavigation(request));
  }

  /** Answer a routed request: the client binding, then the dev server or a virtual server. */
  async function serve(event: ServeEvent, target: PreviewTarget): Promise<Response> {
    const { request } = event;
    const toServer = isPortPath(target.path);
    const refused = await router.admit(target, event.clientId, event.resultingClientId);
    if (!refused && toServer) router.rememberClient(event.resultingClientId, target);
    const r = refused ?? (toServer ? await toVirtualServer(target, request, event.clientId) : await router.respond(target, undefined, isTopLevelNavigation(request)));
    // A virtual server's body is a stream fed as the server writes (SSE, chunked progress).
    if (NULL_BODY.has(r.status) && r.body instanceof ReadableStream) void r.body.cancel();
    // EVERY response — any type or none, any status, refusals included — carries the preview CSP (beside any the app set), nosniff and Origin-Agent-Cluster.
    return new Response(NULL_BODY.has(r.status) ? null : r.body, { status: r.status, headers: stampPreviewResponse(r.headers, stamp, requestKindOf(request)) });
  }

  return { serve, toVirtualServer };
}
