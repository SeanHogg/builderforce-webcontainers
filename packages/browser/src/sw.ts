/**
 * The preview service worker (bundled to dist/sw.js). It answers only requests
 * under the preview prefix, plus immutable (exact-version) package-CDN modules,
 * which it keeps in Cache Storage (`cdnModuleCache`); everything else falls
 * through to the network untouched, so registering it never changes how the host
 * app itself loads.
 *
 * The routing rules (who may attach a port, which client may reach which
 * preview, the request-body limit) live in `swRouter`/`swBindings`; this file
 * only adapts worker events to them.
 *
 * Worker globals are typed locally rather than through `lib.webworker`, which
 * cannot share a compilation with the DOM lib the rest of the package needs.
 */
import { attachModeOf, createSwRouter, type AttachClient, type PortLike, type PreviewTarget } from './swRouter.js';
import { askAttachers, createSwServe } from './swServe.js';
import { ATTACH, attachProofOf, isPortPath, type AttachMessage } from './protocol.js';
import { previewDocumentPolicy, type PreviewStamp } from './previewCsp.js';
import { relayConfigOf } from './relayConfig.js';
import { createCdnModuleCache } from './cdnModuleCache.js';

/** A `Client` (window or worker) as `event.source`, `clients.get` and `clients.matchAll` hand it over. */
interface ClientLike {
  id: string;
  url: string;
  type: string;
  /** Window clients only. */
  frameType?: string;
  postMessage(message: unknown): void;
}

interface MessageEventLike {
  data: unknown;
  ports: readonly unknown[];
  /** The sending client; a ServiceWorker or MessagePort (no `id`/`url`) or null otherwise. */
  source: ClientLike | object | null;
}

interface FetchEventLike {
  request: Request;
  clientId?: string;
  resultingClientId?: string;
  respondWith(response: Promise<Response>): void;
}

interface ServiceWorkerGlobalLike {
  /** The worker script's own URL: the relay registers `sw.js?mode=relay`. */
  location: { href: string };
  registration: { scope: string };
  clients: {
    get(id: string): Promise<ClientLike | undefined>;
    matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<ClientLike[]>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install', listener: () => void): void;
  addEventListener(type: 'activate', listener: (event: { waitUntil(promise: Promise<unknown>): void }) => void): void;
  addEventListener(type: 'message', listener: (event: MessageEventLike) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEventLike) => void): void;
}

const worker = globalThis as unknown as ServiceWorkerGlobalLike;
const scope = new URL(worker.registration.scope);

/**
 * What every response this worker serves is stamped with, fixed at start from
 * the worker's OWN script URL (`relayConfig`: host-side configuration the
 * embedder's server vouches for) — never from a message, which a preview can forge.
 * The URL is only as trustworthy as that server's gate: preview code is same-origin
 * with this script and can register it again with any query, so the gate must refuse
 * any key it does not check and every `csp` unless the deployment deliberately runs
 * report-only (README › Preview origin headers › sw.js). The launcher's and the
 * Builderforce API's gates are allowlists that refuse `csp` outright.
 */
const config = relayConfigOf(worker.location.href);
const stamp: PreviewStamp = {
  policy: previewDocumentPolicy(config.egress, { host: scope.host, report: config.report !== undefined }),
  reportUrl: config.report,
  host: scope.hostname,
  ...(config.cspMode === 'report-only' ? { reportOnly: true } : {}),
  // Vouched for by the embedder's sw.js gate: with it the app's framing controls are replaced by ours, without it they are kept.
  ...(config.ancestors ? { frameAncestors: config.ancestors } : {}),
};

const router = createSwRouter({
  scopePath: scope.pathname,
  attachMode: attachModeOf(worker.location.href),
  async requestReattach(id) {
    // Only pages that may attach are asked: a preview document must never get the chance to answer first.
    const pages = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
    return askAttachers(pages, (page) => router.mayAttach(page), id); // a navigation that finds no port tells the user whether any Builderforce tab was there to ask
  },
  getClient: (clientId) => worker.clients.get(clientId),
  onReject: (rejection) => console.warn(`[bfwc] ${rejection.reason}: ${rejection.message ?? rejection.id}`),
});

function asClient(source: MessageEventLike['source']): AttachClient | null {
  const client = source as Partial<ClientLike> | null;
  return client && typeof client.id === 'string' && typeof client.url === 'string' && typeof client.type === 'string'
    ? { id: client.id, url: client.url, type: client.type, ...(typeof client.frameType === 'string' ? { frameType: client.frameType } : {}) }
    : null;
}

worker.addEventListener('install', () => {
  void worker.skipWaiting();
});

worker.addEventListener('activate', (event) => {
  event.waitUntil(worker.clients.claim());
});

worker.addEventListener('message', (event) => {
  const message = event.data as AttachMessage | null;
  const port = event.ports[0] as PortLike | undefined;
  if (message?.type !== ATTACH || !port) return;
  if (typeof message.id !== 'string') return port.close?.();
  // Only the id and the proof are read: whatever else an attach carries (egress included) is ignored.
  void router.acceptAttach(message.id, port, asClient(event.source), attachProofOf(message));
});

/** Only virtual Node servers take non-GET requests; the dev server serves files. */
const routable = (target: PreviewTarget, request: Request) => request.method === 'GET' || isPortPath(target.path);

const { serve } = createSwServe(router, stamp);

/**
 * Immutable package-CDN modules (exact-version URLs on the package CDN's own origins, `config.cdn`) are served from Cache Storage on a
 * reload. Not the rest of the egress: an app's own APIs (`previewEgress`) are never kept.
 */
const cdnModules = createCdnModuleCache({ origins: config.cdn ?? [] });

worker.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  const target = router.matchForClient(url, event.clientId, scope.origin);
  if (target) {
    if (routable(target, request)) event.respondWith(serve(event, target));
    return;
  }
  if (cdnModules.handles(request)) {
    event.respondWith(cdnModules.respond(request));
    return;
  }
  // Possibly a virtual-server page this worker forgot (restart): judge its client first.
  // GET/HEAD subresources only (never a navigation or a body); everything else stays on the network.
  if (!event.clientId || !router.needsClientLookup(url, event.clientId, scope.origin, request)) return;
  const clientId = event.clientId;
  event.respondWith(
    (async () => {
      const found = await router.resolveForClient(url, clientId, scope.origin);
      // Not a virtual-server page: the request goes on exactly as it was made.
      return found ? serve(event, found) : fetch(request);
    })(),
  );
});
